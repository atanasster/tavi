import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ClientEvent } from "@tavi/contracts";
import { parseClientEvent } from "@tavi/contracts";
import { chromiumInstalled } from "@tavi/plugin-browser/playwright";
import { findFfmpeg } from "@tavi/plugin-video";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { startOpenAiStub } from "@tavi/test-support/openai-stub";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXIT, main } from "../../src/main.js";

/**
 * Full-stack evidence for the headline result: a real prompt →
 * model → tool → model result.
 *
 * Only the inference itself is stubbed. Everything else is production code: the
 * real HTTP request, the real AI SDK adapter, the real credential-file read, the
 * real PluginHost composition, SQLite, the pinned LangGraph saver and the real
 * CLI output path. This is stronger than a mocked `fetch`, and it needs no
 * operator credential and no network access.
 */

interface CapturedRequest {
  readonly body: {
    readonly messages: {
      readonly role: string;
      readonly tool_calls?: { readonly id: string; readonly function?: { readonly name?: string } }[];
      readonly tool_call_id?: string;
      readonly content?: unknown;
    }[];
  };
}

/** A local server that speaks the Chat Completions streaming protocol. */
async function startStubEndpoint(): Promise<{
  readonly baseUrl: string;
  readonly requests: readonly CapturedRequest[];
  readonly close: () => Promise<void>;
}> {
  // First generation requests the read-only fixture tool; the second answers
  // with text once the tool result is in the transcript.
  const stub = await startOpenAiStub({
    reply: (_request, turn) =>
      turn === 1
        ? // The provider echoes back the wire name, never the canonical id.
          { calls: [{ id: "call-stub-1", name: "fixture_echo", arguments: { message: "ping", uppercase: true } }] }
        : { says: "The tool echoed PING." },
  });
  return {
    baseUrl: stub.baseUrl,
    get requests() {
      return stub.requests.map((request) => ({ body: request.body as CapturedRequest["body"] }));
    },
    close: stub.close,
  };
}

/** Parse a JSON event stream through the contract's own decoder. */
function parseEvents(stdout: string): ClientEvent[] {
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parseClientEvent(line));
}

const directories = temporaryDirectories();

// This suite drives the real CLI composition, with `fixture.echo` turned on (only
// composition's devFixtureTools option registers it) so a scripted provider has a tool to call.
vi.mock("../../src/runtime/composition.js", async (original) =>
  (await import("../support/dev-fixture-tool.js")).withFixtureTools(await original()),
);

afterEach(() => {
  directories.cleanup();
  delete process.env["TAVI_BASE_URL"];
  delete process.env["TAVI_API_KEY_FILE"];
  delete process.env["TAVI_TOOL_PROFILE"];
  delete process.env["TAVI_BROWSER_DOWNLOAD"];
});

describe("real prompt → model → tool → model result over real HTTP", () => {
  it("completes the round trip with no test double inside the application", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-e2e-");
    const keyFile = join(directory, "api-key");
    writeFileSync(keyFile, "sk-local-probe\n", { mode: 0o600 });

    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    process.env["TAVI_API_KEY_FILE"] = keyFile;
    // A local endpoint's chat has the short tool set unless told otherwise; this reads the whole one off the wire.
    process.env["TAVI_TOOL_PROFILE"] = "full";
    // Where it may be downloaded the browser is offered before it is here, on a computer that has Playwright alone.
    process.env["TAVI_BROWSER_DOWNLOAD"] = "0";
    // Left to itself it defers the rarely used tools only where there are more than one request may list, which is
    // as many as this computer has programs for: FFmpeg, a desktop, a browser.
    expect(await main(["config", "set", "models.toolDeferral", "on", "--data-dir", directory], { io: capture().io })).toBe(EXIT.ok);

    const captured = capture();
    // The default runtime factory: the real adapter, the real composition, the
    // real credential read. Nothing is injected.
    const code = await main(
      [
        "run",
        "Echo ping using the fixture.echo tool.",
        "--connection",
        "local",
        "--model",
        "stub-model",
        "--data-dir",
        directory,
        "--format",
        "json",
      ],
      { io: captured.io },
    );

    try {
      expect(captured.stderr()).not.toContain("MODEL_FAILED");
      expect(code).toBe(EXIT.ok);

      const events = parseEvents(captured.stdout());

      // The tool ran and the model produced the final answer.
      expect(events.some((event) => event.kind === "tool.completed")).toBe(true);
      const completed = events.at(-1);
      expect(completed?.kind).toBe("task.completed");
      expect(JSON.stringify(completed)).toContain("The tool echoed PING.");

      // Two real HTTP generations, and the second one carries the tool result
      // introduced by the matching assistant tool call.
      expect(endpoint.requests).toHaveLength(2);
      const second = endpoint.requests[1]?.body.messages ?? [];
      const assistant = second.find((message) => message.role === "assistant");
      const tool = second.find((message) => message.role === "tool");
      expect(assistant?.tool_calls?.[0]?.id).toBe("call-stub-1");
      expect(assistant?.tool_calls?.[0]?.function?.name).toBe("fixture_echo");
      expect(tool?.tool_call_id).toBe("call-stub-1");
      expect(JSON.stringify(tool?.content)).toContain("PING");

      // Every function name on the wire satisfies the provider's pattern, which
      // the canonical dotted id does not. This is the check OpenAI rejected.
      const offered =
        (endpoint.requests[0]?.body as { tools?: { function?: { name?: string; description?: string } }[] }).tools?.map((entry) => ({
          name: entry.function?.name ?? "",
          description: entry.function?.description ?? "",
        })) ?? [];
      const names = offered.map((entry) => entry.name);
      for (const name of names) expect(name).toMatch(/^[a-zA-Z0-9_-]+$/);
      // Every tool by name, rather than just "at least one", so an accidental removal of a feature's tools from the
      // composition fails here. The browser's own are offered only while Chromium is installed, as it may not be downloaded: CI has none.
      const browser = [
        "browser_act",
        "browser_batch",
        "browser_capture",
        "browser_close",
        "browser_create_session",
        "browser_extract",
        "browser_find",
        "browser_navigate",
        "browser_observe",
        "browser_read",
        "browser_structured",
        "browser_vision_act",
      ];
      const always = [
        "agents_read_payload",
        "agents_spawn",
        "agents_status",
        "agents_wait",
        "artifacts_read",
        "artifacts_view_image",
        "collect_daily",
        "fixture_capture",
        "fixture_echo",
        "fs_edit",
        "fs_glob",
        "fs_grep",
        "fs_list",
        "fs_read",
        "fs_write",
        "math_eval",
        "memory_forget",
        "memory_get",
        "memory_list",
        "memory_propose",
        "memory_search",
        "messaging_channels",
        "messaging_send_to",
        "operator_ask_user",
        "plan_update",
        "reminders_create",
        "reminders_list",
        "sandbox_run",
        "sessions_search",
        "skills_propose",
        "skills_read",
        "skills_search",
        "todos_add",
        "todos_complete",
        "todos_list",
        "tools_search",
        "travel_flights_search",
        "weather_forecast",
      ];
      // Not offered, and so not here: what could only be refused or reach nothing. `agents.request` and `agents.reply`, with no
      // grant that holds a peer-messaging permission; a project's collectors, with no project; `web_fetch` and `http.request`,
      // with no host allowed; `messaging.send`, as a local chat's own answer is its reply; `heartbeat.report`, which only a
      // heartbeat's turn has.
      expect([...names].sort()).toEqual([...always, ...((await chromiumInstalled()) ? browser : [])].sort());

      // The rarely used families wait behind `tools.search`, which says so of each that has a tool here.
      const waiting = offered.find(({ name }) => name === "tools_search")?.description ?? "";
      for (const family of [
        "routines.*",
        "heartbeat.status, heartbeat.propose",
        "pdf.*",
        // `audio.transcribe` is there with or without FFmpeg, so a voice message can be answered with what is missing.
        "audio.*",
        "projects.*",
        "reports.*",
        "reminders.update, reminders.cancel, reminders.snooze",
        "todos.update, todos.remove",
        "schedules.*",
        "findings.*",
        "plugins.*",
        "agents.send, agents.request, agents.reply, agents.cancel",
      ])
        expect(waiting).toContain(`\n- ${family}: `);
      // The video tools, where the person's FFmpeg is found.
      expect(waiting.includes("\n- video.*: ")).toBe(!("missing" in findFfmpeg()));
    } finally {
      await endpoint.close();
    }
  });

  it("reports a clear, actionable error when the credential file is empty", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-e2e-empty-");
    const keyFile = join(directory, "api-key");
    // The mistake this guards: an unset variable written through printf. The mode
    // is 0600 because the reader checks permissions before it reports emptiness.
    writeFileSync(keyFile, "", { mode: 0o600 });
    chmodSync(keyFile, 0o600);

    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    process.env["TAVI_API_KEY_FILE"] = keyFile;

    const captured = capture();
    const code = await main(
      ["run", "hello", "--connection", "local", "--model", "stub-model", "--data-dir", directory, "--format", "json"],
      { io: captured.io },
    );

    try {
      expect(code).toBe(EXIT.taskFailed);
      // Names the bound file and the likely cause, instead of "not configured".
      expect(captured.stdout()).toContain("file is empty");
      expect(captured.stdout()).toContain(keyFile);
      expect(endpoint.requests).toHaveLength(0);
    } finally {
      await endpoint.close();
    }
  });

  it("accepts an explicit --api-key-file binding", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-e2e-flag-");
    const keyFile = join(directory, "api-key");
    writeFileSync(keyFile, "sk-local-probe\n", { mode: 0o600 });

    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    // No environment binding at all: the flag alone must be enough.
    delete process.env["TAVI_API_KEY_FILE"];

    const captured = capture();
    const code = await main(
      [
        "run",
        "Echo ping using the fixture.echo tool.",
        "--connection",
        "local",
        "--model",
        "stub-model",
        "--data-dir",
        directory,
        "--api-key-file",
        keyFile,
      ],
      { io: captured.io },
    );

    try {
      expect(code).toBe(EXIT.ok);
      expect(captured.stdout()).toContain("The tool echoed PING.");
      expect(endpoint.requests).toHaveLength(2);
    } finally {
      await endpoint.close();
    }
  });

  it("prefers the --api-key-file flag over the environment binding", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-e2e-precedence-");
    const flagFile = join(directory, "from-flag");
    const envFile = join(directory, "from-env");
    writeFileSync(flagFile, "sk-from-flag\n", { mode: 0o600 });
    writeFileSync(envFile, "sk-from-env\n", { mode: 0o600 });

    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    process.env["TAVI_API_KEY_FILE"] = envFile;

    const captured = capture();
    const code = await main(
      ["run", "hello", "--connection", "local", "--model", "stub-model", "--data-dir", directory, "--api-key-file", flagFile],
      { io: captured.io },
    );

    try {
      // The stub accepts anything; the point is that the run reaches the network
      // using the flag's binding rather than failing on the environment file.
      expect(code).toBe(EXIT.ok);
      expect(endpoint.requests.length).toBeGreaterThan(0);
    } finally {
      await endpoint.close();
    }
  });

  it("reports a missing credential binding with instructions, without a request", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-e2e-nobind-");
    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    delete process.env["TAVI_API_KEY_FILE"];

    const captured = capture();
    const code = await main(
      ["run", "hello", "--connection", "local", "--model", "stub-model", "--data-dir", directory, "--format", "json"],
      { io: captured.io },
    );

    try {
      expect(code).toBe(EXIT.taskFailed);
      expect(captured.stdout()).toContain("is not configured");
      // The message must say how to fix it, and that ambient keys are not used.
      expect(captured.stdout()).toContain("--api-key-file");
      expect(captured.stdout()).toContain("TAVI_API_KEY_FILE");
      expect(endpoint.requests).toHaveLength(0);
    } finally {
      await endpoint.close();
    }
  });
});

describe("durable admission", () => {
  it("resolves a re-run with the same operation key without re-running the task", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-admit-");
    const keyFile = join(directory, "api-key");
    writeFileSync(keyFile, "sk-local-probe\n", { mode: 0o600 });
    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    process.env["TAVI_API_KEY_FILE"] = keyFile;

    const args = [
      "run",
      "Echo ping using the fixture.echo tool.",
      "--connection",
      "local",
      "--model",
      "stub-model",
      "--data-dir",
      directory,
      "--format",
      "json",
      "--operation-key",
      "op-fixed-1",
    ];

    const first = capture();
    expect(await main(args, { io: first.io })).toBe(EXIT.ok);
    const generationsAfterFirst = endpoint.requests.length;
    expect(generationsAfterFirst).toBe(2);

    // The retry carries the same operation key: the same task and admission are
    // resolved and the durable outcome is returned without touching the model.
    const second = capture();
    expect(await main(args, { io: second.io })).toBe(EXIT.ok);
    expect(endpoint.requests).toHaveLength(generationsAfterFirst);
    expect(second.stderr()).toContain("Replayed committed admission");

    const completed = parseEvents(second.stdout()).at(-1);
    expect(completed?.kind).toBe("task.completed");
    // The replay reports the same task id as the original run.
    const originalStart = parseEvents(first.stdout())[0];
    expect(completed?.runId).toBe(originalStart?.runId);
    expect(JSON.stringify(completed)).toContain("The tool echoed PING.");

    await endpoint.close();
  });

  it("records the task and its admission intent together", async () => {
    const endpoint = await startStubEndpoint();
    const directory = directories.create("tavi-admit-row-");
    const keyFile = join(directory, "api-key");
    writeFileSync(keyFile, "sk-local-probe\n", { mode: 0o600 });
    process.env["TAVI_BASE_URL"] = endpoint.baseUrl;
    process.env["TAVI_API_KEY_FILE"] = keyFile;

    const captured = capture();
    await main(
      ["run", "Echo ping.", "--connection", "local", "--model", "stub-model", "--data-dir", directory, "--operation-key", "op-recorded"],
      { io: captured.io },
    );

    const { SqliteStore } = await import("../support/database-fixture.js");
    const store = await SqliteStore.open({
      databasePath: join(directory, "tavi.sqlite"),
      artifactsDirectory: join(directory, "artifacts"),
    });
    const task = await store.asPort().repositories.tasks.getByOperationKey("default", "operator", "op-recorded");
    expect(task).toBeDefined();
    // The task maps a stable id to a persisted thread, and the admission intent
    // committed with it.
    expect(task?.threadId).toBeTruthy();
    const admissions = await store.asPort().repositories.tasks.listAdmissions(task?.taskId ?? "");
    expect(admissions).toHaveLength(1);
    expect(admissions[0]).toMatchObject({ kind: "start", operationKey: "op-recorded" });
    expect(admissions[0]?.state).toBe("committed");
    expect(admissions[0]?.result).toMatchObject({ status: "completed" });
    store.close();

    await endpoint.close();
  });
});

import type { ModelOutcome, ModelPort, ModelRequest } from "@tavi/contracts";

type ModelStreamOptions = Parameters<ModelPort["stream"]>[1];
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  VOICE_PREFIX_FILE,
  readVoicePrefix,
  recordingVoicePrefix,
  speculativePrefill,
  warmDevicePrompts,
  warmVoicePrompt,
  type SpokenReplyHolder,
} from "../../src/runtime/voice-warm-up.js";

/** A model port that records each call and answers it as `status`. */
function recording(status: "completed" | "failed" = "completed") {
  const calls: { readonly request: ModelRequest; readonly options: ModelStreamOptions }[] = [];
  const models: Pick<ModelPort, "stream"> = {
    stream: async (request, options) => {
      calls.push({ request, options });
      return { status, toolCalls: [] } as unknown as ModelOutcome;
    },
  };
  return { calls, models };
}

const base = {
  workspaceId: "default",
  principalId: "operator",
  now: () => "2026-12-03T10:00:00.000Z",
  newId: () => "1",
  systemPrompt: async () => "You are Tavi, spoken.",
};

describe("a device owner's warm-up at start", () => {
  it("sends the system prompt a spoken turn begins with, at background priority, for one token", async () => {
    const { calls, models } = recording();
    const result = await warmVoicePrompt(
      { ...base, models, target: async () => ({ connectionId: "local", model: "qwen3-4b" }) },
      new AbortController().signal,
    );
    expect(result).toBe("warmed");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options.site).toBe("warm-up");
    expect(calls[0]?.request).toMatchObject({ connectionId: "local", model: "qwen3-4b", maxOutputTokens: 1, tools: [] });
    expect(calls[0]?.request.messages[0]).toMatchObject({ role: "system", text: "You are Tavi, spoken." });
  });

  it("makes no call with no model set up, and only reports one that fails", async () => {
    const none = recording();
    expect(await warmVoicePrompt({ ...base, models: none.models, target: async () => undefined }, new AbortController().signal)).toBe(
      "skipped",
    );
    expect(none.calls).toEqual([]);
    const diagnostics: string[] = [];
    const failing = recording("failed");
    const result = await warmVoicePrompt(
      {
        ...base,
        models: failing.models,
        target: async () => ({ connectionId: "local", model: "m" }),
        onDiagnostic: (message) => void diagnostics.push(message),
      },
      new AbortController().signal,
    );
    expect(result).toBe("failed");
    expect(diagnostics).toEqual(["the voice warm-up call did not complete"]);
  });
});

describe("the prefix a spoken turn opens with", () => {
  const directories = temporaryDirectories({ prefix: "tavi-voice-prefix-" });
  afterEach(() => directories.cleanup());
  const tool = { id: "reminders.list", name: "reminders_list", description: "List reminders.", inputJsonSchema: { type: "object" } };
  const turnRequest = (system: string): ModelRequest =>
    ({
      connectionId: "local",
      model: "qwen3-4b",
      runId: "home",
      attemptId: "a1",
      attemptNumber: 1,
      messages: [
        { id: "s", role: "system", text: system, createdAt: base.now() },
        { id: "u", role: "user", text: "what's on today", createdAt: base.now() },
      ],
      tools: [tool],
    }) as ModelRequest;
  const context = { workspaceId: "default", principalId: "operator", runId: "home", caller: "turn" } as const;

  it("is recorded from a turn's first call and sent by the next start's warm-up, tools and runtime facts included", async () => {
    const directory = directories.create();
    const turn = recording();
    const recorded = recordingVoicePrefix(turn.models, directory, async (called) => called.runId === "home");
    const opts = { signal: new AbortController().signal, onEvent: () => {}, context };
    // A later call of the turn, and another task's first call (a schedule's run), are not what a spoken turn opens with.
    await recorded.stream(turnRequest("later"), { ...opts, site: "chat-stepN" });
    await recorded.stream(turnRequest("a schedule's run"), { ...opts, context: { ...context, runId: "scheduled" }, site: "chat-step1" });
    await recorded.stream(turnRequest("You are Tavi, spoken.\n\nRuntime facts for this response:\n- x"), { ...opts, site: "chat-step1" });
    await expect
      .poll(async () => (await readVoicePrefix(directory))?.system)
      .toBe("You are Tavi, spoken.\n\nRuntime facts for this response:\n- x");
    expect(turn.calls).toHaveLength(3);
    expect(statSync(join(directory, VOICE_PREFIX_FILE)).mode & 0o777).toBe(0o600);

    const warm = recording();
    await warmVoicePrompt(
      {
        ...base,
        models: warm.models,
        target: async () => ({ connectionId: "local", model: "qwen3-4b" }),
        lastPrefix: async () => await readVoicePrefix(directory),
      },
      new AbortController().signal,
    );
    expect(warm.calls[0]?.request.tools).toEqual([tool]);
    expect(warm.calls[0]?.request.messages[0]?.text).toBe("You are Tavi, spoken.\n\nRuntime facts for this response:\n- x");
  });

  it("is kept for each device with tools of its own in that device's folder, and warmed from there", async () => {
    const directory = directories.create();
    const hall = join(directory, "device", "named", "hall");
    let there = true;
    const recorded = recordingVoicePrefix(
      recording().models,
      directory,
      async (called) => called.runId === "home",
      undefined,
      undefined,
      async (called) => (called.runId === "hall" ? { folder: hall, stillThere: () => there } : undefined),
    );
    const opts = { signal: new AbortController().signal, onEvent: () => {}, site: "chat-step1" as const };
    for (const runId of ["home", "hall", "typed"])
      await recorded.stream(turnRequest(`the prompt of ${runId}`), { ...opts, context: { ...context, runId } });
    await expect.poll(async () => (await readVoicePrefix(hall))?.system).toBe("the prompt of hall");
    expect((await readVoicePrefix(directory))?.system).toBe("the prompt of home");
    // Taken out with its folder: a call still on its way brings it back for nobody, and for the next one under its id.
    const call = async () => await recorded.stream(turnRequest("the prompt of hall"), { ...opts, context: { ...context, runId: "hall" } });
    rmSync(hall, { recursive: true });
    there = false;
    await call();
    await delay(50);
    expect(existsSync(hall)).toBe(false);
    there = true;
    await call();
    await expect.poll(async () => (await readVoicePrefix(hall))?.system).toBe("the prompt of hall");

    const warm = recording();
    const warms = async (target: string) =>
      await warmDevicePrompts(
        { ...base, models: warm.models, target: async () => ({ connectionId: "local", model: target }) },
        [join(directory, "none"), hall],
        new AbortController().signal,
      );
    // Another model has read none of it, and is told nothing.
    expect([await warms("other"), warm.calls.length]).toEqual([0, 0]);
    expect(await warms("qwen3-4b")).toBe(1);
    expect(warm.calls[0]?.request).toMatchObject({ tools: [tool], messages: [{ text: "the prompt of hall" }, {}] });
  });

  it("is not sent for another model, and a kept file that is not a prefix is ignored", async () => {
    const directory = directories.create();
    writeFileSync(join(directory, VOICE_PREFIX_FILE), "{not json");
    expect(await readVoicePrefix(directory)).toBeUndefined();
    const warm = recording();
    await warmVoicePrompt(
      {
        ...base,
        models: warm.models,
        target: async () => ({ connectionId: "local", model: "other" }),
        lastPrefix: async () => ({ workspaceId: "default", connectionId: "local", model: "qwen3-4b", system: "kept", tools: [tool] }),
      },
      new AbortController().signal,
    );
    expect(warm.calls[0]?.request.tools).toEqual([]);
    expect(warm.calls[0]?.request.messages[0]?.text).toBe("You are Tavi, spoken.");
    expect(readFileSync(join(directory, VOICE_PREFIX_FILE), "utf8")).toBe("{not json");
  });
});

describe("a prefill from a partial transcript", () => {
  const directories = temporaryDirectories({ prefix: "tavi-voice-prefill-" });
  afterEach(() => directories.cleanup());
  const context = { workspaceId: "default", principalId: "operator", runId: "home", caller: "turn" } as const;
  const request = {
    connectionId: "local",
    model: "qwen3-4b",
    runId: "home",
    attemptId: "a2",
    attemptNumber: 1,
    messages: [
      { id: "s", role: "system", text: "You are Tavi, spoken.", createdAt: base.now() },
      { id: "u", role: "user", text: "what's the weather", trailer: "Step facts: 10:00", createdAt: base.now() },
      // The reply's first step, before its tool's result.
      { id: "assistant-a1", role: "assistant", text: "Let me check the forecast.", createdAt: base.now() },
    ],
    tools: [],
  } as unknown as ModelRequest;

  it("repeats the last spoken reply's call with the reply and the words so far, one at a time, in its workspace only", async () => {
    const replies: SpokenReplyHolder = { last: undefined };
    const said = {
      stream: async (_request: ModelRequest, _options: ModelStreamOptions) =>
        ({ status: "completed", text: "Sunny.", toolCalls: [] }) as unknown as ModelOutcome,
    };
    const recorded = recordingVoicePrefix(said, directories.create(), async (called) => called.runId === "home", undefined, replies);
    const opts = { signal: new AbortController().signal, onEvent: () => {}, context };
    // Another task's reply, and a warm-up's or a fold's summary made in Home, are not a spoken reply.
    await recorded.stream(request, { ...opts, context: { ...context, runId: "scheduled" }, site: "final-step" });
    await recorded.stream(request, { ...opts, site: "warm-up" });
    await recorded.stream(request, { ...opts, site: "compaction" });
    await delay(0);
    expect(replies.last).toBeUndefined();
    await recorded.stream(request, { ...opts, site: "chat-step1" });
    await expect.poll(() => replies.last?.text).toBe("Sunny.");

    let release = (): void => {};
    const calls: { readonly request: ModelRequest; readonly options: ModelStreamOptions }[] = [];
    const prefill = speculativePrefill({
      models: {
        stream: async (sent, options) => {
          calls.push({ request: sent, options });
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return { status: "completed", toolCalls: [] } as unknown as ModelOutcome;
        },
      },
      replies,
      now: base.now,
      newId: () => "p1",
      signal: new AbortController().signal,
    });
    expect(prefill("elsewhere", "and tomorrow")).toBe(false);
    expect(prefill("default", "and tomorrow")).toBe(true);
    // One at a time: a second partial while the first is read is not sent.
    expect(prefill("default", "and tomorrow in Sofia")).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options.site).toBe("prefill");
    expect(calls[0]?.options.context).toEqual({
      workspaceId: "default",
      principalId: "operator",
      runId: "prefill-p1",
      caller: "voice-prefill",
    });
    expect(calls[0]?.request).toMatchObject({ maxOutputTokens: 1, attemptId: "prefill-p1" });
    expect(calls[0]?.request.messages.map(({ role, text, trailer }) => ({ role, text, trailer }))).toEqual([
      { role: "system", text: "You are Tavi, spoken.", trailer: undefined },
      // The step's own facts are not in the next turn's history.
      { role: "user", text: "what's the weather", trailer: undefined },
      { role: "assistant", text: "Let me check the forecast.", trailer: undefined },
      { role: "assistant", text: "Sunny.", trailer: undefined },
      { role: "user", text: "and tomorrow", trailer: undefined },
    ]);
    release();
    await expect.poll(() => prefill("default", "and tomorrow in Sofia")).toBe(true);
    release();
    // Talked over, the reply is read as it was heard, as the next turn will read it.
    const asked: string[] = [];
    const heard = (taskId: string, messageId: string): string | undefined => {
      asked.push(`${taskId} ${messageId}`);
      return messageId === "assistant-a1" ? "Let me check…" : messageId === "assistant-a2" ? "" : undefined;
    };
    await expect.poll(() => prefill("default", "and tomorrow", heard)).toBe(true);
    // Each of the reply's messages, as the next turn rewrites them by id: cut in the first, the second never heard.
    expect(
      calls
        .at(-1)
        ?.request.messages.filter((message) => message.role === "assistant")
        .map((message) => message.text),
    ).toEqual(["Let me check…", ""]);
    expect(asked).toEqual(["home assistant-a1", "home assistant-a2"]);
    release();
  });
});

describe("a prefill once the owner is shutting down", () => {
  it("is not sent", () => {
    const stop = new AbortController();
    stop.abort();
    const { calls, models } = recording();
    const replies: SpokenReplyHolder = {
      last: {
        request: { messages: [] } as unknown as ModelRequest,
        context: { workspaceId: "default", principalId: "operator", runId: "home", caller: "turn" },
        text: "Sunny.",
      },
    };
    const prefill = speculativePrefill({ models, replies, now: base.now, newId: () => "p1", signal: stop.signal });
    expect(prefill("default", "and tomorrow")).toBe(false);
    expect(calls).toEqual([]);
  });
});

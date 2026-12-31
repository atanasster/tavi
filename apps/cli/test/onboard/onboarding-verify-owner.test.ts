import type { OnboardingConnectAnswer, OnboardingStatus, OnboardingVerifyAnswer } from "@tavi/contracts";
import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { createIpcClient, type IpcClient } from "@tavi/runtime";
import { temporaryDirectories } from "@tavi/test-support";
import { startOpenAiStub } from "@tavi/test-support/openai-stub";
import { afterEach, describe, expect, it } from "vitest";

import type { OwnerModelTarget } from "../../src/features/run/owner.js";
import { findLiveOwner, serve } from "../../src/server/serve.js";
import { startOllamaStub } from "../support/ollama-stub.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/**
 * Onboarding verification on a running owner: the first model added over IPC is
 * verified through `onboarding verify` against an OpenAI-compatible stub on a
 * free port — `models test`'s one generation, the probe tool called — and
 * the model step turns done; a stub that refuses the key gives the advice and
 * leaves the default where it was.
 */

const directories = temporaryDirectories();
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  directories.cleanup();
});

type StubMode = { current: "tools" | "refuse" | "cut" };

/** An OpenAI-compatible stub: `tools` calls the probe tool, `cut` does too having read only a prompt's end, `refuse` answers 401. */
async function stub(mode: StubMode): Promise<string> {
  const started = await startOpenAiStub({
    reply: ({ raw }) =>
      mode.current === "refuse"
        ? {
            status: 401,
            body: { error: { message: "Incorrect API key provided", type: "invalid_request_error", code: "invalid_api_key" } },
          }
        : {
            calls: [{ id: "call_1", name: "probe_noop" }],
            usage: {
              prompt_tokens: mode.current === "cut" && raw.length / 4 > 2_048 ? 1_027 : Math.ceil(raw.length / 4),
              completion_tokens: 1,
              total_tokens: 4,
            },
          },
  });
  cleanups.push(() => started.close());
  return started.baseUrl;
}

const PLACEHOLDER: OwnerModelTarget = { source: "placeholder", connectionId: "default", model: "default", workspaceId: "default" };

async function owner(): Promise<IpcClient> {
  const directory = directories.create("tavi-onboard-verify-");
  const handle = await serve(
    fixtureServeOptions(directory, {
      defaultConnectionId: "default",
      defaultModel: "default",
      modelTargetUnconfigured: true,
      liveModelTarget: {},
    }),
    { dataDirectory: directory, drainDeadlineMs: 5_000, modelTarget: PLACEHOLDER },
    { stdout: () => {}, stderr: () => {}, isTty: false },
    { browserOverride: createFixtureBrowser() },
  );
  cleanups.push(() => handle.shutdown("test cleanup"));
  const found = await findLiveOwner(directory);
  if (found === undefined) throw new Error("serve did not publish discovery");
  const client = await createIpcClient(found);
  cleanups.push(() => client.close());
  return client;
}

describe("onboarding verify on a running owner", () => {
  it("verifies the first model through models test, with its tool probe, and marks the model step done", async () => {
    const mode: StubMode = { current: "tools" };
    const baseUrl = await stub(mode);
    const client = await owner();
    const before = (await client.request("onboarding", { action: "status" }, "status-1")).result as OnboardingStatus;
    expect(before).toMatchObject({ firstRun: true, complete: false, providerId: "tavi.onboarding" });
    // The built-in flow answers, in the canvas's order and the terminal's.
    expect(before.open).toEqual(
      ["model", "about", "apps", "tasks", "channels", "voice", "lights", "search", "service", "ideas"].filter((kind) =>
        before.steps.some((step) => step.kind === kind && step.state !== "unavailable"),
      ),
    );
    const flow = await client.request("onboarding", { action: "flow", surface: "cli" }, "flow");
    expect(flow.result).toMatchObject({ providerId: "tavi.onboarding" });
    expect((flow.result as { fallback?: string }).fallback).toBeUndefined();
    expect(
      ((await client.request("onboarding", { action: "status", surface: "cli" }, "status-cli")).result as OnboardingStatus).steps.map(
        (step) => step.kind,
      ),
    ).toEqual(["model", "about", "apps", "tasks", "channels", "voice", "lights", "search", "service", "ideas"]);
    expect((await client.request("credentials", { action: "set", reference: "stub", value: "sk-test-not-real" }, "key")).ok).toBe(true);
    expect(
      (await client.request("models", { action: "add", connectionId: "stub", baseUrl, credentialRef: "stub", model: "m1" }, "add")).ok,
    ).toBe(true);
    expect((await client.request("models", { action: "set-default", connectionId: "stub", model: "m1" }, "default")).ok).toBe(true);

    const verified = await client.request("onboarding", { action: "verify" }, "verify-1");
    expect(verified.ok, JSON.stringify(verified.error)).toBe(true);
    const answer = verified.result as OnboardingVerifyAnswer;
    expect(answer.results).toEqual([
      { role: "main", connectionId: "stub", model: "m1", ok: true, toolsOk: true, wait: { firstSeconds: expect.any(Number) } },
    ]);
    expect(answer.status.steps.find((step) => step.kind === "model")).toMatchObject({ state: "done", detail: "stub · m1 · verified" });
    expect(answer.status).toMatchObject({ complete: true, firstRun: false });
    // `tavi doctor` says it too, step by step.
    const doctor = (await client.request("doctor", {}, "doctor")).result as { readonly onboarding?: Record<string, unknown> };
    expect(doctor.onboarding).toMatchObject({
      providerId: "tavi.onboarding",
      complete: true,
      firstRun: false,
      steps: { model: { state: "done" } },
    });
    // Spent a real completion: a second one moments later is refused.
    expect((await client.request("onboarding", { action: "verify" }, "verify-2")).error?.code).toBe("RATE_LIMITED");
  });

  it("does not call a local server ready that has too little context for a chat, and says how to raise it", async () => {
    // A server started with 2,048 tokens, which kept 1,027 of the prompt and answered all the same.
    const baseUrl = await stub({ current: "cut" });
    const client = await owner();
    await client.request("credentials", { action: "set", reference: "stub", value: "sk-test-not-real" }, "key");
    await client.request("models", { action: "add", connectionId: "stub", baseUrl, credentialRef: "stub", model: "m1" }, "add");
    await client.request("models", { action: "set-default", connectionId: "stub", model: "m1" }, "default");
    const answer = (await client.request("onboarding", { action: "verify" }, "verify")).result as OnboardingVerifyAnswer;
    expect(answer.results).toMatchObject([{ role: "main", model: "m1", ok: false, errorCode: "context_too_small" }]);
    expect(answer.results[0]?.advice).toContain("too little context");
    expect(answer.status).toMatchObject({ complete: false });
    const step = answer.status.steps.find((entry) => entry.kind === "model");
    expect(step).toMatchObject({ state: "todo" });
    expect(step?.detail).toContain("Then check again.");
  });

  it("gives a model on a stock Ollama room for a chat with a copy of its own, and says the wait", async () => {
    const ollama = await startOllamaStub({ models: ["qwen3.5:4b"] });
    cleanups.push(() => ollama.close());
    const client = await owner();
    const connected = await client.request(
      "onboarding",
      { action: "connect-home", address: ollama.origin.slice("http://".length) },
      "home",
    );
    expect(connected.ok, JSON.stringify(connected.error)).toBe(true);
    const { connectionId, models } = connected.result as OnboardingConnectAnswer;
    expect(models).toEqual(["qwen3.5:4b"]);
    const target = { connectionId, model: "qwen3.5:4b" };
    const [result] = (
      (await client.request("onboarding", { action: "verify", role: "main", target }, "verify")).result as OnboardingVerifyAnswer
    ).results;
    expect(result).toMatchObject({
      ok: true,
      toolsOk: true,
      model: "tavi-qwen3.5:4b-16k",
      sized: { from: "qwen3.5:4b", context: 16_384 },
      wait: { firstSeconds: expect.any(Number) },
    });
    // The person's model is as it was.
    expect([...ollama.models]).toEqual([
      ["qwen3.5:4b", 4_096],
      ["tavi-qwen3.5:4b-16k", 16_384],
    ]);
    // An address that is not at home is never asked.
    const away = await client.request("onboarding", { action: "connect-home", address: "http://8.8.8.8:11434" }, "away");
    expect(away.error?.message).toContain("not on your home network");
  });

  it("makes no copy of a model that can hold no more, and says what to do", async () => {
    const ollama = await startOllamaStub({ models: ["small:1b"] });
    cleanups.push(() => ollama.close());
    ollama.mostContext = 8_192;
    const client = await owner();
    const address = ollama.origin.slice("http://".length);
    const { connectionId } = (await client.request("onboarding", { action: "connect-home", address }, "home"))
      .result as OnboardingConnectAnswer;
    const target = { connectionId, model: "small:1b" };
    const [result] = (
      (await client.request("onboarding", { action: "verify", role: "main", target }, "verify")).result as OnboardingVerifyAnswer
    ).results;
    expect(result).toMatchObject({ ok: false, errorCode: "context_too_small", model: "small:1b" });
    expect(result?.advice).toContain("too little context");
    expect([...ollama.models.keys()]).toEqual(["small:1b"]);
  });

  it("gives the advice for a refused key and leaves the default target where it was", async () => {
    const mode: StubMode = { current: "refuse" };
    const baseUrl = await stub(mode);
    const client = await owner();
    await client.request("credentials", { action: "set", reference: "stub", value: "sk-test-not-real" }, "key");
    await client.request("models", { action: "add", connectionId: "stub", baseUrl, credentialRef: "stub", model: "m1" }, "add");
    await client.request("models", { action: "set-default", connectionId: "stub", model: "m1" }, "default");
    const answer = (await client.request("onboarding", { action: "verify" }, "verify")).result as OnboardingVerifyAnswer;
    expect(answer.results[0]).toMatchObject({ ok: false, errorCode: "auth", advice: expect.stringContaining("The key was refused") });
    expect(answer.status.steps.find((step) => step.kind === "model")).toMatchObject({
      state: "todo",
      detail: expect.stringContaining("The key was refused"),
    });
    const roles = (await client.request("models", { action: "roles" }, "roles")).result as {
      readonly workspaceDefault: { readonly target: unknown };
    };
    expect(roles.workspaceDefault.target).toEqual({ connectionId: "stub", model: "m1" });
  });
});

import type { ModelOutcome, ModelPort, ModelRequest } from "@tavi/contracts";

type ModelStreamOptions = Parameters<ModelPort["stream"]>[1];
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { VOICE_PREFIX_FILE, readVoicePrefix, recordingVoicePrefix, warmVoicePrompt } from "../../src/runtime/voice-warm-up.js";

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

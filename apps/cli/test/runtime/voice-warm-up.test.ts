import type { ModelOutcome, ModelPort, ModelRequest } from "@tavi/contracts";

type ModelStreamOptions = Parameters<ModelPort["stream"]>[1];
import { describe, expect, it } from "vitest";

import { warmVoicePrompt } from "../../src/runtime/voice-warm-up.js";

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

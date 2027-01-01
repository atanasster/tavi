import type { TranscriptEntry } from "@tavi/client/browser";
import { describe, expect, it } from "vitest";

import { workingPhase } from "../../../src/features/chat/working-phase.js";

const text = (value: string, discarded = false): TranscriptEntry => ({
  kind: "text",
  key: `t-${value}`,
  attemptId: "a1",
  blockId: "b1",
  text: value,
  ...(discarded ? { discarded: true as const } : {}),
});
const tool = (status: "running" | "completed"): TranscriptEntry => ({
  kind: "tool",
  key: `c-${status}`,
  attemptId: "a1",
  callId: "c1",
  toolName: "web_search",
  status,
});

/** A running turn's words (UI-23): waiting for the model until its first word, writing as its text streams. */
describe("workingPhase", () => {
  it("waits for the model before anything streamed, and again after a tool finished", () => {
    expect(workingPhase([])).toBe("waiting");
    expect(workingPhase([text("Looking"), tool("completed")])).toBe("waiting");
  });

  it("is writing while the model's text streams, and working while a tool runs", () => {
    expect(workingPhase([text("Hel")])).toBe("writing");
    expect(workingPhase([text("Looking"), tool("running")])).toBe("working");
  });

  it("goes by the turn's own newest entry, and not by what it showed of the home, which stays last", () => {
    const shown: TranscriptEntry = {
      kind: "controls",
      key: "controls:e:1",
      shows: [{ ref: { entry: "fake:home/1", sort: "set", name: "onOff" } }],
    };
    expect(workingPhase([text("Hel"), shown])).toBe("writing");
    expect(workingPhase([tool("running"), shown])).toBe("working");
    expect(workingPhase([tool("completed"), shown])).toBe("waiting");
  });

  it("does not call a failover's discarded text writing", () => {
    expect(workingPhase([text("lost", true)])).toBe("waiting");
  });
});

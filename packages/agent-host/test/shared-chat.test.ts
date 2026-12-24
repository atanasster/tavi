import type { InvocationContext, WorkflowMessage } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { asPeopleSeeIt, leavesPrivate, SHARED_CHAT_NOTE_ID } from "../src/workflow/shared-chat.js";
import { mergeConversation } from "../src/workflow/state.js";

const turn = (principalId: string, extra: Partial<InvocationContext> = {}): InvocationContext => ({
  workspaceId: "w1",
  principalId,
  runId: "chat",
  caller: "test",
  ...extra,
});

describe("a chat that stops being one person's", () => {
  it("starts afresh once: when it is shared, or passes to somebody, after a turn that read one person's memory", () => {
    const shared = { sharedChat: true, memoryReach: "chat-only" } as const;
    expect(leavesPrivate(undefined, turn("maya", shared))).toBe(false);
    expect(leavesPrivate(turn("maya"), turn("maya"))).toBe(false);
    expect(leavesPrivate(turn("maya"), turn("maya", shared))).toBe(true);
    expect(leavesPrivate(turn("maya"), turn("sam"))).toBe(true);
    expect(leavesPrivate(turn("maya", shared), turn("sam", shared))).toBe(false);
  });

  it("keeps what was typed and answered where it stood, and nothing that came with it", () => {
    const before: WorkflowMessage[] = [
      { id: "seed-1", role: "system", text: "opened from chat home" },
      { id: "seed-background", role: "user", text: "[side-chat:background] the parent's words" },
      { id: "input-1", role: "user", text: "Plan the trip", contextText: "Maya is allergic to nuts", contextShown: ["memory:r1"] },
      { id: "a-1", role: "assistant", text: "", toolCalls: [{ id: "c1", name: "memory.search", input: {} }] },
      { id: "t-1", role: "tool", text: "", toolCallId: "c1", toolName: "memory.search", output: "her salary" },
      { id: "a-2", role: "assistant", text: "Two days in Rome.", reasoning: [{ type: "text", text: "she likes Rome" }] as never },
      { id: "notice-1", role: "user", text: "another chat settled" },
      { id: "input-2", role: "user", text: "No, Paris" },
      { id: "a-3", role: "assistant", text: "Paris then." },
      { id: "steer_1", role: "user", text: "with the train" },
      { id: "plugin-context-steer_1-0", role: "user", text: "she lives in Sofia" },
    ];
    const next: WorkflowMessage = { id: "input-3", role: "user", text: "Sam: hello" };
    const after = mergeConversation(before, asPeopleSeeIt(before, [next]) ?? []);
    expect(after.filter((message) => message.id !== SHARED_CHAT_NOTE_ID)).toEqual([
      { id: "input-1", role: "user", text: "Plan the trip" },
      { id: "a-2", role: "assistant", text: "Two days in Rome." },
      { id: "input-2", role: "user", text: "No, Paris" },
      { id: "a-3", role: "assistant", text: "Paris then." },
      { id: "steer_1", role: "user", text: "with the train" },
      next,
    ]);
    // What a rewind took back stays gone.
    const cut = mergeConversation(before, asPeopleSeeIt(before, [next], new Set(["input-2", "a-3"])) ?? []);
    expect(cut.map((message) => message.text)).not.toContain("No, Paris");
    expect(asPeopleSeeIt([], [next])).toBeUndefined();
  });
});

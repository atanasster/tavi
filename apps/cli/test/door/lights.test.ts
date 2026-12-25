import type { EmbodimentLifecycle } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardLights } from "../../src/features/door/lights.js";
import type { ReplySeen } from "../../src/features/door/replies.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A device's lights, and what they were told to show. */
function lights() {
  const shown: EmbodimentLifecycle[] = [];
  const room = boardLights((cue) => shown.push(cue));
  const questions = new Map<number, object>();
  const saw = (id: number, seen: ReplySeen): void => {
    if (!questions.has(id)) questions.set(id, {});
    room.saw(questions.get(id) ?? {}, seen);
  };
  const said = (id: number, result: "turn" | "answered" | "ignored" | "muted" | "failed") => saw(id, { type: "said", id, result });
  const piece = (id: number, last = false) => saw(id, { type: "reply", id, n: 0, text: last ? "" : "Yes.", last });
  return { room, shown, said, piece, waits: (id: number, on: boolean) => saw(id, { type: "waits", on }) };
}

describe("a device's lights", () => {
  it("think from a question taken until its reply begins, and speak until a moment after its end", () => {
    const { shown, said, piece } = lights();
    said(1, "turn");
    piece(1);
    piece(1);
    piece(1, true);
    vi.advanceTimersByTime(1_499);
    expect(shown).toEqual(["thinking", "speaking"]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual(["thinking", "speaking", "idle"]);
  });

  it("show for a while that words went nowhere, and nothing of a turn that said nothing", () => {
    const { shown, said, piece } = lights();
    said(1, "muted");
    vi.advanceTimersByTime(3_000);
    said(2, "failed");
    vi.advanceTimersByTime(3_000);
    said(3, "ignored");
    said(4, "turn");
    piece(4, true);
    expect(shown).toEqual(["muted", "idle", "error", "idle", "thinking", "idle"]);
  });

  it("are idle while a turn waits for its person, and think again once they answered", () => {
    const { room, shown, said, piece, waits } = lights();
    said(1, "turn");
    piece(1);
    waits(1, true);
    piece(1);
    expect(room.now()).toBe("idle");
    waits(1, false);
    piece(1);
    expect(shown).toEqual(["thinking", "speaking", "idle", "thinking", "speaking"]);
  });

  it("show no reply of a turn that ended with nothing said after an approval, and nothing once they are closed", () => {
    const { room, shown, said, piece, waits } = lights();
    said(1, "turn");
    piece(1);
    waits(1, true);
    waits(1, false);
    piece(1, true);
    expect(shown).toEqual(["thinking", "speaking", "idle", "thinking", "idle"]);
    room.close();
    said(2, "failed");
    expect([shown.length, vi.getTimerCount()]).toEqual([5, 0]);
  });

  it("go on with another question's reply when one is over", () => {
    const { shown, said, piece } = lights();
    said(1, "turn");
    said(2, "turn");
    piece(1);
    piece(1, true);
    vi.advanceTimersByTime(1_500);
    expect(shown).toEqual(["thinking", "speaking", "thinking"]);
  });
});

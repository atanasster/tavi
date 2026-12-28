import type { EmbodimentLifecycle } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardLights } from "../../src/features/door/lights.js";
import type { EarsSeen } from "../../src/features/door/ears.js";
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
  const hears = (id: number, seen: EarsSeen) => {
    if (!questions.has(id)) questions.set(id, {});
    room.hears(questions.get(id) ?? {}, seen);
  };
  return { room, shown, said, piece, hears, waits: (id: number, on: boolean) => saw(id, { type: "waits", on }) };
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

  it("listen while a button is held, whatever else goes on, and think until the words have been asked", () => {
    const { shown, said, piece, hears } = lights();
    said(1, "turn");
    hears(2, "listens");
    piece(1);
    piece(1, true);
    hears(2, "makes-out");
    said(3, "turn");
    hears(2, "over");
    piece(3);
    expect(shown).toEqual(["thinking", "listening", "thinking", "speaking"]);
  });

  it("show for a while that what was said was lost, and that nobody listens", () => {
    const { shown, hears } = lights();
    for (const seen of ["lost", "muted", "over"] as const) {
      hears(1, "listens");
      hears(1, seen);
      vi.advanceTimersByTime(3_000);
    }
    expect(shown).toEqual(["listening", "error", "idle", "listening", "muted", "idle", "listening", "idle"]);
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

  it("show that it speaks for as long as it sounds, whatever became of the words", () => {
    const { room, shown, said, piece, hears } = lights();
    said(1, "turn");
    room.sounds(true);
    piece(1);
    piece(1, true);
    vi.advanceTimersByTime(1_500);
    hears(2, "listens");
    hears(2, "over");
    room.sounds(false);
    expect(shown).toEqual(["thinking", "speaking", "listening", "speaking", "idle"]);
    room.close();
    room.sounds(true);
    expect(shown.length).toBe(5);
  });

  it("show that it speaks between the chimes of a timer too, until it rings no more", () => {
    const { room, shown } = lights();
    room.sounds(true);
    room.rings(true);
    room.sounds(false);
    expect(shown).toEqual(["speaking"]);
    room.rings(false);
    expect(shown).toEqual(["speaking", "idle"]);
  });
});

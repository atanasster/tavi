import type { ClientEvent, LinkServerMessage } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { boardCalls, boardLists } from "../../src/features/door/calls.js";

type Called = Extract<ClientEvent, { readonly kind: "device.call" }>;

/** The calls of a board's own tools at the door: under short ids of its own, each answered once under the owner's. */

function board() {
  const sent: LinkServerMessage[] = [];
  const told: unknown[] = [];
  const line = { fits: true };
  const clock = { ms: 0 };
  const calls = boardCalls(
    (message) => line.fits && sent.push(message) > 0,
    (one) => void told.push(one),
    () => clock.ms,
  );
  const call = (id: string) =>
    calls.call({ kind: "device.call", id, n: 9, tool: "pose", input: { name: "wave" }, ttlMs: 5_000 } as unknown as Called);
  return { sent, told, line, clock, calls, call };
}

describe("a board's calls at the door", () => {
  it("are counted from one, and what comes of each goes back under the owner's id", () => {
    const { sent, told, calls, call } = board();
    call("call_abc");
    call("call_def");
    expect(sent).toEqual([
      { type: "call", id: "c1", n: 1, tool: "pose", input: { name: "wave" }, ttlMs: 5_000 },
      { type: "call", id: "c2", n: 2, tool: "pose", input: { name: "wave" }, ttlMs: 5_000 },
    ]);
    expect(calls.answer({ type: "accept", id: "c1" })).toBe(true);
    calls.answer({ type: "accept", id: "c2", refused: "busy" });
    calls.answer({ type: "progress", id: "c1", pct: 50 });
    calls.answer({ type: "result", id: "c1", outcome: "done", verified: "measured" });
    expect(told).toEqual([
      { action: "accept", id: "call_abc" },
      { action: "accept", id: "call_def", refused: "busy" },
      { action: "progress", id: "call_abc", pct: 50 },
      { action: "result", id: "call_abc", outcome: "done", verified: "measured" },
    ]);
    // Said again, it is of nothing that is open; of what was never asked, it is wrong.
    expect(calls.answer({ type: "result", id: "c1", outcome: "done" })).toBe(true);
    expect(calls.answer({ type: "result", id: "c3", outcome: "done" })).toBe(false);
    expect(calls.answer({ type: "result", id: "mine", outcome: "done" })).toBe(false);
    expect(told).toHaveLength(4);
  });

  it("are not sent where they do not fit its line, nor past what may be open", () => {
    const { sent, told, line, call } = board();
    line.fits = false;
    call("call_long");
    expect(told).toEqual([{ action: "accept", id: "call_long", refused: "limit" }]);
    line.fits = true;
    for (let n = 1; n <= 9; n += 1) call(`call_${String(n)}`);
    expect([sent.length, told.at(-1)]).toEqual([8, { action: "accept", id: "call_9", refused: "busy" }]);
  });

  it("are taken back by the owner's id, and end unknown with the board", () => {
    const { sent, told, calls, call } = board();
    call("call_a");
    call("call_b");
    expect([calls.cancel("call_a"), calls.cancel("call_a")]).toEqual([true, false]);
    expect(sent.at(-1)).toEqual({ type: "cancel", id: "c1" });
    calls.answer({ type: "result", id: "c1", outcome: "cancelled" });
    calls.close();
    expect(told).toEqual([{ action: "result", id: "call_b", outcome: "failed", reason: "link" }]);
  });

  it("are passed on as taken once, and how far they are once a second", () => {
    const { told, clock, calls, call } = board();
    call("call_a");
    for (let n = 0; n < 3; n += 1) calls.answer({ type: "accept", id: "c1" });
    expect(told).toEqual([{ action: "accept", id: "call_a" }]);
    for (const pct of [10, 20, 30]) {
      expect(calls.answer({ type: "progress", id: "c1", pct })).toBe(true);
      clock.ms += 500;
    }
    expect(told.slice(1)).toEqual([10, 30].map((pct) => ({ action: "progress", id: "call_a", pct })));
  });

  it("are stopped at the board once the owner is gone", () => {
    const { sent, told, calls, call } = board();
    call("call_a");
    call("call_b");
    calls.stop();
    expect(sent.slice(2)).toEqual([
      { type: "cancel", id: "c1" },
      { type: "cancel", id: "c2" },
    ]);
    expect(calls.answer({ type: "result", id: "c1", outcome: "cancelled" })).toBe(true);
    expect(told).toEqual([]);
  });
});

describe("a board's lists at the door", () => {
  afterEach(() => void vi.useRealTimers());
  const list = (version: number, id = "poses") => ({ id, version, entries: [{ id: "wave" }] });

  it("are told as they change, and all of them to an owner that begins anew", () => {
    const told: unknown[] = [];
    const lists = boardLists(
      (one) => void told.push(one),
      () => 0,
    );
    for (const one of [list(1), list(1), list(1, "rooms")]) lists.holds(one);
    expect(told).toEqual([list(1), list(1, "rooms")]);
    lists.again();
    expect(told.slice(2)).toEqual([list(1), list(1, "rooms")]);
  });

  it("are told a few at a time, and then what they hold by then", () => {
    vi.useFakeTimers();
    const told: { readonly version: number }[] = [];
    const lists = boardLists((one) => void told.push(one), Date.now);
    for (let version = 1; version <= 50; version += 1) lists.holds(list(version));
    expect(told).toHaveLength(8);
    vi.advanceTimersByTime(5_000);
    expect(told.map(({ version }) => version).slice(8)).toEqual([50]);
    vi.advanceTimersByTime(60_000);
    expect(told).toHaveLength(9);
    for (let version = 51; version <= 70; version += 1) lists.holds(list(version));
    lists.close();
    const before = told.length;
    vi.advanceTimersByTime(60_000);
    expect(told).toHaveLength(before);
  });
});

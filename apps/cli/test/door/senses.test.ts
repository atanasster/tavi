import type { LinkCapability } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardSenses } from "../../src/features/door/senses.js";

/** The readings of a maker's own, over time: which of them the owner is told, and when. */

const SECOND = 1_000;

describe("a board's own readings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function board() {
    const told: { readonly id: string; readonly value: number; readonly ageMs: number; readonly atMs: number }[] = [];
    const owner = { takes: true };
    const began = Date.now();
    const senses = boardSenses({
      slots: [{ slot: 0, capability: { cap: "manifest", digest: "0a".repeat(32), bytes: 900 } as LinkCapability }],
      tell: async ({ data = {}, ageMs }) => {
        if (owner.takes) told.push({ id: String(data["reading"]), value: Number(data["value"]), ageMs, atMs: Date.now() - began });
        return await Promise.resolve(owner.takes);
      },
      mute: () => undefined,
      questionOf: () => undefined,
      pressed: () => false,
      talk: { down: () => undefined, up: () => undefined },
      ask: () => () => Promise.resolve(),
      nowMs: () => Date.now(),
    });
    const says = (id: string, value: number, ageMs = 0) => senses.declared({ type: "reading", id, value, ageMs }, 0);
    return { told, owner, senses, says };
  }

  it("ends with the last of them, however soon it came after the one before", async () => {
    const { told, says } = board();
    says("load", 120);
    await vi.advanceTimersByTimeAsync(980);
    says("load", 300);
    says("load", 480, 10);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(told).toEqual([
      { id: "load", value: 120, ageMs: 0, atMs: 0 },
      { id: "load", value: 480, ageMs: 30, atMs: SECOND },
    ]);
    // One that is back where it was told is no news.
    says("load", 500);
    await vi.advanceTimersByTimeAsync(100);
    says("load", 510);
    says("load", 500);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(told.slice(2).map(({ value }) => value)).toEqual([500]);
  });

  it("are all heard, of a board with many that keep changing", async () => {
    const { told, says } = board();
    const minute = 60;
    for (let second = 0; second < minute; second += 1) {
      for (let n = 0; n < 16; n += 1) says(`r${String(n)}`, second * 100 + n);
      await vi.advanceTimersByTimeAsync(SECOND);
    }
    for (let n = 0; n < 16; n += 1) {
      const mine = told.filter(({ id }) => id === `r${String(n)}`);
      expect(mine.length).toBeGreaterThan(12);
      expect(mine.at(-1)?.atMs).toBeGreaterThan((minute - 5) * SECOND);
      expect(Math.max(...mine.map(({ ageMs }) => ageMs))).toBeLessThan(2 * SECOND);
    }
    // Together they stay within what is passed on: so many at once, and then five a second.
    expect(told.length).toBeLessThanOrEqual(32 + 5 * minute);
  });

  it("are tried again where the owner did not take one, and not once the board is gone", async () => {
    const { told, owner, says, senses } = board();
    owner.takes = false;
    says("load", 120);
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    owner.takes = true;
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(told).toEqual([{ id: "load", value: 120, ageMs: 30 * SECOND, atMs: 30 * SECOND }]);
    says("load", 130);
    says("load", 140);
    senses.close();
    const before = told.length;
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(told).toHaveLength(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});

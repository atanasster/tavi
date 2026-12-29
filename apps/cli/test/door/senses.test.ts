import type { LinkCapability } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardSenses } from "../../src/features/door/senses.js";

/** The readings of a maker's own, over time: which of them the owner is told, and when. */

const SECOND = 1_000;

const MANIFEST = { slot: 0, capability: { cap: "manifest", digest: "0a".repeat(32), bytes: 900 } as LinkCapability };
/** A board with no button, question or speech of its own, by the test's clock. */
const ALONE = {
  mute: () => undefined,
  questionOf: () => undefined,
  pressed: () => false,
  talk: { down: () => undefined, up: () => undefined },
  ask: () => () => Promise.resolve(),
  nowMs: () => Date.now(),
};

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
      slots: [MANIFEST],
      tell: async ({ data = {}, ageMs }) => {
        if (owner.takes) told.push({ id: String(data["reading"]), value: Number(data["value"]), ageMs, atMs: Date.now() - began });
        return await Promise.resolve(owner.takes);
      },
      ...ALONE,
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

describe("a board's sensors that say a state", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function board({ manifest = true } = {}) {
    const told: { readonly id: string; readonly on: unknown; readonly ageMs: number; readonly atMs: number }[] = [];
    const readings: unknown[] = [];
    const owner = { takes: true };
    const began = Date.now();
    const senses = boardSenses({
      slots: manifest ? [MANIFEST] : [],
      tell: async ({ kind, data = {}, ageMs }) => {
        if (kind === "device.reading") readings.push(data);
        else told.push({ id: String(data["state"]), on: data["on"], ageMs, atMs: Date.now() - began });
        return await Promise.resolve(owner.takes);
      },
      ...ALONE,
    });
    const says = (id: string, on: boolean, ageMs = 0) => senses.event({ type: "event", id, ageMs, data: { on } }, 0);
    return { told, readings, owner, senses, says };
  }

  it("are told as they are when the board came, at once as one begins, and each time it is said again", async () => {
    const { told, says } = board();
    says("sink", false);
    says("hatch", true);
    await vi.advanceTimersByTimeAsync(100);
    says("sink", true);
    expect(told.map(({ id, on, atMs }) => [id, on, atMs])).toEqual([
      ["sink", false, 0],
      ["hatch", true, 0],
      ["sink", true, 100],
    ]);
    // A minute later the same is a word of its own: that is what says that the sensor is heard.
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    says("sink", true);
    expect(told).toHaveLength(4);
    says("sink", true);
    expect(told).toHaveLength(4);
  });

  it("end as they were last read, however fast one goes to and fro", async () => {
    const { told, says } = board();
    for (let n = 0; n < 40; n += 1) {
      says("hatch", n % 2 === 0);
      await vi.advanceTimersByTimeAsync(20);
    }
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(told.at(-1)).toMatchObject({ id: "hatch", on: false });
    expect(told.length).toBeLessThan(10);
  });

  it("are tried again soon where one says that it is so and the owner did not take it, later where it is not so", async () => {
    const { told, owner, says } = board();
    owner.takes = false;
    says("hatch", false);
    says("sink", true);
    await vi.advanceTimersByTimeAsync(11 * SECOND);
    expect(told.map(({ id, atMs }) => [id, atMs])).toEqual([
      ["hatch", 0],
      ["sink", 0],
      ["sink", 5 * SECOND],
      ["sink", 10 * SECOND],
    ]);
    // One that begins does not wait for the end of what was refused before.
    says("hatch", true);
    expect(told.at(-1)).toMatchObject({ id: "hatch", on: true, atMs: 11 * SECOND });
    owner.takes = true;
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    const taken = told.length;
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(told).toHaveLength(taken);
  });

  it("are tried again at once when the owner may take them now, also one it was just asked about", async () => {
    const { told, owner, senses, says } = board();
    owner.takes = false;
    says("hatch", false);
    await vi.advanceTimersByTimeAsync(SECOND);
    says("sink", false);
    // The answer about the sink is a refusal still, and comes after this.
    owner.takes = true;
    senses.retry();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(told.map(({ id, on, ageMs, atMs }) => [id, on, ageMs, atMs])).toEqual([
      ["hatch", false, 0, 0],
      ["sink", false, 0, SECOND],
      ["hatch", false, SECOND, SECOND],
      ["sink", false, 0, SECOND],
    ]);
    // What was taken is not said again for it.
    senses.retry();
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(told).toHaveLength(4);
  });

  it("wait for none of its readings, however many of those there are", () => {
    const { told, readings, senses, says } = board();
    for (let n = 0; n < 200; n += 1) senses.declared({ type: "reading", id: `r${String(n)}`, value: n, ageMs: 0 }, 0);
    expect(readings).toHaveLength(32);
    says("sink", true);
    expect(told).toHaveLength(1);
  });

  it("are told anew to an owner that begins anew, as old as they are", async () => {
    const { told, senses, says } = board();
    says("sink", true, 40);
    says("hatch", false);
    await vi.advanceTimersByTimeAsync(4 * SECOND);
    senses.again();
    expect(told.slice(2)).toEqual([
      { id: "sink", on: true, ageMs: 4_040, atMs: 4 * SECOND },
      { id: "hatch", on: false, ageMs: 4 * SECOND, atMs: 4 * SECOND },
    ]);
  });

  it("are not taken of a board with no manifest, and what says no state is passed over", () => {
    expect(board({ manifest: false }).says("sink", true)).toBe(false);
    const { told, senses } = board();
    expect(senses.event({ type: "event", id: "b1", ageMs: 0 }, 0)).toBe(true);
    expect(senses.event({ type: "event", id: "b1", ageMs: 0, data: { held_ms: 420 } }, 0)).toBe(true);
    expect(told).toEqual([]);
  });

  it("begin at once also where the owner has just refused that it is not so", async () => {
    const { told, owner, says } = board();
    owner.takes = false;
    says("sink", false);
    await vi.advanceTimersByTimeAsync(100);
    owner.takes = true;
    says("sink", true);
    expect(told.at(-1)).toMatchObject({ id: "sink", on: true, atMs: 100 });
  });

  it("are told as they were last read before the board went away, be it ever so soon", async () => {
    const { told, says, senses } = board();
    says("hatch", false);
    says("hatch", true);
    says("hatch", false);
    await vi.advanceTimersByTimeAsync(300);
    expect(told.map(({ on }) => on)).toEqual([false, true]);
    senses.declared({ type: "reading", id: "warmth", value: 20, ageMs: 0 }, 0);
    senses.close();
    expect(told.at(-1)).toEqual({ id: "hatch", on: false, ageMs: 300, atMs: 300 });
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(told).toHaveLength(3);
  });

  it("are tried again once the board is gone where one is so, with their true age, until one is taken or the board is back", async () => {
    const { told, owner, says, senses } = board();
    owner.takes = false;
    says("hatch", false);
    says("sink", true);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(senses.owes()).toBe(true);
    senses.close();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(told.slice(2).map(({ id, ageMs }) => [id, ageMs])).toEqual([
      ["sink", 5 * SECOND],
      ["sink", 10 * SECOND],
    ]);
    owner.takes = true;
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(told).toHaveLength(5);
    expect(senses.owes()).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(told).toHaveLength(5);

    const other = board();
    other.owner.takes = false;
    other.says("sink", true);
    other.senses.close();
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(other.senses.owes()).toBe(true);
    other.senses.stop();
    expect(other.senses.owes()).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(other.told).toHaveLength(1);
  });

  it("are not news where one was well more than an hour ago, and are where it was not", () => {
    const { told, says } = board();
    says("sink", false, 3_600_001);
    expect(told).toEqual([]);
    says("sink", true, 7_200_000);
    expect(told).toMatchObject([{ id: "sink", on: true, ageMs: 3_600_000 }]);
  });

  it("are not so any more also where that was long ago, of what was said to be so here", async () => {
    const { told, says } = board();
    says("sink", true, 7_200_000);
    await vi.advanceTimersByTimeAsync(SECOND);
    says("sink", false, 3_700_000);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(told.map(({ on }) => on)).toEqual([true, false]);
  });

  it("are said until they are taken however long ago one began", async () => {
    const { told, owner, says } = board();
    owner.takes = false;
    says("sink", true, 7_200_000);
    await vi.advanceTimersByTimeAsync(6 * SECOND);
    owner.takes = true;
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(told.map(({ on, ageMs }) => [on, ageMs])).toEqual(Array(3).fill([true, 3_600_000]));
  });

  it("are over, once the board is gone, for each that it says otherwise of as it is back, also while one is being answered", async () => {
    const { told, owner, says, senses } = board();
    owner.takes = false;
    says("sink", true);
    says("floor", true);
    senses.close();
    senses.outdone("sink");
    await vi.advanceTimersByTimeAsync(6 * SECOND);
    expect(told.map(({ id }) => id)).toEqual(["sink", "floor", "floor"]);
    senses.outdone("floor");
    expect(senses.owes()).toBe(false);
  });
});

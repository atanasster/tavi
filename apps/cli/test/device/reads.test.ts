import { describe, expect, it } from "vitest";

import { createReads, type ReadSource, type ScreenLight } from "../../src/features/device/reads.js";

/** What is read for the screens of a home, on a clock the test moves. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function setUp() {
  const at = { now: Date.parse("2026-12-23T10:00:00.000Z"), fails: false, takes: 0 };
  const timers = new Set<{ readonly at: number; readonly act: () => void }>();
  const counts = new Map<string, number>();
  const ended: string[] = [];
  const settles = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  const reads = createReads({
    now: () => new Date(at.now).toISOString(),
    after: (ms, act) => {
      const timer = { at: at.now + ms, act };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  });
  const source = (key: string, kind = "price", rests?: number): ReadSource<string> => ({
    key,
    kind,
    everyMs: kind === "price" ? { lit: 15_000, dimmed: MINUTE } : { lit: 15 * MINUTE, dimmed: 15 * MINUTE },
    read: async (signal) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      signal.addEventListener("abort", () => ended.push(key));
      if (at.takes > 0) await new Promise(() => {});
      if (at.fails) throw new Error("no network");
      return `${key} ${String(at.now)}`;
    },
    restsMs: () => rests,
  });
  /** One screen, which can be told what is on it. */
  const screen = (sources: readonly ReadSource<string>[], light: ScreenLight = "lit") => {
    const shows = { sources, light, untilMs: Number.POSITIVE_INFINITY, told: 0 };
    const watch = reads.watch({ wants: () => shows, told: () => void (shows.told += 1) });
    watch.changed();
    return { shows, ...watch };
  };
  const pass = async (ms: number): Promise<void> => {
    const until = at.now + ms;
    await settles();
    for (;;) {
      const [next] = [...timers].filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at);
      if (next === undefined) break;
      timers.delete(next);
      at.now = next.at;
      next.act();
      await settles();
    }
    at.now = until;
  };
  return { at, counts, ended, pass, reads, screen, source, timers };
}

describe("what is read for the screens of a home", () => {
  it("reads what a lit screen shows, seldom for one that is dimmed, and nothing for one that is dark", async () => {
    const { counts, pass, screen, source, timers } = setUp();
    const desk = screen([source("Bitcoin")]);
    await pass(10 * MINUTE - 1);
    expect(counts.get("Bitcoin")).toBe(40);
    desk.shows.light = "dimmed";
    desk.changed();
    counts.clear();
    await pass(10 * MINUTE);
    expect(counts.get("Bitcoin")).toBe(10);
    desk.shows.light = "dark";
    desk.changed();
    counts.clear();
    await pass(HOUR);
    expect(counts.size).toBe(0);
    expect(timers.size).toBe(0);
  });

  it("reads one thing once for every screen that shows it, as often as the first of them wants it", async () => {
    const { counts, pass, screen, source } = setUp();
    const desk = screen([source("Bitcoin")]);
    const shelf = screen([source("Bitcoin")], "dimmed");
    await pass(10 * MINUTE - 1);
    expect(counts.get("Bitcoin")).toBe(40);
    expect(desk.shows.told).toBe(shelf.shows.told);
    desk.gone();
    counts.clear();
    await pass(10 * MINUTE);
    expect(counts.get("Bitcoin")).toBe(10);
    shelf.gone();
    counts.clear();
    await pass(HOUR);
    expect(counts.size).toBe(0);
  });

  it("has the last value of a page that is come back to at once, and a new one right after", async () => {
    const { at, counts, pass, reads, screen, source } = setUp();
    const [bitcoin, apple] = [source("Bitcoin"), source("Apple")];
    const desk = screen([bitcoin]);
    await pass(1_000);
    const before = reads.last(bitcoin)?.value;
    desk.shows.sources = [apple];
    desk.changed();
    await pass(5 * MINUTE);
    expect(counts.get("Bitcoin")).toBe(1);
    desk.shows.sources = [bitcoin];
    desk.changed();
    expect(reads.last(bitcoin)?.value).toBe(before);
    await pass(0);
    expect(reads.last(bitcoin)?.value).toBe(`Bitcoin ${String(at.now)}`);
    // Turned to again while it is still new, it is not read.
    desk.shows.sources = [apple];
    desk.changed();
    desk.shows.sources = [bitcoin];
    desk.changed();
    await pass(1_000);
    expect(counts.get("Bitcoin")).toBe(2);
  });

  it("lets what rests rest for that page alone", async () => {
    const { counts, pass, screen, source } = setUp();
    screen([source("Bitcoin"), source("Apple", "price", 10 * MINUTE)]);
    await pass(HOUR - 1);
    expect(counts.get("Bitcoin")).toBe(240);
    expect(counts.get("Apple")).toBe(6);
  });

  it("keeps the last value when a reading is missed, counts how many were, and tries again soon", async () => {
    const { at, pass, reads, screen, source } = setUp();
    const apple = source("Apple", "price", 10 * MINUTE);
    screen([apple]);
    await pass(1_000);
    const value = reads.last(apple)?.value;
    at.fails = true;
    await pass(11 * MINUTE);
    expect(reads.last(apple)).toMatchObject({ value, missed: 5 });
    at.fails = false;
    await pass(15_000);
    expect(reads.last(apple)?.missed).toBe(0);
  });

  it("tries again within a minute what is seldom read and was missed", async () => {
    const { at, counts, pass, screen, source } = setUp();
    at.fails = true;
    screen([source("Sofia", "weather")]);
    await pass(1_000);
    expect(counts.get("Sofia")).toBe(1);
    at.fails = false;
    await pass(MINUTE);
    expect(counts.get("Sofia")).toBe(2);
    await pass(14 * MINUTE);
    expect(counts.get("Sofia")).toBe(2);
    await pass(MINUTE);
    expect(counts.get("Sofia")).toBe(3);
  });

  it("does not wait for a slow kind, and gives up on what nobody shows any more", async () => {
    const { at, counts, ended, pass, screen, source } = setUp();
    at.takes = 1;
    const desk = screen([source("Oslo", "weather")]);
    await pass(0);
    at.takes = 0;
    desk.shows.sources = [...desk.shows.sources, source("Bitcoin")];
    desk.changed();
    await pass(MINUTE - 1);
    expect(counts.get("Bitcoin")).toBe(4);
    expect(counts.get("Oslo")).toBe(1);
    desk.shows.sources = [source("Bitcoin")];
    desk.changed();
    expect(ended).toEqual(["Oslo"]);
  });

  it("reads one page of prices and one of weather through a day on the desk no more than they are looked at", async () => {
    const { counts, pass, screen, source } = setUp();
    const [bitcoin, oslo] = [source("Bitcoin"), source("Oslo", "weather")];
    const desk = screen([bitcoin]);
    // Eight hours lit, each with two minutes of the weather; four dimmed; and the night dark.
    for (let hour = 0; hour < 8; hour += 1) {
      await pass(58 * MINUTE);
      desk.shows.sources = [oslo];
      desk.changed();
      await pass(2 * MINUTE);
      desk.shows.sources = [bitcoin];
      desk.changed();
    }
    desk.shows.light = "dimmed";
    desk.changed();
    await pass(4 * HOUR);
    desk.shows.light = "dark";
    desk.changed();
    await pass(12 * HOUR);
    expect(counts.get("Oslo")).toBe(8);
    const looked = 8 * 58 * 4 + 4 * 60;
    expect(Math.abs((counts.get("Bitcoin") ?? 0) - looked)).toBeLessThan(looked / 100);
  });
});

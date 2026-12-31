import {
  HOME_HISTORY_HOUR_S,
  HOME_HISTORY_STEP_S,
  instantForLocalTime,
  metersMoved,
  type Home,
  type HomeHistoryStretch,
  type HomeHistoryMove,
  type HomeThing,
} from "@tavi/contracts";
import { DatabaseClient } from "@tavi/runtime";
import { createHomeRecorder, joinedStretches } from "@tavi/sensors";
import { fakePlug, fakeThings, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHomeThings } from "../../../src/features/things/owner.js";
import { createHomePower, METERS_QUIET } from "../../../src/features/things/power.js";
import { meterDays, powerDays, sumOf } from "../../../src/features/things/power-sums.js";

const ZONE = "Europe/Sofia";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const directories = temporaryDirectories();
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).toReversed()) await stop();
  directories.cleanup();
});

const ID = (n: number): string => `fake:home/${String(n)}`;
const plug = (n: number, more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: ID(n), kind: "plug", room: "Kitchen", name: `plug ${String(n)}` },
  has: [
    { part: "1", is: "onOff" },
    { part: "2", is: "power" },
    { part: "2", is: "energy" },
  ],
  ...more,
});
const homeOf = (...things: HomeThing[]): Home => ({
  rooms: [
    { id: "r1", name: "Kitchen" },
    { id: "r2", name: "Hall" },
  ],
  things,
});

/** An owner with plugs whose meters say what a test has them say, on a clock that it moves. */
async function metered(home: Home, startAt = Date.parse("2026-12-14T10:00:00.000Z")) {
  const clock = { wall: startAt, mono: 1_000 };
  const databasePath = `${directories.create()}/power.db`;
  const store = await DatabaseClient.open({ databasePath, artifactsDirectory: `${databasePath}-artifacts` });
  stops.push(async () => await store.close());
  const { homeHistory, workspaceSettings } = store.asPort().repositories;
  /** The home as its owner keeps it: with it goes what is not remembered any more. */
  const saves = async (now: Home, historyMoved: readonly HomeHistoryMove[] = []): Promise<void> => {
    const { settings, revision } = await workspaceSettings.get("default");
    await workspaceSettings.set({
      ...{ workspaceId: "default", settings: { ...settings, home: now }, expectedRevision: revision, actor: "test" },
      ...{ now: new Date(clock.wall).toISOString(), historyMoved: [...historyMoved] },
    });
  };
  await saves(home);
  const reads = { isBroken: false };
  const timers = new Map<object, { run: () => void; ms: number }>();
  const live = async () => {
    const power = createHomePower({
      things: () => things,
      store: {
        ...{ keep: homeHistory.keep.bind(homeHistory), add: homeHistory.add.bind(homeHistory) },
        stretches: async (...of) => {
          if (reads.isBroken) throw new Error("the disk is gone");
          return await homeHistory.stretches(...of);
        },
      },
      recorder: async () => ({
        recorder: createHomeRecorder({ monotonicMs: () => clock.mono, wallMs: () => clock.wall, quiet: METERS_QUIET }),
        joinedStretches,
      }),
      monotonicMs: () => clock.mono,
      warn: (message) => (reads.isBroken ? undefined : expect.fail(message)),
      time: {
        now: () => clock.wall,
        setInterval: (run, ms) => {
          const timer = {};
          timers.set(timer, { run, ms });
          return timer;
        },
        clearInterval: (timer) => void timers.delete(timer as object),
      },
    });
    const things = createHomeThings({ monotonicMs: () => clock.mono, warn: () => undefined, onDrawn: power.drawn });
    const fake = fakeThings(
      "fake:home",
      home.things.map(({ id }) => fakePlug(id)),
    );
    stops.push(things.attach(fake.provider));
    await vi.waitFor(() => expect(home.things.every(({ id }) => things.state(id) === "there")).toBe(true));
    await power.renew("default", home);
    return { power, fake };
  };
  return {
    clock,
    live,
    saves,
    breaks: (): void => void (reads.isBroken = true),
    /** Time goes by a minute at a time, as an owner's timers have it. */
    pass: (minutes: number): void => {
      for (let minute = 1; minute <= minutes; minute += 1) {
        clock.wall += MINUTE;
        clock.mono += MINUTE;
        for (const { run, ms } of timers.values()) if (ms <= MINUTE || minute % 10 === 0) run();
      }
    },
  };
}

describe("what the home draws", () => {
  it("is taken at once where it is another figure to a person, and else by the minute", async () => {
    const home = homeOf(plug(1, { remember: "month", has: [{ part: "2", is: "power" }] }));
    const { clock, live, pass } = await metered(home);
    const { fake, power } = await live();
    fake.says(ID(1), "2", "power", 0);
    // A kettle of 2 kW for a minute and a half.
    fake.says(ID(1), "2", "power", 2_000_000);
    pass(1);
    clock.wall += 30_000;
    clock.mono += 30_000;
    fake.says(ID(1), "2", "power", 0);
    pass(20);
    const { home: all, things } = await power.report("default", home, ZONE);
    expect(all).toMatchObject({ watts: 0, today: 0.05, isLearning: true, isWorkedOut: true });
    expect(things).toMatchObject([{ id: ID(1), name: "plug 1", room: "Kitchen", today: 0.05 }]);
  });

  it("goes by the counter where there is one, also through a restart of the owner", async () => {
    const home = homeOf(plug(1, { remember: "year" }));
    const { live, pass } = await metered(home);
    const first = await live();
    pass(30);
    first.fake.says(ID(1), "2", "energy", 1_600_000);
    pass(10);
    expect((await first.power.report("default", home, ZONE)).home?.today).toBeCloseTo(0.1, 2);
    await first.power.stop();
    const again = await live();
    // It counted on while nobody listened.
    again.fake.says(ID(1), "2", "energy", 1_850_000);
    pass(10);
    const { home: all } = await again.power.report("default", home, ZONE);
    expect(all?.today).toBeCloseTo(0.35, 2);
    expect(all).not.toHaveProperty("isWorkedOut");
  });

  it("is summed by the room and for the home, with those that are not remembered in its watts alone", async () => {
    const home = homeOf(plug(1, { remember: "month" }), plug(2), plug(3, { room: "Hall", remember: "month" }));
    const { live, pass } = await metered(home);
    const { fake, power } = await live();
    fake.says(ID(3), "2", "power", 100_000);
    for (const n of [1, 2, 3]) fake.says(ID(n), "2", "energy", 1_510_000);
    pass(5);
    // The counters went on by 10 Wh in the first minute, and for the other four it goes by their watts.
    const { home: all, rooms } = await power.report("default", home, ZONE);
    expect(all).toMatchObject({ watts: 116, today: 0.027, unremembered: 1 });
    expect(rooms).toMatchObject([
      { room: "Kitchen", watts: 16, today: 0.011, unremembered: 1 },
      { room: "Hall", watts: 100, today: 0.017 },
    ]);
  });

  it("is what the one meter of the whole home says, and the others are parts of that", async () => {
    const home = homeOf(plug(1), plug(2, { kind: "meter", room: "Hall", whole: true }));
    const { live } = await metered(home);
    const { fake, power } = await live();
    fake.says(ID(2), "2", "power", 900_000);
    const { home: all, rooms, things } = await power.report("default", home, ZONE);
    expect(all).toMatchObject({ watts: 900, isWhole: true, days: [] });
    expect(rooms).toMatchObject([{ room: "Kitchen", watts: 8 }]);
    expect(things).toMatchObject([{ id: ID(1) }, { id: ID(2), whole: true }]);
  });

  it("is not told of one that does not answer, nor written of it", async () => {
    const home = homeOf(plug(1, { remember: "month", has: [{ part: "2", is: "power" }] }));
    const { live, pass } = await metered(home);
    const { fake, power } = await live();
    fake.says(ID(1), "2", "power", 60_000);
    pass(10);
    fake.away(ID(1));
    pass(60);
    const { home: all } = await power.report("default", home, ZONE);
    expect(all).not.toHaveProperty("watts");
    expect(all?.today).toBeCloseTo(0.01, 2);
  });
});

describe("what is remembered of it", () => {
  const TWO = [
    { part: "2", is: "power" as const },
    { part: "2", is: "energy" as const },
  ];

  it("ends with a no while the owner runs, and begins from nothing with the next yes", async () => {
    const home = homeOf(plug(1, { remember: "month", has: TWO }));
    const { live, pass, saves } = await metered(home);
    const { fake, power } = await live();
    fake.says(ID(1), "2", "energy", 1_600_000);
    pass(20);
    const without = homeOf(plug(1, { has: TWO }));
    await saves(without);
    await power.renew("default", without);
    fake.says(ID(1), "2", "energy", 2_600_000);
    pass(20);
    const none = (await power.report("default", without, ZONE)).home;
    expect(none).toMatchObject({ unremembered: 1, days: [] });
    expect(none).not.toHaveProperty("today");
    await saves(home);
    await power.renew("default", home);
    fake.says(ID(1), "2", "energy", 2_610_000);
    pass(20);
    // Neither what was used before the no, nor what was used after it.
    expect((await power.report("default", home, ZONE)).home?.today).toBeLessThan(0.02);
  });

  it("goes on as the next one's with what was not in the store yet", async () => {
    const home = homeOf(plug(1, { remember: "month", has: TWO }), plug(2, { has: TWO }));
    const { live, pass, saves } = await metered(home);
    const { fake, power } = await live();
    fake.says(ID(1), "2", "energy", 1_550_000);
    pass(5);
    await power.save();
    const next = homeOf(plug(2, { remember: "month", has: TWO }));
    await saves(next, metersMoved(plug(1, { has: TWO }), plug(2, { has: TWO })));
    await power.renew("default", next);
    expect((await power.report("default", next, ZONE)).home?.today).toBeCloseTo(0.05, 2);
  });

  it("is refused where it cannot be read, and is no sum that is still being learned", async () => {
    const home = homeOf(plug(1, { remember: "month", has: TWO }));
    const { live, breaks } = await metered(home);
    const { power } = await live();
    expect((await power.report("default", home, ZONE)).home).toMatchObject({ isLearning: true });
    breaks();
    await expect(power.report("default", home, ZONE)).rejects.toThrow("could not be read");
  });

  it("says nothing of learning at one that never answers", async () => {
    const home = homeOf(plug(1, { remember: "month", has: TWO }));
    const { live } = await metered(home);
    const { fake, power } = await live();
    fake.away(ID(1));
    expect((await power.report("default", home, ZONE)).home).not.toHaveProperty("isLearning");
  });
});

describe("the days of a meter", () => {
  /** Each hour of `days` before `now` at so many watts, by the day and the hour there. */
  const hours = (now: number, days: number, watts: (daysAgo: number) => number): HomeHistoryStretch[] =>
    Array.from({ length: days * 24 }, (_, at) => {
      const start = Math.floor(now / HOUR) * HOUR - (at + 1) * HOUR;
      const mean = watts((now - start) / DAY) * 1_000;
      return { at: start / 1_000, low: mean, mean, high: mean, covered: HOME_HISTORY_HOUR_S };
    });
  const day = (now: number, days: number, watts: (daysAgo: number) => number) => {
    const period = powerDays(now, ZONE);
    const today = period.starts.at(-1) ?? now;
    const all = hours(now, days, watts);
    const part = (from: number, until: number) => ({ ...{ from, until, drawn: [] }, step: HOME_HISTORY_HOUR_S }) as const;
    return sumOf(period, [
      {
        ...{ watts: undefined, isThere: true },
        used: meterDays(period, [
          [
            { ...part(period.starts[0] ?? 0, today), counted: all.filter(({ at }) => at * 1_000 < today) },
            { ...part(today, now), counted: all.filter(({ at }) => at * 1_000 >= today) },
          ],
        ]),
      },
    ]);
  };
  const NOON = instantForLocalTime({ year: 2026, month: 12, day: 14, hour: 12, minute: 0 }, ZONE).getTime();

  it("are those of the home's own clock, and today is set against the same hours of other days", () => {
    const { today, usual, days, isLearning } = day(NOON, 10, (daysAgo) => (daysAgo < 0.6 ? 200 : 100));
    expect(today).toBeCloseTo(2.4, 5);
    expect(usual).toBeCloseTo(1.2, 5);
    expect(days.map(({ day: name }) => name)).toEqual([
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
    ]);
    expect(days[5]?.kWh).toBeCloseTo(2.4 + 0.2, 5);
    expect(isLearning).toBeUndefined();
  });

  it("say nothing of what is usual before a week of them, and nothing of a day that nobody saw", () => {
    const { usual, days, isLearning } = day(NOON, 3, () => 100);
    expect(usual).toBeUndefined();
    expect(days.map(({ kWh }) => kWh === null)).toEqual([true, true, true, false, false, false, false]);
    expect(isLearning).toBeUndefined();
    expect(day(NOON, 0.5, () => 100)).toMatchObject({ isLearning: true, today: 1.2 });
  });

  it("are not known where nobody measured, and are then no example of what is usual", () => {
    const period = powerDays(NOON, ZONE);
    const today = period.starts.at(-1) ?? NOON;
    // Watts alone, with nobody there from ten days ago until the day before yesterday.
    const drawn = hours(NOON, 28, () => 100).filter(({ at }) => at * 1_000 < NOON - 10 * DAY || at * 1_000 >= today - 2 * DAY);
    const part = (from: number, until: number) => ({ ...{ from, until, counted: undefined }, step: HOME_HISTORY_HOUR_S }) as const;
    const used = meterDays(period, [
      [
        { ...part(period.starts[0] ?? 0, today), drawn: drawn.filter(({ at }) => at * 1_000 < today) },
        { ...part(today, NOON), drawn: drawn.filter(({ at }) => at * 1_000 >= today) },
      ],
    ]);
    const { usual, days } = sumOf(period, [{ watts: 100, isThere: true, used }]);
    expect(days.map(({ kWh }) => kWh)).toEqual([null, null, null, null, 2.4, 2.4, 1.2]);
    expect(usual).toBeCloseTo(1.2, 5);
    expect(used.byNow.filter((one) => one === undefined).length).toBeGreaterThanOrEqual(8);
  });

  it("are set against the same time by the clock on the wall on the day that it is changed", () => {
    const noon = instantForLocalTime({ year: 2026, month: 10, day: 25, hour: 12, minute: 0 }, ZONE).getTime();
    const { today, usual } = day(noon, 10, () => 100);
    expect([today, usual]).toEqual([1.3, 1.2]);
  });

  it("are longer and shorter where the clocks are changed", () => {
    const after = instantForLocalTime({ year: 2026, month: 10, day: 26, hour: 12, minute: 0 }, ZONE).getTime();
    expect(day(after, 5, () => 100).days.at(-2)).toEqual({ day: "2026-10-25", kWh: 2.5 });
  });

  it("begin in the middle of an hour where a zone has them do so, and nothing is counted twice", () => {
    const zone = "Asia/Kathmandu";
    const now = instantForLocalTime({ year: 2026, month: 12, day: 14, hour: 12, minute: 0 }, zone).getTime();
    const period = powerDays(now, zone);
    const today = period.starts.at(-1) ?? now;
    const [past, latest] = [hours(now, 12, () => 60), Array.from({ length: 12 * 6 + 1 }, (_, at) => at)];
    const tens = latest.map((at) => {
      const start = Math.floor(today / 600_000) * 600 + at * HOME_HISTORY_STEP_S;
      return { at: start, low: 60_000, mean: 60_000, high: 60_000, covered: HOME_HISTORY_STEP_S };
    });
    const used = meterDays(period, [
      [
        { ...{ from: period.starts[0] ?? 0, until: today, step: HOME_HISTORY_HOUR_S }, drawn: past, counted: undefined },
        { ...{ from: today, until: now, step: HOME_HISTORY_STEP_S }, drawn: tens, counted: undefined },
      ],
    ]);
    expect(used.days.at(-1)).toBeCloseTo(12 * 60_000, 0);
    expect(used.days.at(-2)).toBeCloseTo(24 * 60_000, 0);
    expect(used.isWorkedOut).toBe(true);
  });
});

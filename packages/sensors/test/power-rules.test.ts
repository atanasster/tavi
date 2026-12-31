import { HOME_HISTORY_STEP_S, type HomeHistoryStretch } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { powerNoticed, type PowerWatched, type WatchedMeter } from "../src/index.js";

/** Four weeks of made-up days, and what the rules say of the last one. */

const ZONE = "Europe/Sofia";
/** A Thursday, five past eight in the evening there. */
const NOW = Date.parse("2026-12-10T18:05:00.000Z");
const STEP_MS = HOME_HISTORY_STEP_S * 1_000;
const DAY_MS = 86_400_000;

/** Watts at a time: the day (0: today, 1: yesterday), and the hour with its part. */
type Draws = (daysAgo: number, hour: number) => number | undefined;
function drew(draws: Draws, { days = 29, now = NOW } = {}): readonly HomeHistoryStretch[] {
  // Its clock is two hours before UTC's in December, all four weeks of them.
  const local = (ms: number): number => ms + 2 * 3_600_000;
  const today = Math.floor(local(now) / DAY_MS);
  const until = Math.floor(now / STEP_MS) * STEP_MS;
  return Array.from({ length: days * 144 }, (_, back) => until - (days * 144 - back) * STEP_MS).flatMap((at) => {
    const mean = draws(today - Math.floor(local(at) / DAY_MS), (local(at) % DAY_MS) / 3_600_000);
    if (mean === undefined) return [];
    const mW = mean * 1_000;
    return [{ at: at / 1_000, low: mW * 0.9, mean: mW, high: mW * 1.1, covered: HOME_HISTORY_STEP_S }];
  });
}
/** A little more and less from one time to the next, the same each time that it is run. */
const about = (value: number, daysAgo: number, hour: number): number =>
  value * (0.95 + 0.1 * Math.abs(Math.sin(daysAgo * 12.9 + hour * 78.2)));

const fridge: Draws = (daysAgo, hour) => (Math.floor(hour * 6 + daysAgo) % 5 < 2 ? about(90, daysAgo, hour) : 1.5);
/** From about seven to about nine in the evening, on some days until ten. */
const heater: Draws = (daysAgo, hour) => (hour >= 19 && hour < 21 + (daysAgo % 3) / 2 ? about(1_200, daysAgo, hour) : 0.3);
const lamp: Draws = (daysAgo, hour) => (hour >= 18 && hour < 23 - (daysAgo % 2) ? 9 : 0);
/** Twice a week, in the morning. */
const washer: Draws = (daysAgo, hour) => (daysAgo % 7 < 2 && hour >= 9 && hour < 11 ? about(700, daysAgo, hour) : 0.8);

const meter = (name: string, holds: WatchedMeter["thing"]["holds"], its: readonly HomeHistoryStretch[], isThere = true): WatchedMeter => ({
  thing: {
    ...{ id: `fake:home/${name}`, kind: "plug", room: "Study", holds },
    has: [
      { part: "1", is: "onOff" },
      { part: "2", is: "power" },
    ],
  },
  ...{ name, isThere, drew: its },
});
const period = (now: number): PowerWatched["period"] => {
  const today = Math.floor((now + 2 * 3_600_000) / DAY_MS);
  const days = Array.from({ length: 29 }, (_, at) => (today - 28 + at) * DAY_MS);
  return {
    ...{ now, starts: days.map((day) => day - 2 * 3_600_000) },
    names: days.map((day) => new Date(day).toISOString().slice(0, 10)),
  };
};
function watched(meters: readonly WatchedMeter[], more: Partial<PowerWatched> = {}, now = NOW): PowerWatched {
  return { ...{ period: period(now), zone: ZONE, meters, isSomebodyIn: undefined }, ...more };
}
/** What is said, by the rule that found it, and of which thing. */
const said = (of: PowerWatched): readonly string[] =>
  powerNoticed(of).signals.map(({ rule, key }) => (key.startsWith("thing:") ? key.replace("thing:fake:home/", `${rule}:`) : key));
/** Without what was drawn from `from` hours ago to `to`: nobody listened. */
const unheard = (its: readonly HomeHistoryStretch[], from: number, to: number) =>
  its.filter(({ at }) => at * 1_000 < NOW - from * 3_600_000 || at * 1_000 >= NOW - to * 3_600_000);
/** What is said of the things one by one: the home's days are said beside it. */
const ofThings = (of: PowerWatched) => powerNoticed(of).signals.filter(({ key }) => !key.startsWith("day:"));

describe("four usual weeks", () => {
  const usual = [meter("fridge", "alwaysOn", drew(fridge)), meter("heater", "heater", drew(heater)), meter("lamp", "lamp", drew(lamp))];

  it("raise nothing at any hour of the day after them, with a thing among them that is used twice a week", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const now = NOW + hour * 3_600_000;
      const at = { now };
      const meters = [
        meter("fridge", "alwaysOn", drew(fridge, at)),
        meter("heater", "heater", drew(heater, at)),
        meter("lamp", "lamp", drew(lamp, at)),
        meter("washer", "other", drew(washer, at)),
      ];
      expect(said(watched(meters, {}, now)), new Date(now).toISOString()).toEqual([]);
    }
  });

  it("are needed: of a thing that is new nothing is said", () => {
    const on: Draws = (daysAgo, hour) => (daysAgo === 0 ? 1_200 : heater(daysAgo, hour));
    expect(said(watched([meter("heater", "heater", drew(on, { days: 12 }))]))).toEqual([]);
    expect(said(watched([meter("heater", "heater", drew(on, { days: 16 }))]))).toEqual(["left:heater"]);
  });

  it("say nothing of a thing that is away, and take back nothing that was said of it", () => {
    const { signals, unjudged } = powerNoticed(watched([...usual.slice(1), meter("fridge", "alwaysOn", drew(fridge), false)]));
    expect(signals).toEqual([]);
    expect(unjudged).toEqual(["day:", "thing:fake:home/fridge"]);
  });
});

describe("what is not as usual", () => {
  /** Since it was on yesterday evening. */
  const leftOn: Draws = (daysAgo, hour) => (daysAgo === 0 || (daysAgo === 1 && hour >= 19) ? about(1_200, 0, hour) : heater(daysAgo, hour));

  it("is a heater that was left on, with how long, its name and that it can be turned off", () => {
    expect(ofThings(watched([meter("heater", "heater", drew(leftOn))]))).toEqual([
      {
        ...{ rule: "left", key: "thing:fake:home/heater", hash: "on", title: "Something has been on for much longer than it ever is" },
        data: {
          ...{ thing: "heater", room: "Study", onForHours: 25, longestBeforeHours: 3 },
          ...{ drawsW: expect.any(Number), canBeTurnedOff: true },
        },
      },
    ]);
  });

  it("is not a heater that somebody at home has on, nor something that nobody said what it is", () => {
    const on = drew(leftOn);
    // What was said of it while nobody was in is not taken back, to be said again once they leave.
    const withSomebody = watched([meter("heater", "heater", on)], { isSomebodyIn: true });
    expect(ofThings(withSomebody)).toEqual([]);
    expect(powerNoticed(withSomebody).unjudged).toEqual(["day:", "thing:fake:home/heater"]);
    expect(ofThings({ ...withSomebody, isSomebodyIn: false })).toMatchObject([{ rule: "left" }]);
    expect(ofThings(watched([meter("heater", undefined, on)]))).toEqual([]);
  });

  it("is one matter for as long as it lasts, by whichever rule it is found", () => {
    const since11: Draws = (daysAgo, hour) => (daysAgo === 0 && hour >= 11 ? about(1_200, 0, hour) : heater(daysAgo, hour));
    const at = (hours: number) => {
      const now = NOW + hours * 3_600_000;
      // The day on which it began moves back.
      const past = Math.floor((now + 2 * 3_600_000) / DAY_MS) - Math.floor((NOW + 2 * 3_600_000) / DAY_MS);
      const then: Draws = (daysAgo, hour) => (daysAgo < past ? about(1_200, 0, hour) : since11(daysAgo - past, hour));
      return powerNoticed(watched([meter("heater", "heater", drew(then, { now }))], { isSomebodyIn: false }, now));
    };
    expect(at(-9).signals).toEqual([]);
    expect([-7, -3, 0, 24, 72, 12 * 24].map((hours) => at(hours).signals.map(({ key, hash }) => [key, hash])[0])).toEqual(
      Array.from({ length: 6 }, () => ["thing:fake:home/heater", "on"]),
    );
    // After weeks of it, what was usual is forgotten: nothing is taken back.
    expect(at(20 * 24).unjudged).toContain("thing:fake:home/heater");
  });

  it("is a freezer that stopped, once that is longer than it ever rests, and is not offered to be turned off", () => {
    const stopped =
      (since: number): Draws =>
      (daysAgo, hour) =>
        daysAgo === 0 && hour >= since ? 0 : fridge(daysAgo, hour);
    expect(said(watched([meter("freezer", "alwaysOn", drew(stopped(19.5)))]))).toEqual([]);
    const { signals } = powerNoticed(watched([meter("freezer", "alwaysOn", drew(stopped(17)))]));
    expect(signals).toMatchObject([{ rule: "stopped", hash: "stopped", data: { nothingForHours: 3, longestRestBeforeHours: 0.5 } }]);
    expect(signals[0]?.data).not.toHaveProperty("canBeTurnedOff");
  });

  it("is a router that has no rest at all, an hour after it lost its power", () => {
    const router =
      (since: number): Draws =>
      (daysAgo, hour) =>
        daysAgo === 0 && hour >= since ? 0 : about(8, daysAgo, hour);
    expect(said(watched([meter("router", "alwaysOn", drew(router(24)))]))).toEqual([]);
    expect(said(watched([meter("router", "alwaysOn", drew(router(19)))]))).toEqual(["stopped:router"]);
  });

  it("is something that draws far more than at this hour before, for an hour and for as long as it goes on", () => {
    const pump =
      (since: number, days = 0): Draws =>
      (daysAgo, hour) =>
        daysAgo < days || (daysAgo === days && hour >= since) ? about(400, daysAgo, hour) : about(120, daysAgo, hour);
    expect(said(watched([meter("pump", "pump", drew(pump(19.5)))]))).toEqual([]);
    expect(powerNoticed(watched([meter("pump", "pump", drew(pump(18)))])).signals).toMatchObject([
      { rule: "more", data: { hours: 2, usuallyAtMostW: expect.any(Number) } },
    ]);
    // Four days later it is not usual yet.
    expect(said(watched([meter("pump", "pump", drew(pump(18, 4)))]))).toContain("more:pump");
  });

  it("is a lamp in the small hours, at which it was off for four weeks", () => {
    const now = Date.parse("2026-12-11T01:05:00.000Z");
    const night: Draws = (daysAgo, hour) => (daysAgo === 0 && hour >= 1.5 ? 9 : lamp(daysAgo, hour));
    expect(powerNoticed(watched([meter("lamp", "charger", drew(night, { now }))], {}, now)).signals).toMatchObject([
      { rule: "never", data: { sinceHour: 1, onForHours: 1.5 } },
    ]);
    // Three hours and three quarters further east its hours begin at other times than those of the world's clock.
    const east = powerNoticed({
      ...watched([meter("lamp", "charger", drew(night, { now }))], { isSomebodyIn: false }, now),
      zone: "Asia/Kathmandu",
    });
    expect(east.signals).toMatchObject([{ data: { sinceHour: 5 } }]);
    // By day, where nobody could know who is in, somebody may well have it on.
    const by = powerNoticed({ ...watched([meter("lamp", "charger", drew(night, { now }))], {}, now), zone: "Asia/Kathmandu" });
    expect(by.signals).toEqual([]);
  });

  it("is a day of which far more was used than on any before, from the morning after it on", () => {
    const party: Draws = (daysAgo, hour) => (daysAgo === 1 && hour < 16 ? 1_500 : about(200, daysAgo, hour));
    const home = [meter("all", "other", drew(party))];
    const { signals } = powerNoticed(watched(home));
    expect(signals.filter(({ key }) => key.startsWith("day:"))).toMatchObject([
      {
        key: "day:2026-12-09",
        data: {
          day: "2026-12-09",
          ofRememberedThings: 1,
          usedKWh: 25.6,
          mostBeforeKWh: expect.any(Number),
          mostlyBy: { thing: "all", usedKWh: 25.6 },
        },
      },
    ]);
    const night = Date.parse("2026-12-10T01:05:00.000Z");
    expect(said(watched([meter("all", "other", drew(party, { now: night }))], {}, night))).toEqual([]);
  });

  it("is the first of such days, and no day that is more only than such a day of the week", () => {
    const since =
      (days: number): Draws =>
      (daysAgo, hour) =>
        about(daysAgo <= days ? 900 : 200, daysAgo, hour);
    const ofDays = (draws: Draws) => said(watched([meter("all", "other", drew(draws))])).filter((key) => key.startsWith("day:"));
    expect(ofDays(since(1))).toEqual(["day:2026-12-09"]);
    expect(ofDays(since(2))).toEqual([]);
    const heats: Draws = (daysAgo, hour) => (daysAgo % 7 === 1 && daysAgo > 1 ? 100 : hour < 8 ? 900 : 100);
    expect(ofDays(heats)).toEqual([]);
  });

  it("is of the home's own meter where it has one, of which the plugs are a part", () => {
    const party: Draws = (daysAgo, hour) => (daysAgo === 1 && hour < 16 ? 1_500 : about(200, daysAgo, hour));
    const plug = meter("oven", "other", drew(party));
    const { thing, ...whole } = meter(
      "main",
      undefined,
      drew((daysAgo, hour) => about(900, daysAgo, hour)),
    );
    const main: WatchedMeter = { ...whole, thing: { ...thing, kind: "meter", whole: true } };
    expect(said(watched([plug]))).toEqual(["day:2026-12-09"]);
    expect(said(watched([plug, main]))).toEqual([]);
  });

  it("is a floor of the night that was higher on each of seven nights, and not on six", () => {
    const creeps =
      (nights: number): Draws =>
      (daysAgo, hour) =>
        about(100, daysAgo, hour) + (daysAgo < nights ? 45 : 0);
    const floor = (nights: number) =>
      powerNoticed(watched([meter("all", "other", drew(creeps(nights)))])).signals.filter(({ key }) => key === "floor:home");
    expect(floor(6)).toEqual([]);
    // One more plug since six days is no more electricity, and neither is one that is gone again.
    const all = meter(
      "all",
      "other",
      drew((daysAgo, hour) => about(100, daysAgo, hour)),
    );
    const late = meter(
      "late",
      "alwaysOn",
      drew((daysAgo, hour) => about(60, daysAgo, hour), { days: 8 }),
    );
    expect(said(watched([all, late]))).toEqual([]);
    expect(floor(7)).toMatchObject([{ data: { atLeastW: expect.any(Number), usuallyW: expect.any(Number) } }]);
  });

  it("says of what it speaks: of the home by its own meter, else of the things that are remembered and still there", () => {
    const party: Draws = (daysAgo, hour) => (daysAgo === 1 && hour < 16 ? 1_500 : about(200, daysAgo, hour));
    const { thing, ...rest } = meter("main", undefined, drew(party));
    const [ofHome] = powerNoticed(watched([{ ...rest, thing: { ...thing, kind: "meter", whole: true } }])).signals;
    expect(ofHome).toMatchObject({ title: expect.stringMatching(/^The home/u), data: { isWhole: true } });
    // A fan that was put away a week ago keeps nobody from judging the others.
    const away = meter(
      "fan",
      "other",
      drew((daysAgo, hour) => (daysAgo < 7 ? undefined : about(30, daysAgo, hour))),
      false,
    );
    const [ofThings] = powerNoticed(watched([meter("all", "other", drew(party)), away])).signals;
    expect(ofThings).toMatchObject({
      title: expect.stringMatching(/^The things whose power is remembered/u),
      data: { ofRememberedThings: 1 },
    });
  });

  it("is no floor that is higher by one thing of which that was told already", () => {
    const steady =
      (before: number, now: number): Draws =>
      (daysAgo, hour) =>
        about(daysAgo < 8 ? now : before, daysAgo, hour);
    const floors = (...meters: WatchedMeter[]) => said(watched(meters)).filter((key) => key.startsWith("floor:"));
    const router = meter("router", "alwaysOn", drew(steady(60, 60)));
    expect(floors(router, meter("pump", "pump", drew(steady(120, 380))))).toEqual([]);
    expect(floors(router, meter("pump", "pump", drew(steady(120, 165))))).toEqual(["floor:home"]);
  });

  it("is nothing where what is used now and then is used for an hour that begins at another minute", () => {
    // Every afternoon from half past two for a little over an hour: no whole hour of the clock was all of it.
    const odd: Draws = (daysAgo, hour) => {
      if (daysAgo === 0 && hour >= 19) return 650;
      if (hour >= 14.5 && hour < 15.6) return 650;
      return hour >= 19 && hour < 20 ? 200 : 1;
    };
    expect(said(watched([meter("washer", "other", drew(odd))]))).toEqual([]);
  });
});

describe("what was said and lasts", () => {
  const stopped: Draws = (daysAgo, hour) => (daysAgo === 0 && hour >= 5 ? 0 : fridge(daysAgo, hour));
  const on: Draws = (daysAgo, hour) => (daysAgo === 0 && hour >= 8 ? about(1_200, 0, hour) : heater(daysAgo, hour));

  it("is not over because nobody listened for a while", () => {
    for (const [name, holds, draws] of [
      ["freezer", "alwaysOn", stopped],
      ["heater", "heater", on],
    ] as const) {
      const its = meter(name, holds, unheard(drew(draws), 1.5, 1));
      const { signals, unjudged } = powerNoticed(watched([its]));
      expect(ofThings(watched([its]))).toEqual([]);
      expect(signals.map(({ key }) => key)).not.toContain(`thing:fake:home/${name}`);
      expect(unjudged).toContain(`thing:fake:home/${name}`);
    }
    // And of a lamp that was on as they began to listen, nobody knows since when.
    const evening = unheard(
      drew((daysAgo, hour) => (daysAgo === 0 && hour >= 18 ? 9 : lamp(daysAgo, hour))),
      2,
      1,
    );
    expect(ofThings(watched([meter("lamp", "charger", evening)], { isSomebodyIn: false }))).toEqual([]);
  });

  it("is not over while a thermostat rests, and is once it is off for good", () => {
    const rests: Draws = (daysAgo, hour) =>
      daysAgo === 0 && hour >= 8 ? (Math.floor(hour * 6) % 6 < 3 ? 1_200 : 0.3) : heater(daysAgo, hour);
    for (let steps = 0; steps < 12; steps += 1) {
      const now = NOW - steps * STEP_MS;
      const { signals, unjudged } = powerNoticed(watched([meter("heater", "heater", drew(rests, { now }))], {}, now));
      expect([...signals.map(({ key }) => key), ...unjudged]).toContain("thing:fake:home/heater");
    }
    const off: Draws = (daysAgo, hour) => (daysAgo === 0 && hour >= 18 ? 0.3 : on(daysAgo, hour));
    const { signals, unjudged } = powerNoticed(watched([meter("heater", "heater", drew(off))]));
    expect([...signals.map(({ key }) => key), ...unjudged]).not.toContain("thing:fake:home/heater");
  });

  it("is a floor still where one of the seven nights is not known", () => {
    const creeps: Draws = (daysAgo, hour) => about(100, daysAgo, hour) + (daysAgo < 8 ? 45 : 0);
    expect(powerNoticed(watched([meter("all", "other", drew(creeps))])).unjudged).not.toContain("floor:");
    const { unjudged } = powerNoticed(watched([meter("all", "other", unheard(drew(creeps), 72, 60))]));
    expect(unjudged).toContain("floor:");
  });

  it("is not two uses in a row at the hours at which it is used", () => {
    const uses: Draws = (daysAgo, hour) => {
      const both = daysAgo === 0;
      const morning = hour >= 9 && hour < 13 && (both || daysAgo % 2 === 0);
      return morning || (hour >= 13.5 && hour < 20.5 && (both || daysAgo % 2 === 1)) ? 140 : 3;
    };
    expect(ofThings(watched([meter("desk", "screen", drew(uses))]))).toEqual([]);
  });
});

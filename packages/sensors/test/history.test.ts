import { usedIn, type HomeHistoryStretch, type HomeSensorFact } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createHomeLedger, createHomeRecorder, createQuietHabits, joinedStretches, READING_SILENT_MS } from "../src/index.js";

const START = Date.parse("2026-12-03T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NEW = { longestMs: 0, secondMs: 0, followedMs: 0 };
const OF = { sensor: "s", is: "temperature" } as const;

function home() {
  const clock = { wall: START, mono: 1_000 };
  const both = { monotonicMs: () => clock.mono, wallMs: () => clock.wall };
  const quiet = createQuietHabits();
  const recorder = createHomeRecorder({ ...both, quiet });
  const ledger = createHomeLedger({ ...both, quiet, recorder });
  recorder.follow([{ ...OF, until: 0, habit: NEW }]);
  const says = (value: number, ageMs = 0): void => ledger.heard({ sensor: "s", fact: { is: "temperature", value }, ageMs });
  return {
    clock,
    quiet,
    recorder,
    ledger,
    says,
    pass: (ms: number) => {
      clock.wall += ms;
      clock.mono += ms;
    },
    taken: (last = false) => recorder.take(last)[0]?.stretches ?? [],
  };
}
/** Each stretch as [its minutes after the start, lowest, average, highest, seconds]. */
const shown = (stretches: readonly HomeHistoryStretch[]) =>
  stretches.map(({ at, low, mean, high, covered }) => [(at * 1_000 - START) / MINUTE, low, Math.round(mean), high, covered]);

describe("the home's readings by the ten minutes", () => {
  it("holds a reading until its sensor says another, and weighs it by how long it was so", () => {
    const { says, pass, taken } = home();
    says(20);
    pass(5 * MINUTE);
    says(22);
    pass(20 * MINUTE);
    says(21);
    expect(shown(taken())).toEqual([
      [0, 200, 210, 220, 600],
      [10, 220, 220, 220, 600],
      [20, 210, 220, 220, 300],
    ]);
    expect(taken(), "taken once").toEqual([]);
  });

  it("says what holds now without writing it down, and writes it as the owner stops", () => {
    const { says, pass, taken, recorder } = home();
    says(20);
    pass(15 * MINUTE);
    expect(shown(recorder.open(OF))).toEqual([
      [0, 200, 200, 200, 600],
      [10, 200, 200, 200, 300],
    ]);
    expect(shown(taken())).toEqual([[0, 200, 200, 200, 1]]);
    expect(shown(taken(true))).toEqual([
      [0, 200, 200, 200, 600],
      [10, 200, 200, 200, 300],
    ]);
    pass(READING_SILENT_MS);
    expect(recorder.open(OF), "nor for ever").toEqual([]);
  });

  it("writes nothing of a silence that is longer than the sensor's own", () => {
    const { says, pass, taken } = home();
    says(20);
    pass(READING_SILENT_MS + 1);
    says(21);
    expect(shown(taken()).map(([at]) => at)).toEqual([0, 60]);
  });

  it("knows a sensor that is silent for hours by its habit, and not by its worst day", () => {
    const { says, pass, taken, quiet, ledger } = home();
    for (let word = 0; word < 25; word += 1) {
      says(20);
      pass(2 * HOUR);
    }
    says(20);
    expect(quiet.silentAfterMs("s")).toBeCloseTo(2.2 * HOUR, -2);
    taken();
    pass(2 * HOUR);
    expect(ledger.now("s", "temperature")?.lost).toBe(false);
    says(21);
    expect(taken()).toHaveLength(13);
    // Once is no habit.
    pass(5 * HOUR);
    expect(ledger.now("s", "temperature")?.lost).toBe(true);
    says(20);
    expect(quiet.silentAfterMs("s")).toBeCloseTo(2.2 * HOUR, -2);
    // Its habit is of no use while its home system is away.
    ledger.down(["s"]);
    pass(READING_SILENT_MS - 1);
    expect(ledger.now("s", "temperature")?.lost).toBe(false);
    pass(1);
    expect(ledger.now("s", "temperature")?.lost).toBe(true);
    // A sensor that speaks all the time is given up sooner, and never within half an hour.
    for (let word = 0; word < 60 * 24 * 3; word += 1) {
      quiet.heard("quick", word * MINUTE);
    }
    expect(quiet.silentAfterMs("quick")).toBe(30 * MINUTE);
  });

  it("gives a sensor that says how often it speaks two of those, and one that is away no more than any other", () => {
    const { pass, taken, ledger } = home();
    const says = (value: number): void => ledger.heard({ sensor: "s", fact: { is: "temperature", value }, ageMs: 0, everyMs: HOUR });
    says(20);
    pass(HOUR + MINUTE);
    expect(ledger.now("s", "temperature")?.lost).toBe(false);
    says(21);
    // An hour with no word was no gap.
    expect(taken()).toHaveLength(7);
    pass(2 * HOUR);
    expect(ledger.now("s", "temperature")?.lost).toBe(true);
    says(20);
    ledger.down(["s"]);
    pass(READING_SILENT_MS);
    expect(ledger.now("s", "temperature")?.lost).toBe(true);
    // Twice a day is as often as it says, and longer than any habit.
    const saysTwiceADay = (): void => ledger.heard({ sensor: "s", fact: { is: "temperature", value: 22 }, ageMs: 0, everyMs: 12 * HOUR });
    saysTwiceADay();
    taken();
    pass(12 * HOUR);
    expect(ledger.now("s", "temperature")?.lost).toBe(false);
    saysTwiceADay();
    expect(taken().length).toBeGreaterThanOrEqual(72);
    // It says no more how often.
    ledger.heard({ sensor: "s", fact: { is: "temperature", value: 22 }, ageMs: 0 });
    pass(READING_SILENT_MS);
    expect(ledger.now("s", "temperature")?.lost).toBe(true);
  });

  it("writes until its home system went away, and from where it is back", () => {
    const { says, pass, taken, ledger } = home();
    says(20);
    pass(10 * MINUTE);
    ledger.down(["s"]);
    pass(20 * MINUTE);
    says(21);
    pass(10 * MINUTE);
    says(21);
    expect(shown(taken())).toEqual([
      [0, 200, 200, 200, 600],
      [30, 210, 210, 210, 600],
      [40, 210, 210, 210, 1],
    ]);
    // A connection that is lost for a moment loses nothing.
    ledger.down(["s"]);
    pass(MINUTE);
    says(21);
    expect(shown(taken())).toEqual([[40, 210, 210, 210, 60]]);
  });

  it("writes nothing of what this computer slept through", () => {
    const { says, pass, taken, clock } = home();
    says(20);
    pass(2 * MINUTE);
    clock.wall += 25 * MINUTE;
    says(21);
    pass(MINUTE);
    says(21);
    expect(shown(taken())).toEqual([
      [0, 200, 200, 200, 1],
      [20, 210, 210, 210, 60],
    ]);
  });

  it("goes on after the clock was set back, and after one that was ahead", () => {
    const { says, pass, taken, clock, recorder } = home();
    clock.wall += 24 * HOUR;
    says(20);
    pass(10 * MINUTE);
    says(20);
    clock.wall = START;
    says(21);
    pass(10 * MINUTE);
    says(21);
    expect(shown(taken()).filter(([at]) => (at ?? 0) < 60)).toEqual([
      [0, 210, 210, 210, 600],
      [10, 210, 210, 210, 1],
    ]);
    recorder.follow([]);
    recorder.follow([{ ...OF, until: START / 1_000 + 86_400 * 365, habit: NEW }]);
    pass(MINUTE);
    says(22);
    pass(MINUTE);
    says(22);
    expect(shown(taken())).toEqual([[10, 220, 220, 220, 60]]);
  });

  it("takes up again where it was left, once for each second", () => {
    const { says, pass, taken, recorder, ledger } = home();
    pass(10 * MINUTE);
    recorder.follow([]);
    recorder.follow([{ ...OF, until: START / 1_000 + 300, habit: NEW }]);
    // Its home system says that it has been so since before.
    says(20, 9 * MINUTE);
    says(20);
    expect(shown(taken()).at(0)).toEqual([0, 200, 200, 200, 300]);
    // An older word does not come after a later one.
    says(30, 5 * MINUTE);
    pass(MINUTE);
    says(20);
    expect(shown(taken())).toEqual([[10, 200, 200, 200, 60]]);
    // A state that nobody says the age of is no reading of now, but what was before it is over.
    ledger.heard({ sensor: "s", fact: { is: "temperature", value: 25 } satisfies HomeSensorFact });
    expect(taken()).toEqual([]);
    pass(MINUTE);
    says(21);
    expect(shown(taken())).toEqual([[10, 210, 210, 210, 1]]);
  });

  it("writes on through a connection that was lost for a moment, though its sensor says nothing for a while", () => {
    for (const lose of ["down", "silent"] as const) {
      const { says, pass, taken, ledger } = home();
      says(20);
      pass(5 * MINUTE);
      ledger[lose](["s"]);
      pass(5_000);
      // Its home system says again what it had, and how long ago that was; or only that its sensor is there.
      if (lose === "down") says(20, 5 * MINUTE + 5_000);
      else ledger.back(["s"]);
      pass(40 * MINUTE);
      says(21);
      expect(shown(taken()).map(([at, , , , covered]) => [at, covered])).toEqual([
        [0, 600],
        [10, 600],
        [20, 600],
        [30, 600],
        [40, 305],
      ]);
    }
  });

  it("goes on after a longer one once it is said again how it is, and leaves the gap", () => {
    const { says, pass, taken, ledger } = home();
    const lost = (): void => {
      says(20);
      pass(5 * MINUTE);
      ledger.down(["s"]);
      pass(20 * MINUTE);
    };
    lost();
    says(20, 25 * MINUTE);
    pass(25 * MINUTE);
    says(21);
    expect(shown(taken()).map(([at, , , , covered]) => [at, covered])).toEqual([
      [0, 300],
      [20, 300],
      [30, 600],
      [40, 600],
      [50, 1],
    ]);
    // The same with nobody saying since when: it is so again; and where it is another, not what it was.
    for (const [value, minutes] of [
      [20, 10],
      [23, 0],
    ] as const) {
      const held = home();
      held.says(20);
      held.ledger.down(["s"]);
      held.pass(20 * MINUTE);
      held.ledger.heard({ sensor: "s", fact: { is: "temperature", value } });
      held.pass(10 * MINUTE);
      held.says(25);
      expect(shown(held.taken()).filter(([at]) => at === 20)).toEqual(minutes === 0 ? [] : [[20, 200, 200, 200, 600]]);
    }
  });

  it("writes nothing of a sleep that both clocks count", () => {
    const { says, pass, taken, recorder } = home();
    recorder.tick();
    says(20);
    pass(MINUTE);
    recorder.tick();
    pass(45 * MINUTE);
    says(20);
    pass(MINUTE);
    says(20);
    expect(shown(taken())).toEqual([
      [0, 200, 200, 200, 60],
      [40, 200, 200, 200, 60],
    ]);
  });

  it("does not take an old value up again after a gap because its sensor said something else", () => {
    const { ledger, recorder, pass } = home();
    const HUMID = { sensor: "s", is: "humidity" } as const;
    recorder.follow([
      { ...OF, until: START / 1_000, habit: NEW },
      { ...HUMID, until: START / 1_000, habit: NEW },
    ]);
    ledger.heard({ sensor: "s", fact: { is: "humidity", value: 45 }, ageMs: 0 });
    pass(5 * HOUR);
    ledger.heard({ sensor: "s", fact: { is: "temperature", value: 20 }, ageMs: 0 });
    pass(1_000);
    ledger.heard({ sensor: "s", fact: { is: "humidity", value: 80 }, ageMs: 0 });
    pass(MINUTE);
    const humid = recorder.take(true).find(({ is }) => is === "humidity");
    expect(shown(humid?.stretches ?? [])).toEqual([
      [0, 450, 450, 450, 1],
      [300, 800, 800, 800, 60],
    ]);
  });

  it("writes nothing of the time before it was asked for", () => {
    const { says, taken, pass } = home();
    says(20, 50 * MINUTE);
    pass(MINUTE);
    says(21);
    expect(shown(taken())).toEqual([[0, 200, 200, 210, 60]]);
  });

  it("joins two parts of one ten minutes", () => {
    const one: HomeHistoryStretch = { at: 0, low: 200, mean: 200, high: 210, covered: 100 };
    const other: HomeHistoryStretch = { at: 0, low: 190, mean: 230, high: 240, covered: 200 };
    const next: HomeHistoryStretch = { ...other, at: 600 };
    expect(joinedStretches([one, next], [other])).toEqual([{ at: 0, low: 190, mean: 220, high: 240, covered: 300 }, next]);
  });
});

describe("what a meter counts", () => {
  const METER = { sensor: "plug/2", is: "energy" } as const;
  const counter = (known: { until?: number; counter?: number } = {}) => {
    const clock = { wall: START, mono: 1_000 };
    const recorder = createHomeRecorder({ monotonicMs: () => clock.mono, wallMs: () => clock.wall, quiet: createQuietHabits() });
    recorder.follow([{ ...METER, until: 0, habit: NEW, ...known }]);
    return {
      recorder,
      counts: (value: number, minutes: number): void => {
        clock.wall = START + minutes * MINUTE;
        clock.mono = 1_000 + minutes * MINUTE;
        recorder.counted(METER.sensor, value, clock.wall);
      },
      /** The watt-hours of each ten minutes. */
      used: () =>
        Object.fromEntries(
          (recorder.take()[0]?.stretches ?? []).map((one) => [(one.at * 1_000 - START) / MINUTE, Math.round(usedIn(one)) / 1_000]),
        ),
    };
  };

  it("is written as what was used, over the time in which it was", () => {
    const { counts, used } = counter();
    counts(1_500_000, 0);
    // It says so only every quarter of an hour.
    counts(1_530_000, 15);
    expect(used()).toEqual({ 0: 20, 10: 10 });
    counts(1_534_000, 20);
    expect(used()).toEqual({ 10: 4 });
  });

  it("goes on from what it said before the owner stopped, and what was used meanwhile is not lost", () => {
    const { counts, used, recorder } = counter({ until: START / 1_000 - 3_600, counter: 1_000_000 });
    counts(1_120_000, 60);
    expect(Object.values(used()).reduce((sum, one) => sum + one, 0)).toBeCloseTo(120, 0);
    counts(1_130_000, 65);
    expect(recorder.take()).toMatchObject([{ ...METER, counter: 1_130_000, until: START / 1_000 + 65 * 60 }]);
  });

  it("begins again from nothing without a figure under nothing, and is not fooled by its rounding", () => {
    const { counts, used } = counter();
    counts(5_000_000, 0);
    counts(2_000, 10);
    expect(used()).toEqual({ 0: 2 });
    // A little back is only its rounding: what it goes on by is counted from where it was.
    counts(1_990, 15);
    counts(2_010, 20);
    expect(used()).toEqual({ 10: 0.01 });
  });

  it("is spread over a sleep of this computer, however soon after it the counter is read", () => {
    const WATTS = { sensor: METER.sensor, is: "power" } as const;
    const SLEPT = 8 * 60;
    for (const [ticksMs, readsMs] of [
      [undefined, 0],
      [undefined, 1],
      [0, 20_000],
    ] as const) {
      const clock = { wall: START, mono: 1_000 };
      const recorder = createHomeRecorder({ monotonicMs: () => clock.mono, wallMs: () => clock.wall, quiet: createQuietHabits() });
      recorder.follow([WATTS, METER].map((of) => ({ ...of, until: 0, habit: NEW })));
      const passes = (ms: number): void => {
        clock.wall += ms;
        clock.mono += ms;
      };
      const looks = (counter: number): void => {
        recorder.heard(METER.sensor, { is: "power", value: 60_000 }, { at: clock.wall, ms: clock.mono });
        recorder.counted(METER.sensor, counter, clock.wall);
      };
      recorder.tick();
      looks(1_000_000);
      passes(SLEPT * MINUTE);
      if (ticksMs !== undefined) recorder.tick();
      recorder.heard(METER.sensor, { is: "power", value: 60_000 }, { at: clock.wall, ms: clock.mono });
      passes(readsMs);
      recorder.counted(METER.sensor, 1_480_000, clock.wall);
      const all = recorder.take().find(({ is }) => is === "energy")?.stretches ?? [];
      expect(all.length).toBeGreaterThanOrEqual(SLEPT / 10);
      expect(all.reduce((sum, one) => sum + usedIn(one), 0)).toBeCloseTo(480_000, -3);
      expect(usedIn(all[0] ?? { mean: 0, covered: 0 })).toBeCloseTo(10_000, -2);
    }
  });

  it("goes on from one that it had saved before, and leaves what nobody knows to the watts", () => {
    const { counts, used } = counter();
    counts(500_000_000, 0);
    // Back from a power cut with what it was the day before.
    counts(498_000_000, 1);
    counts(498_050_000, 11);
    expect(Object.values(used()).reduce((sum, one) => sum + one, 0)).toBeCloseTo(50, 0);
    counts(80_000_000, 12);
    counts(230_000_000, 13);
    expect(used()).toEqual({});
  });

  it("takes a jump that no home can draw for another counter", () => {
    const { counts, used } = counter();
    counts(1_000, 0);
    counts(900_000_000_000, 10);
    expect(used()).toEqual({});
    counts(900_000_010_000, 20);
    expect(used()).toEqual({ 10: 10 });
  });

  it("knows that nothing was used once it has stood still for a while", () => {
    const { counts, used, recorder } = counter();
    for (let minutes = 0; minutes <= 59; minutes += 1) counts(1_000, minutes);
    expect(recorder.open(METER)).toEqual([]);
    counts(1_000, 60);
    expect(used()).toEqual({ 0: 0, 10: 0, 20: 0, 30: 0, 40: 0, 50: 0 });
  });
});

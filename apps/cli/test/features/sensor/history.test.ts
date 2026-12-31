import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  HOME_HISTORY_HOUR_S,
  HOME_HISTORY_STEP_S,
  instantForLocalTime,
  type HomeHistoryStretch,
  type HomeReadingKind,
  type HomePlaces,
  NO_HOME,
  readingsKept,
  withPlaces,
} from "@tavi/contracts";
import { DatabaseClient } from "@tavi/runtime";
import { createSensorHub, joinedStretches, type SensorHub } from "@tavi/sensors";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { createHomeHistory, type HomeHistory } from "../../../src/features/sensor/history.js";

const directories = temporaryDirectories();
const stores: DatabaseClient[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  directories.cleanup();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ZONE = "Europe/Sofia";

const QUICK = "ha:sensor.quick";
const STEADY = "ha:sensor.steady";
const DYING = "ha:sensor.dying";
const HOME: HomePlaces = {
  rooms: [
    { id: "r1", name: "Kitchen" },
    { id: "r2", name: "Bedroom" },
    { id: "r3", name: "Hall" },
  ],
  sensors: [
    { sensor: QUICK, is: "temperature", room: "Kitchen" },
    { sensor: STEADY, is: "temperature", room: "Bedroom" },
    { sensor: DYING, is: "humidity", room: "Hall" },
    { sensor: "ha:binary_sensor.front", is: "door", name: "Front door" },
  ],
  history: { kinds: ["temperature", "humidity"], keep: "year" },
};

/** An owner's life, with both of its clocks in hand. */
async function owner(databasePath: string) {
  const store = await DatabaseClient.open({ databasePath, artifactsDirectory: `${databasePath}-artifacts` });
  stores.push(store);
  const repositories = store.asPort().repositories;
  const clock = { wall: 0, mono: 0 };
  let hub: SensorHub | undefined;
  let history: HomeHistory | undefined;
  const timers = new Map<object, () => void>();
  const warned: string[] = [];
  return {
    clock,
    repositories,
    warned,
    get hub(): SensorHub {
      if (hub === undefined) throw new Error("not started");
      return hub;
    },
    get history(): HomeHistory {
      if (history === undefined) throw new Error("not started");
      return history;
    },
    tick: () => timers.forEach((run) => run()),
    /** The home as a person has it now: saved, and the owner told. */
    async wants(home: HomePlaces | undefined): Promise<void> {
      const { revision } = await repositories.workspaceSettings.get("default");
      await repositories.workspaceSettings.set({
        workspaceId: "default",
        settings: home === undefined ? {} : { home: withPlaces(NO_HOME, home) },
        expectedRevision: revision,
        actor: "operator",
        now: new Date(clock.wall).toISOString(),
      });
      await history?.named("default", readingsKept(home), true);
    },
    async start(home: HomePlaces | undefined = HOME) {
      // Another process: its monotonic clock begins again.
      clock.mono = 5_000;
      const made = createSensorHub({ monotonicMs: () => clock.mono, wallMs: () => clock.wall });
      hub = made;
      history = createHomeHistory({
        store: repositories.homeHistory,
        recorder: async () => ({ recorder: made.recorder, joinedStretches }),
        warn: (message) => void warned.push(message),
        time: {
          now: () => clock.wall,
          setInterval: (run) => {
            const timer = {};
            timers.set(timer, run);
            return timer;
          },
          clearInterval: (timer) => void timers.delete(timer as object),
        },
      });
      await history.named("default", readingsKept(home), true);
    },
    of: (sensor: string, is: HomeReadingKind, step: 600 | 3_600 = HOME_HISTORY_STEP_S, from = 0, until = 5e9) =>
      repositories.homeHistory.stretches("default", { sensor, is }, step, from, until),
  };
}

/** From when until when a sensor said one value, as whoever holds the script knows it. */
interface Span {
  readonly from: number;
  readonly until: number;
  readonly value: number;
}

/** The ten minutes of `spans`, second by second: slow, and with nothing of the recorder in it. */
function counted(spans: readonly Span[]): Map<number, { low: number; high: number; mean: number; covered: number }> {
  const seen = new Map<number, number[]>();
  for (const { from, until, value } of spans)
    for (let at = from; at < until; at += 1_000) {
      const step = Math.floor(at / 600_000) * 600;
      const there = seen.get(step);
      if (there === undefined) seen.set(step, [value]);
      else there.push(value);
    }
  return new Map(
    [...seen].map(([at, values]) => [
      at,
      {
        low: Math.min(...values),
        high: Math.max(...values),
        mean: values.reduce((sum, value) => sum + value, 0) / values.length,
        covered: values.length,
      },
    ]),
  );
}

describe("a week of a home, written down", () => {
  for (const [change, first, hours] of [
    ["the clock goes back", { year: 2026, month: 10, day: 20 }, 25],
    ["the clock goes forward", { year: 2026, month: 3, day: 24 }, 23],
  ] as const)
    it(`has the right ten minutes as ${change}, with a restart, a silent sensor and a night without power`, async () => {
      const path = join(directories.create("tavi-home-week-"), "tavi.sqlite");
      const home = await owner(path);
      const midnight = (day: number): number => instantForLocalTime({ ...first, day: first.day + day, hour: 0, minute: 0 }, ZONE).getTime();
      const start = midnight(0);
      home.clock.wall = start;
      await home.start();

      // What each is known to have said, from one word to the next.
      const known: Record<string, Span[]> = { [QUICK]: [], [STEADY]: [], [DYING]: [] };
      const last: Record<string, { at: number; value: number } | undefined> = {};
      /** `sensor` speaks now; `gap`: what it said before did not hold until now, as far as anybody knows. */
      const says = (sensor: string, value: number, gap = false): void => {
        const at = home.clock.wall;
        const before = last[sensor];
        // Its last word before a silence was so as it was heard, and of the time after it nobody knows.
        if (before !== undefined) known[sensor]?.push({ from: before.at, until: gap ? before.at + 1_000 : at, value: before.value });
        last[sensor] = { at, value };
        const fact =
          sensor === DYING ? ({ is: "humidity", value: value / 10 } as const) : ({ is: "temperature", value: value / 10 } as const);
        home.hub.home.heard({ sensor, fact, ageMs: 0 });
      };
      const pass = async (ms: number): Promise<void> => {
        const before = Math.floor(home.clock.wall / 600_000);
        home.clock.wall += ms;
        home.clock.mono += ms;
        home.hub.recorder.tick();
        if (Math.floor(home.clock.wall / 600_000) !== before) await home.history.save();
      };

      const restart = start + 1 * DAY + 13 * HOUR + 24 * MINUTE;
      const dark = [midnight(3) - 1 * HOUR, midnight(3) + 7 * HOUR] as const;
      const dead = [midnight(4) + 9 * HOUR, midnight(5) + 12 * HOUR] as const;
      const end = midnight(7);
      let seed = 7;
      const random = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
      let next = { quick: start, steady: start, dying: start };
      /** After a night with no power nothing of the time before holds any more. */
      const fresh = new Set<string>();
      let restarted = false;
      let wasDark = false;
      while (home.clock.wall < end) {
        const at = home.clock.wall;
        if (!restarted && at >= restart) {
          restarted = true;
          await home.history.stop();
          // What holds as the owner stops is written until then, and is not known again until a sensor speaks.
          for (const sensor of [QUICK, STEADY, DYING]) {
            const before = last[sensor];
            if (before !== undefined) known[sensor]?.push({ from: before.at, until: at, value: before.value });
            fresh.add(sensor);
          }
          home.clock.wall += 90_000;
          await home.start();
          continue;
        }
        if (!wasDark && at >= dark[0]) {
          wasDark = true;
          // The power goes: nothing is said to anybody, and what was not taken to the store yet is gone with it.
          home.clock.wall = dark[1];
          await home.start();
          for (const sensor of [QUICK, STEADY, DYING]) fresh.add(sensor);
          next = { quick: dark[1], steady: dark[1], dying: dark[1] };
          continue;
        }
        const speaks = (sensor: string, value: number, gap = false): void => says(sensor, value, fresh.delete(sensor) || gap);
        if (at >= next.quick) {
          speaks(QUICK, Math.round(200 + 30 * Math.sin((at - start) / (4 * HOUR)) + 5 * random()));
          next.quick = at + Math.round(60 + 400 * random()) * 1_000;
        }
        if (at >= next.steady) {
          // Every fifty minutes: a steady room, and no gap.
          speaks(STEADY, 180 + Math.round(8 * random()));
          next.steady = at + 50 * MINUTE;
        }
        if (at >= next.dying && !(at >= dead[0] && at < dead[1])) {
          speaks(DYING, 450 + Math.round(60 * random()), at - (last[DYING]?.at ?? at) > 2 * HOUR);
          next.dying = at + 10 * MINUTE;
        }
        await pass(1_000 * Math.max(1, Math.min(30, Math.round((Math.min(next.quick, next.steady) - at) / 1_000))));
      }
      await home.history.save();
      expect(home.warned).toEqual([]);
      for (const [sensor, word] of Object.entries(last))
        if (word !== undefined) known[sensor]?.push({ from: word.at, until: word.at + 1_000, value: word.value });

      const lostAt = Math.floor(dark[0] / 600_000) * 600;
      for (const [sensor, is] of [
        [QUICK, "temperature"],
        [STEADY, "temperature"],
        [DYING, "humidity"],
      ] as const) {
        const right = counted(known[sensor] ?? []);
        const written = new Map((await home.of(sensor, is)).map((stretch) => [stretch.at, stretch]));
        for (const [at, truth] of right) {
          // The power took what was only in memory: at most the ten minutes it went in, and those a steady sensor was silent for.
          if (at > lostAt - 3_600 && at <= lostAt) continue;
          const stretch = written.get(at);
          expect(stretch, `${sensor} at ${new Date(at * 1_000).toISOString()}`).toBeDefined();
          expect(stretch).toMatchObject({ low: truth.low, high: truth.high });
          expect(stretch?.mean).toBeCloseTo(truth.mean, 0);
          expect(Math.abs((stretch?.covered ?? 0) - truth.covered)).toBeLessThanOrEqual(2);
        }
        for (const at of written.keys())
          expect(right.has(at), `${sensor} at ${new Date(at * 1_000).toISOString()}: nobody knows`).toBe(true);
      }
      // The night without power, and the day of the empty battery, are nothing.
      expect(await home.of(QUICK, "temperature", 600, dark[0] / 1_000 + 600, dark[1] / 1_000)).toEqual([]);
      expect(await home.of(DYING, "humidity", 600, dead[0] / 1_000 + 600, dead[1] / 1_000)).toEqual([]);
      expect(await home.of(QUICK, "temperature", 600, dead[0] / 1_000 + 600, dead[1] / 1_000)).toHaveLength((27 * 60) / 10 - 1);

      // The day the clock is changed on is as long as it was.
      const changed = await home.of(QUICK, "temperature", 600, midnight(5) / 1_000, midnight(6) / 1_000);
      expect(changed).toHaveLength(hours * 6);
      expect(new Set(changed.map(({ covered }) => covered))).toEqual(new Set([600]));

      // An hour is what its ten minutes were.
      const at = midnight(6) / 1_000 + 7 * 3_600;
      const [hour] = await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S, at, at + 3_600);
      const tens = await home.of(QUICK, "temperature", 600, at, at + 3_600);
      expect(tens).toHaveLength(6);
      expect(hour).toMatchObject({
        at,
        low: Math.min(...tens.map(({ low }) => low)),
        high: Math.max(...tens.map(({ high }) => high)),
        covered: 3_600,
      });
      expect(hour?.mean).toBeCloseTo(tens.reduce((sum, { mean }) => sum + mean, 0) / 6, 6);

      // Deleted is all of it, from the file as well.
      expect(readFileSync(path).includes(Buffer.from(QUICK))).toBe(true);
      await home.wants({ ...HOME, sensors: [], history: undefined });
      expect(await home.of(QUICK, "temperature")).toEqual([]);
      expect(await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S)).toEqual([]);
      await waitFor(() => !readFileSync(path).includes(Buffer.from(QUICK)) && logOf(path) === 0);
      // And nothing comes back to a series that is gone.
      says(QUICK, 200, true);
      await home.history.save();
      expect(await home.of(QUICK, "temperature")).toEqual([]);
    });

  const logOf = (path: string): number => (existsSync(`${path}-wal`) ? readFileSync(`${path}-wal`).length : 0);
});

describe("what an owner remembers of a home's readings", () => {
  const AT = Date.parse("2026-12-03T12:00:00.000Z");
  const opened = async (home?: HomePlaces) => {
    const made = await owner(join(directories.create("tavi-home-history-"), "tavi.sqlite"));
    made.clock.wall = AT;
    await made.start(home);
    const pass = (ms: number): void => {
      // Awake all the time.
      for (let left = ms; left > 0; left -= MINUTE) {
        made.clock.wall += Math.min(MINUTE, left);
        made.clock.mono += Math.min(MINUTE, left);
        made.hub.recorder.tick();
      }
    };
    const hear = (sensor: string, value: number, is: "temperature" | "humidity" = "temperature"): void =>
      made.hub.home.heard({ sensor, fact: { is, value }, ageMs: 0 });
    return Object.assign(made, { pass, hear });
  };
  const ats = (stretches: readonly HomeHistoryStretch[]): readonly number[] => stretches.map(({ at }) => at - AT / 1_000);

  it("writes nothing of a home until a person says so, and never a door", async () => {
    const quiet = await opened({ ...HOME, history: undefined });
    quiet.hear(QUICK, 21);
    quiet.pass(10 * MINUTE);
    await quiet.history.stop();
    expect(await quiet.of(QUICK, "temperature")).toEqual([]);

    const home = await opened({ ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    home.hear(DYING, 45, "humidity");
    home.hub.home.heard({ sensor: "ha:binary_sensor.front", fact: { is: "contact", open: true }, ageMs: 0 });
    home.hear(QUICK, 21);
    home.pass(10 * MINUTE);
    await home.history.stop();
    expect(ats(await home.of(QUICK, "temperature"))).toEqual([0]);
    expect(await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S), "by the hour only for whoever keeps a year").toEqual([]);
    expect(await home.repositories.homeHistory.keep("default", [])).toHaveLength(0);
  });

  it("forgets a sensor that is unplaced, and keeps the others", async () => {
    const home = await opened();
    home.hear(QUICK, 21);
    home.hear(STEADY, 18);
    home.pass(10 * MINUTE);
    home.hear(QUICK, 21);
    home.hear(STEADY, 18);
    await home.wants({ ...HOME, sensors: HOME.sensors.filter(({ sensor }) => sensor !== QUICK) });
    expect(await home.of(QUICK, "temperature")).toEqual([]);
    expect(ats(await home.of(STEADY, "temperature"))).toEqual([0, 600]);
  });

  it("keeps what it had while the home's sensors are not read", async () => {
    const home = await opened();
    home.hear(QUICK, 21);
    home.pass(10 * MINUTE);
    home.hear(QUICK, 22);
    await home.history.named("default", readingsKept(HOME), false);
    home.pass(10 * MINUTE);
    home.hear(QUICK, 23);
    await home.history.save();
    expect(ats(await home.of(QUICK, "temperature"))).toEqual([0, 600]);
    expect((await home.of(QUICK, "temperature")).at(-1)).toMatchObject({ high: 220 });
  });

  it("makes the hours of what is there once a year is kept, and drops them after", async () => {
    const home = await opened({ ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    for (let minutes = 0; minutes <= 120; minutes += 10) {
      home.hear(QUICK, 20 + minutes / 60);
      home.pass(10 * MINUTE);
    }
    await home.wants(HOME);
    expect(ats(await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S))).toEqual([0, 3_600, 7_200]);
    // Read as whoever answers a question reads them.
    const hours = await home.history.stretches("default", { sensor: QUICK, is: "temperature" }, AT + HOUR, HOME_HISTORY_HOUR_S);
    expect(ats(hours ?? [])).toEqual([3_600, 7_200]);
    await home.wants({ ...HOME, history: { kinds: ["temperature"], keep: "month" } });
    expect(await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S)).toEqual([]);
    expect(await home.of(QUICK, "temperature")).toHaveLength(13);
  });

  it("deletes ten minutes after thirty days and hours after a year, by a clock that has held for a day", async () => {
    const home = await opened();
    const says = async (after: number, value: number): Promise<void> => {
      home.pass(after);
      home.hear(QUICK, value);
      await home.history.save();
    };
    await says(0, 21);
    await says(31 * DAY, 22);
    expect(ats(await home.of(QUICK, "temperature")), "it may be another clock").toEqual([0, 31 * 86_400]);
    await says(DAY, 22);
    expect(ats(await home.of(QUICK, "temperature"))).toEqual([31 * 86_400, 32 * 86_400]);
    expect(ats(await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S))).toEqual([0, 31 * 86_400, 32 * 86_400]);
    await says(340 * DAY, 23);
    await says(DAY, 23);
    expect(ats(await home.of(QUICK, "temperature", HOME_HISTORY_HOUR_S))).toEqual([31, 32, 372, 373].map((day) => day * 86_400));
  });

  it("tries again what the store did not take", async () => {
    const home = await opened();
    const { homeHistory } = home.repositories;
    let refuses = true;
    let unread = false;
    const history = createHomeHistory({
      store: {
        keep: async (...said) => await homeHistory.keep(...said),
        stretches: async (...said) => {
          if (unread) throw new Error("the database is locked");
          return await homeHistory.stretches(...said);
        },
        add: async (...said) => {
          if (refuses) throw new Error("the database is locked");
          await homeHistory.add(...said);
        },
      },
      recorder: async () => ({ recorder: home.hub.recorder, joinedStretches }),
      warn: (message) => void home.warned.push(message),
      time: { now: () => home.clock.wall, setInterval: () => ({}), clearInterval: () => {} },
    });
    await history.named("default", readingsKept(HOME), true);
    home.hear(QUICK, 21);
    home.pass(10 * MINUTE);
    home.hear(QUICK, 21);
    await history.save();
    expect(home.warned).toHaveLength(1);
    expect(await home.of(QUICK, "temperature")).toEqual([]);
    // What waits is read all the same; and where the store cannot be read at all, that is not the same as nothing.
    const read = async () => await history.stretches("default", { sensor: QUICK, is: "temperature" }, 0);
    expect(ats((await read()) ?? [])).toEqual([0, 600]);
    unread = true;
    expect(await read()).toBeUndefined();
    unread = false;
    refuses = false;
    await history.save();
    expect(ats(await home.of(QUICK, "temperature"))).toEqual([0, 600]);
  });

  it("is read with what was not saved yet, and of its own workspace alone", async () => {
    const home = await opened();
    await home.start();
    const read = async (from = 0, workspaceId = "default") =>
      await home.history.stretches(workspaceId, { sensor: QUICK, is: "temperature" }, from);
    home.hear(QUICK, 21);
    home.pass(10 * MINUTE);
    home.hear(QUICK, 23);
    await home.history.save();
    home.pass(5 * MINUTE);
    home.hear(QUICK, 25);
    home.pass(MINUTE);
    const now = await read();
    expect(now?.map(({ at, mean }) => [at - AT / 1_000, Math.round(mean)])).toEqual([
      [0, 210],
      [600, Math.round((230 * 5 + 250) / 6)],
    ]);
    // Reading it writes nothing: what the store has, once it is saved, is the same.
    expect(ats((await read()) ?? [])).toEqual([0, 600]);
    await home.history.save();
    expect(await read()).toEqual(now);
    expect(ats((await read(AT + 600_000)) ?? [])).toEqual([600]);
    expect(await read(0, "another")).toEqual([]);
  });

  it("begins to remember once it can, where the store did not answer as it started", async () => {
    const home = await opened();
    const { homeHistory } = home.repositories;
    let refuses = true;
    const timers: (() => void)[] = [];
    const history = createHomeHistory({
      store: {
        keep: async (...said) => {
          if (refuses) throw new Error("the database is locked");
          return await homeHistory.keep(...said);
        },
        stretches: async (...said) => await homeHistory.stretches(...said),
        add: async (...said) => await homeHistory.add(...said),
      },
      recorder: async () => ({ recorder: home.hub.recorder, joinedStretches }),
      warn: (message) => void home.warned.push(message),
      time: { now: () => home.clock.wall, setInterval: (run) => (timers.push(run), {}), clearInterval: () => {} },
    });
    await history.named("default", readingsKept(HOME), true);
    expect(home.warned).toHaveLength(1);
    refuses = false;
    timers.forEach((run) => run());
    await history.save();
    home.hear(QUICK, 21);
    home.pass(10 * MINUTE);
    home.hear(QUICK, 21);
    await history.stop();
    expect(ats(await home.of(QUICK, "temperature"))).toEqual([0, 600]);
    expect(home.warned).toHaveLength(1);
  });
});

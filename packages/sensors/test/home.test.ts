import {
  DeviceHomeSchema,
  HOME_ALARMS_MAX,
  HOME_ROOMS_SHOWN,
  HOME_SHOWS,
  homeSensorsOf,
  type HomeSensors,
  type HomeShow,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  ALL_OF_HOME,
  createHomeLedger,
  homeOf,
  homeRememberedOf,
  READING_SILENT_MS,
  SOURCE_DOWN_MS,
  STATE_SILENT_MS,
} from "../src/index.js";

const START = Date.parse("2026-12-03T12:00:00.000Z");
const HOUR = 3_600_000;

function ledger() {
  let ms = 0;
  let wall = START;
  const home = createHomeLedger({ monotonicMs: () => ms, wallMs: () => wall });
  return {
    home,
    pass: (by: number) => {
      ms += by;
      wall += by;
    },
    /** The computer slept: the monotonic clock stood still. */
    sleep: (by: number) => {
      wall += by;
    },
    /** The clock was set. */
    set: (by: number) => {
      wall += by;
    },
  };
}

const HOME: HomeSensors = {
  rooms: [{ name: "Kitchen", picture: "pot" }, { name: "Bedroom" }, { name: "Hall" }],
  sensors: [
    { sensor: "ha:sensor.kitchen", is: "temperature", room: "Kitchen" },
    { sensor: "ha:sensor.kitchen_air", is: "co2", room: "Kitchen" },
    { sensor: "ha:binary_sensor.bedroom", is: "presence", room: "Bedroom" },
    { sensor: "ha:binary_sensor.front", is: "door", name: "Front door" },
    { sensor: "ha:binary_sensor.kitchen", is: "window", room: "Kitchen" },
    { sensor: "ha:binary_sensor.sink", is: "water", room: "Kitchen", name: "Sink", battery: "ha:sensor.sink_battery" },
  ],
};
const at = (ms: number): number => Math.floor(ms / 1_000);

describe("the sensors of a home as they are now", () => {
  it("says a sensor is lost once nothing was heard of it for too long, on either clock", () => {
    const { home, pass, sleep } = ledger();
    home.heard({ sensor: "s", fact: { is: "temperature", value: 21 }, ageMs: 0 });
    pass(READING_SILENT_MS - 1);
    expect(home.now("s", "temperature")).toMatchObject({ lost: false, heardAt: START });
    pass(1);
    expect(home.now("s", "temperature")).toMatchObject({ lost: true, heardAt: START });
    // A sign of life with nothing new in it.
    home.heard({ sensor: "s", ageMs: 0 });
    expect(home.now("s", "temperature")).toMatchObject({ fact: { value: 21 }, lost: false });
    sleep(READING_SILENT_MS);
    expect(home.now("s", "temperature")?.lost).toBe(true);
    home.heard({ sensor: "leak", fact: { is: "water", on: false }, ageMs: 0 });
    pass(STATE_SILENT_MS - 1);
    expect(home.now("leak", "water")?.lost).toBe(false);
    pass(1);
    expect(home.now("leak", "water")?.lost).toBe(true);
    expect(home.now("nobody", "water")).toBeUndefined();
  });

  it("keeps a state that somebody else held as lost until the sensor itself is heard", () => {
    const { home } = ledger();
    home.heard({ sensor: "leak", fact: { is: "water", on: false } });
    expect(home.now("leak", "water")).toMatchObject({ lost: true, heardAt: undefined });
    home.heard({ sensor: "leak", ageMs: 1_000 });
    expect(home.now("leak", "water")).toMatchObject({ lost: false, heardAt: START - 1_000 });
    // An older sign never takes the place of a later one, and one with no time takes nothing away.
    home.heard({ sensor: "leak", ageMs: 5_000 });
    home.heard({ sensor: "leak", fact: { is: "water", on: false } });
    expect(home.now("leak", "water")).toMatchObject({ lost: false, heardAt: START - 1_000 });
  });

  it("ends an alarm that was heard with nothing but a later word of its sensor", () => {
    const { home, pass } = ledger();
    const wet = { sensor: "leak", fact: { is: "water", on: true } } as const;
    const dry = { sensor: "leak", fact: { is: "water", on: false } } as const;
    home.heard({ ...wet, ageMs: 0 });
    pass(HOUR);
    // What a broker held since last month, with and without a time.
    home.heard({ ...dry, ageMs: 30 * 24 * HOUR });
    home.heard(dry);
    expect(home.now("leak", "water")).toMatchObject({ fact: { on: true }, lost: false, heardAt: START });
    home.heard({ ...dry, ageMs: 1_000 });
    expect(home.now("leak", "water")).toMatchObject({ fact: { on: false }, lost: false });
    // The two times of one moment are read a little apart.
    home.heard({ ...wet, ageMs: 2_000 });
    expect(home.now("leak", "water")?.fact).toEqual({ is: "water", on: true });
    home.heard({ ...dry, ageMs: 3_000 });
    expect(home.now("leak", "water")?.fact).toEqual({ is: "water", on: false });
    // The home system's clock is an hour behind: an alarm is believed all the same.
    home.heard({ ...wet, ageMs: HOUR });
    expect(home.now("leak", "water")?.fact).toEqual({ is: "water", on: true });
    home.heard({ ...dry, ageMs: HOUR - 5_000 });
    expect(home.now("leak", "water")?.fact).toEqual({ is: "water", on: false });
  });

  it("does not say that another state was heard when the one before it was", () => {
    const { home } = ledger();
    home.heard({ sensor: "door", fact: { is: "contact", open: true }, ageMs: 0 });
    home.heard({ sensor: "door", fact: { is: "contact", open: false } });
    expect(home.now("door", "contact")).toMatchObject({ fact: { open: false }, lost: true, heardAt: undefined });
  });

  it("hears a sensor after the clock was set back, and one that spoke as the computer slept", () => {
    const { home, pass, set, sleep } = ledger();
    home.heard({ sensor: "leak", fact: { is: "water", on: false }, ageMs: 0 });
    set(-24 * HOUR);
    pass(8 * HOUR);
    home.heard({ sensor: "leak", ageMs: 0 });
    expect(home.now("leak", "water")?.lost).toBe(false);
    sleep(8 * HOUR);
    home.heard({ sensor: "leak", fact: { is: "water", on: false }, ageMs: HOUR });
    expect(home.now("leak", "water")?.lost).toBe(false);
  });

  it("says a sensor is lost at once when its home system cannot reach it, and in a while when that cannot be reached", () => {
    const { home, pass } = ledger();
    home.heard({ sensor: "leak", fact: { is: "water", on: false }, ageMs: 0 });
    home.heard({ sensor: "air", fact: { is: "co2", value: 700 }, ageMs: 0 });
    home.silent(["leak"]);
    expect(home.now("leak", "water")?.lost).toBe(true);
    home.heard({ sensor: "leak", fact: { is: "water", on: false } });
    expect(home.now("leak", "water")?.lost).toBe(true);
    home.heard({ sensor: "leak", ageMs: 0 });
    expect(home.now("leak", "water")?.lost).toBe(false);
    // It can be reached again: it is as it was, and no more was heard of it.
    home.silent(["leak"]);
    home.back(["leak"]);
    expect(home.now("leak", "water")).toMatchObject({ lost: false, heardAt: START });
    home.down(["leak", "air"]);
    pass(SOURCE_DOWN_MS / 2);
    // It fails to connect again: it is away since the first time.
    home.down(["leak", "air"]);
    pass(SOURCE_DOWN_MS / 2 - 1);
    expect(home.now("leak", "water")?.lost).toBe(false);
    pass(1);
    expect(home.now("leak", "water")?.lost).toBe(true);
    expect(home.now("air", "co2")?.lost).toBe(false);
    home.heard({ sensor: "leak", fact: { is: "water", on: false }, ageMs: 1_000 });
    expect(home.now("leak", "water")?.lost).toBe(false);
  });

  it("knows since when it is so", () => {
    const { home, pass } = ledger();
    home.heard({ sensor: "door", fact: { is: "contact", open: true }, ageMs: 0 });
    pass(1_000);
    home.heard({ sensor: "door", fact: { is: "contact", open: true }, ageMs: 0 });
    expect(home.now("door", "contact")?.sinceAt).toBe(START);
    // The same moment, read from another clock.
    home.heard({ sensor: "door", fact: { is: "contact", open: true }, ageMs: 0, sinceMs: 1_003 });
    expect(home.now("door", "contact")?.sinceAt).toBe(START);
    home.heard({ sensor: "door", fact: { is: "contact", open: false }, ageMs: 0, sinceMs: 500 });
    expect(home.now("door", "contact")?.sinceAt).toBe(START + 500);
  });

  it("tells whoever listens, until told to stop", () => {
    const { home } = ledger();
    let told = 0;
    const stop = home.onChange(() => void (told += 1));
    home.heard({ sensor: "s", fact: { is: "noise", value: 40 }, ageMs: 0 });
    // Nothing of it is new.
    home.heard({ sensor: "s", fact: { is: "noise", value: 40 }, ageMs: 0 });
    expect(told).toBe(1);
    home.silent(["s"]);
    home.silent(["s"]);
    expect(told).toBe(2);
    home.back(["s"]);
    home.back(["s"]);
    expect(told).toBe(3);
    stop();
    home.silent(["s"]);
    expect(told).toBe(3);
  });
});

describe("what a device is sent of a home", () => {
  const filled = () => {
    const made = ledger();
    const { home } = made;
    home.heard({ sensor: "ha:sensor.kitchen", fact: { is: "temperature", value: 21.4 }, ageMs: 0 });
    home.heard({ sensor: "ha:sensor.kitchen_air", fact: { is: "co2", value: 90_000 }, ageMs: 2 * HOUR });
    home.heard({ sensor: "ha:binary_sensor.bedroom", fact: { is: "presence", there: true }, ageMs: 0 });
    home.heard({ sensor: "ha:binary_sensor.front", fact: { is: "contact", open: false }, ageMs: 0, sinceMs: HOUR });
    home.heard({ sensor: "ha:binary_sensor.kitchen", fact: { is: "contact", open: true }, ageMs: 0, sinceMs: HOUR });
    home.heard({ sensor: "ha:binary_sensor.sink", fact: { is: "water", on: false }, ageMs: 5_000 });
    home.heard({ sensor: "ha:sensor.sink_battery", fact: { is: "battery", pct: 8.4 }, ageMs: 0 });
    return made;
  };

  it("is all of it, where all of it is turned on", () => {
    const shown = homeOf(HOME, filled().home, HOME_SHOWS);
    expect(shown).toEqual({
      rooms: [
        { name: "Kitchen", picture: "pot", temperature: 21.4, co2: 30_000, lost: { co2: at(START - 2 * HOUR) } },
        { name: "Bedroom", picture: "room", who: "somebody" },
      ],
      doors: [
        // Of a closed one, since when would say when somebody came home.
        { name: "Front door", open: false },
        { name: "Kitchen", window: true, open: true, since: at(START - HOUR) },
      ],
      alarms: [{ name: "Sink", is: "water", state: "fine", heard: at(START) - 600, battery: 8 }],
    });
    expect(DeviceHomeSchema.parse(shown)).toEqual(shown);
  });

  it("holds nothing of a kind that is not turned on", () => {
    const { home } = filled();
    expect(homeOf(HOME, home, [])).toEqual({ rooms: [], doors: [], alarms: [] });
    // What is comfortable goes with the reading it is of, and says of no other that there is one.
    const said: HomeSensors = { ...HOME, comfortable: { temperature: [18, 22], humidity: [35, 55] } };
    expect(homeOf(said, home, ["temperature", "doors"]).comfortable).toEqual({ temperature: [18, 22] });
    expect(homeOf(said, home, ["doors"])).not.toHaveProperty("comfortable");
    const words: Record<HomeShow, readonly string[]> = {
      temperature: ["Kitchen", "21.4"],
      humidity: [],
      co2: ["Kitchen", "co2"],
      noise: [],
      doors: ["Front door", "Kitchen", "window"],
      alarms: ["Sink", "water"],
      presence: ["Bedroom", "somebody"],
      // Alone it is of nothing: whoever turns it on turns presence on with it.
      "presence-day": [],
    };
    for (const show of HOME_SHOWS) {
      const text = JSON.stringify(homeOf(HOME, home, [show]));
      for (const word of words[show]) expect(text).toContain(word);
      for (const word of ["Bedroom", "somebody", "Front door", "Sink", "21.4", "co2", "Hall"])
        if (!words[show].includes(word)) expect(text, `${show}: ${word}`).not.toContain(word);
    }
  });

  it("never says that a leak sensor nobody hears is fine, nor that a silent door is closed or somebody is in", () => {
    const { home, pass } = filled();
    home.silent(["ha:binary_sensor.sink", "ha:binary_sensor.kitchen", "ha:binary_sensor.bedroom"]);
    pass(STATE_SILENT_MS);
    const shown = homeOf(HOME, home, HOME_SHOWS);
    expect(shown.alarms).toEqual([{ name: "Sink", is: "water", state: "lost", heard: at(START) - 600, battery: 8 }]);
    expect(shown.doors).toEqual([
      { name: "Front door", open: false, lost: at(START) },
      { name: "Kitchen", window: true, open: false, lost: at(START) },
    ]);
    expect(shown.rooms[1]).toEqual({ name: "Bedroom", picture: "room" });
    // One that nobody ever heard.
    const never = homeOf(HOME, ledger().home, HOME_SHOWS);
    expect(never.alarms).toEqual([{ name: "Sink", is: "water", state: "lost", heard: 0 }]);
    expect(never.doors[0]).toEqual({ name: "Front door", open: false, lost: 0 });
    expect(never.rooms[0]).toEqual({ name: "Kitchen", picture: "pot", temperature: null, co2: null });
    expect(DeviceHomeSchema.safeParse(never).success).toBe(true);
  });

  it("keeps an alarm that fell silent as an alarm", () => {
    const { home } = filled();
    home.heard({ sensor: "ha:binary_sensor.sink", fact: { is: "water", on: true }, ageMs: 0 });
    home.silent(["ha:binary_sensor.sink"]);
    expect(homeOf(HOME, home, ["alarms"]).alarms).toEqual([
      { name: "Sink", is: "water", state: "alarm", heard: at(START), since: at(START), battery: 8 },
    ]);
  });

  it("names the sensors that a source is to read for it, batteries among them", () => {
    expect(homeSensorsOf(HOME, "ha")).toEqual([
      "sensor.kitchen",
      "sensor.kitchen_air",
      "binary_sensor.bedroom",
      "binary_sensor.front",
      "binary_sensor.kitchen",
      "binary_sensor.sink",
      "sensor.sink_battery",
    ]);
    expect(homeSensorsOf(HOME, "mqtt")).toEqual([]);
    expect(homeSensorsOf(undefined, "ha")).toEqual([]);
  });

  it("is as many rooms as a screen has, of those with something to show, and what matters now of the doors and alarms", () => {
    const { home } = ledger();
    const name = (at: number): string => `Room ${String(at)}`;
    const count = HOME_ALARMS_MAX + 4;
    const many: HomeSensors = {
      rooms: Array.from({ length: 30 }, (_, at) => ({ name: name(at) })),
      sensors: [
        ...Array.from({ length: 20 }, (_, at) => ({ sensor: `ha:sensor.t${String(at)}`, is: "temperature" as const, room: name(at + 10) })),
        ...Array.from({ length: count }, (_, at) => ({
          sensor: `ha:binary_sensor.w${String(at)}`,
          is: "water" as const,
          name: `W${String(at)}`,
        })),
      ],
    };
    home.heard({ sensor: `ha:binary_sensor.w${String(count - 1)}`, fact: { is: "water", on: true }, ageMs: 0 });
    const { rooms, alarms } = homeOf(many, home, HOME_SHOWS);
    expect(rooms.map((room) => room.name)).toEqual(Array.from({ length: HOME_ROOMS_SHOWN }, (_, at) => name(at + 10)));
    expect(alarms).toHaveLength(HOME_ALARMS_MAX);
    expect(alarms.at(-1)).toMatchObject({ name: `W${String(count - 1)}`, state: "alarm" });
    // A chat has room for all of them.
    const all = homeOf(many, home, HOME_SHOWS, undefined, ALL_OF_HOME);
    expect([all.rooms.length, all.alarms.length]).toEqual([20, count]);
    const kept: HomeSensors = { ...many, history: { kinds: ["temperature"], keep: "month" } };
    expect(homeRememberedOf(kept, HOME_SHOWS)).toHaveLength(HOME_ROOMS_SHOWN);
    expect(homeRememberedOf(kept, HOME_SHOWS, ALL_OF_HOME)).toHaveLength(20);
  });

  it("is remembered of a kind that the home keeps, or of a sensor that is kept by itself, for as long as that is", () => {
    const watts = { sensor: "power:Hall", is: "of:homePower", measure: { unit: "W", digits: 0 }, room: "Hall" } as const;
    const warm = { sensor: "ha:sensor.hall", is: "temperature", room: "Hall" } as const;
    const kept = (sensors: HomeSensors["sensors"], history?: HomeSensors["history"]) =>
      homeRememberedOf({ rooms: [{ name: "Hall" }], sensors, ...(history === undefined ? {} : { history }) }, [
        "temperature",
        "of:homePower",
      ]);
    expect(kept([warm, watts])).toEqual([]);
    expect(kept([warm, watts], { kinds: ["of:homePower"], keep: "year" })).toEqual([]);
    expect(kept([warm, { ...watts, keep: "year" }])).toEqual([
      { room: "Hall", reading: "of:homePower", sensor: "power:Hall", measure: watts.measure, keep: "year" },
    ]);
    expect(kept([warm, watts], { kinds: ["temperature"], keep: "month" })).toEqual([
      { room: "Hall", reading: "temperature", sensor: "ha:sensor.hall" },
    ]);
  });

  it("has somebody in a room once any of its sensors says so, and nobody only where each does", () => {
    const { home } = ledger();
    const [near, far] = ["ha:binary_sensor.near", "ha:binary_sensor.far"];
    const two: HomeSensors = {
      rooms: [{ name: "Hall" }],
      sensors: [near, far].map((sensor) => ({ sensor, is: "presence", room: "Hall" })),
    };
    const days = { day: ({ sensor }: { readonly sensor: string }) => (sensor === near ? "10-0" : "0010") };
    const hall = () => homeOf(two, home, HOME_SHOWS, days).rooms[0];
    const says = (sensor: string, there: boolean) => home.heard({ sensor, fact: { is: "presence", there }, ageMs: 0 });
    says(near, false);
    expect(hall(), "nobody knows of the other").not.toHaveProperty("who");
    says(far, false);
    expect(hall()?.who).toBe("nobody");
    says(far, true);
    expect(hall()).toMatchObject({ who: "somebody", was: "1010" });
  });
});

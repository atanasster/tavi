import { descriptionOf, type MadeReading } from "@tavi/test-support";
import type { DeviceDescription, HomeSensors } from "@tavi/contracts";
import { createSensorHub, READING_SILENT_MS } from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import type { StandingSetting } from "../../../src/features/device/settings.js";
import { boardSensors, measureOf, renewed, signOfBoard, type KnownBoards } from "../../../src/features/sensor/boards.js";

/** Which reports of a device served by name are a sensor's of the home, and what they say of it. */

const HOME: HomeSensors = {
  rooms: [{ name: "Balcony" }, { name: "Attic" }],
  sensors: [
    { sensor: "device:porch/air/warmth", is: "temperature", room: "Balcony" },
    { sensor: "device:porch/air/damp", is: "humidity", room: "Balcony" },
    { sensor: "device:porch/other/warmth", is: "temperature", room: "Attic" },
    { sensor: "device:lamp/heat", is: "co2", room: "Attic" },
    { sensor: "ha:home/kitchen", is: "noise", room: "Attic" },
    { sensor: "device:porch/air/soil", is: "of:soilMoisture", room: "Balcony", measure: { unit: "%", digits: 0 } },
  ],
};
const measuring = (...readings: MadeReading[]): DeviceDescription => descriptionOf({ readings });
// Each has a range of its own, and so its part's name.
const MANIFEST = measuring(
  { id: "warmth", quantity: "temperatureC", unit: "Cel", min: -40, every: { min: 60, max: 3_600 } },
  { id: "damp", quantity: "humidityPct", unit: "%", min: 0 },
  { id: "soil", quantity: "soilMoisture", unit: "%" },
);
const every = (value?: number): StandingSetting => ({
  board: "air",
  setting: { id: "measure_every", type: "integer", min: 60, max: 3_600, default: 600, unit: "s" },
  leastLevel: "preference",
  level: "preference",
  held: false,
  record:
    value === undefined
      ? undefined
      : { device: "porch", board: "air", id: "measure_every", n: 1, pinned: false, said: { value, status: "applied", n: 1, at: "" } },
});
const approvedAs = (manifest: DeviceDescription): KnownBoards["approved"] =>
  new Map([
    ["air", manifest],
    ["other", manifest],
  ]);
const of = (changes: Partial<Parameters<typeof signOfBoard>[1]> = {}) => ({
  deviceId: "porch",
  board: "air",
  approved: approvedAs(MANIFEST),
  settings: [every()],
  ...changes,
});
const warm = { kind: "device.reading", data: { reading: "warmth", value: 21.5 }, ageMs: 40 } as const;

describe("a board's reading as a sensor of the home", () => {
  it("is what its manifest says, as old as it was, and expected as often as its setting is now", () => {
    const sign = { sensor: "device:porch/air/warmth", fact: { is: "temperature", value: 21.5 }, ageMs: 40 };
    expect(signOfBoard(HOME, of(), warm)).toEqual({ ...sign, everyMs: 600_000 });
    expect(signOfBoard(HOME, of({ settings: [every(3_600)] }), warm)).toEqual({ ...sign, everyMs: 3_600_000 });
    // Its settings are not known: the longest it may be.
    expect(signOfBoard(HOME, of({ settings: [] }), warm)).toEqual({ ...sign, everyMs: 3_600_000 });
    // One that says only the quantity, and one that does not say how often.
    expect(signOfBoard(HOME, of(), { kind: "env.reading", data: { quantity: "humidityPct", value: 40 } })).toEqual({
      sensor: "device:porch/air/damp",
      fact: { is: "humidity", value: 40 },
      ageMs: 0,
    });
  });

  it("is none where nobody placed it, or it is none that a room has", () => {
    expect(signOfBoard(undefined, of(), warm)).toBeUndefined();
    expect(signOfBoard(HOME, of({ board: "new" }), warm)).toBeUndefined();
    expect(signOfBoard(HOME, of({ deviceId: "lamp" }), warm)).toBeUndefined();
    expect(signOfBoard(HOME, of({ approved: new Map() }), warm)).toBeUndefined();
    const soil = { kind: "device.reading", data: { reading: "soil", value: 3 } } as const;
    expect(signOfBoard(HOME, of(), soil)).toMatchObject({ fact: { is: "of:soilMoisture", value: 3 } });
    expect(signOfBoard(HOME, of({ board: "other" }), soil)).toBeUndefined();
    // A hundredth is not a gram, though it is called the same.
    const inGrams = measuring({ id: "soil", quantity: "soilMoisture", unit: "g" });
    expect(signOfBoard(HOME, of({ approved: approvedAs(inGrams) }), soil)).toBeUndefined();
    expect(signOfBoard(HOME, of(), { kind: "button.pressed", data: { button: "warmth" } })).toBeUndefined();
    const inFahrenheit = measuring({ id: "warmth", quantity: "temperatureC", unit: "[degF]" });
    expect(signOfBoard(HOME, of({ approved: approvedAs(inFahrenheit) }), warm)).toBeUndefined();
    // Newer firmware measures the damp by the name that was placed as a temperature.
    const another = measuring({ id: "warmth", quantity: "humidityPct", unit: "%", min: 0 });
    expect(signOfBoard(HOME, of({ approved: approvedAs(another) }), warm)).toBeUndefined();
  });
});

describe("what a reading is called in the home", () => {
  const soil = (more: Partial<MadeReading>): DeviceDescription => measuring({ id: "soil", quantity: "soilMoisture", unit: "%", ...more });

  it("is what the description has that a person approved, for that board alone", () => {
    const home = renewed(HOME, "porch", approvedAs(soil({ title: "Pot", step: 0.1 })));
    expect(home.sensors.at(-1)?.measure).toEqual({ title: "Pot", unit: "%", digits: 1 });
    expect(home.sensors.slice(0, -1)).toEqual(HOME.sensors.slice(0, -1));
    expect(renewed(HOME, "lamp", approvedAs(soil({ title: "Pot" })))).toBe(HOME);
  });

  it("stays as it was where nothing is another, or where it is another reading now", () => {
    const home = renewed(HOME, "porch", approvedAs(MANIFEST));
    expect(renewed(home, "porch", approvedAs(MANIFEST))).toBe(home);
    for (const other of [
      { unit: "V", title: "Pot" },
      { quantity: "soilWetness", title: "Pot" },
    ])
      expect(renewed(home, "porch", approvedAs(soil(other)))).toBe(home);
  });
});

describe("how fine a reading of its own is", () => {
  it.each([
    [{ step: 1 }, 0],
    [{ step: 5 }, 0],
    [{ step: 0.5 }, 1],
    [{ step: 0.25 }, 2],
    [{ step: 0.001 }, 3],
    [{ min: 0, max: 40_000 }, 0],
    [{ min: 0, max: 100 }, 1],
    [{ min: 0, max: 3 }, 3],
    [{}, 1],
  ])("is by its description %j: %i digits", (says, digits) => {
    const [reading] = measuring({ id: "one", quantity: "made", unit: "V", ...says }).readings;
    expect(reading && measureOf(reading).digits).toBe(digits);
  });
});

describe("what the home is told of the boards", () => {
  const MINUTE = 60_000;
  /** The home's own ledger, on a clock that is moved by hand, and a look at what is known that takes as long as it is held. */
  function told(first: KnownBoards = of()) {
    const clock = { ms: 1_000 };
    const hub = createSensorHub({ monotonicMs: () => clock.ms, wallMs: () => Date.parse("2026-12-27T12:00:00Z") + clock.ms });
    const now = { known: first, held: Promise.resolve() };
    const warned: string[] = [];
    const boards = boardSensors({
      home: () => HOME,
      known: async () => {
        await now.held;
        return now.known;
      },
      ledger: async () => hub.home,
      onState: () => undefined,
      monotonicMs: () => clock.ms,
      warn: (message) => void warned.push(message),
    });
    const lost = (board: string): boolean | undefined => hub.home.now(`device:porch/${board}/warmth`, "temperature")?.lost;
    return { boards, now, warned, lost, hub, pass: (ms: number) => void (clock.ms += ms) };
  }

  it("a board that went away is away for its own sensors alone, until it is back", async () => {
    const { boards, lost, pass } = told(of({ settings: [every(3_600)] }));
    await boards.connected("porch", ["air", "other"]);
    await boards.reported("porch", "air", warm);
    await boards.reported("porch", "other", warm);
    await boards.connected("porch", ["other"]);
    pass(READING_SILENT_MS);
    expect([lost("air"), lost("other")]).toEqual([true, false]);
    // What the board that stayed says of its settings brings back no other.
    await boards.set("porch", "other");
    expect([lost("air"), lost("other")]).toEqual([true, false]);
    await boards.connected("porch", ["air", "other"]);
    expect([lost("air"), lost("other")]).toEqual([false, false]);
    await boards.connected("porch", []);
    expect([lost("air"), lost("other")]).toEqual([true, true]);
  });

  it("a reading that is still looked up as its board goes comes before that, and is as old as it is", async () => {
    const { boards, now, lost, hub, pass } = told(of({ settings: [every(3_600)] }));
    let goOn = (): void => undefined;
    now.held = new Promise((resolve) => (goOn = resolve));
    const reported = boards.reported("porch", "air", { ...warm, ageMs: 0 });
    const gone = boards.connected("porch", []);
    pass(MINUTE);
    goOn();
    await Promise.all([reported, gone]);
    expect(hub.home.now("device:porch/air/warmth", "temperature")?.heardAt).toBe(Date.parse("2026-12-27T12:00:00Z") + 1_000);
    pass(READING_SILENT_MS - MINUTE);
    expect(lost("air")).toBe(true);
  });

  it("another setting holds from when it is in force, and a look that fails costs one reading", async () => {
    const { boards, now, warned, lost, pass } = told();
    await boards.reported("porch", "air", warm);
    now.known = of({ settings: [every(3_600)] });
    await boards.set("porch", "air");
    pass(READING_SILENT_MS + MINUTE);
    expect(lost("air")).toBe(false);
    now.held = Promise.reject(new Error("the store is busy"));
    await boards.reported("porch", "air", warm);
    expect(warned).toEqual(["a device's readings could not be told to the home"]);
    now.held = Promise.resolve();
    pass(READING_SILENT_MS);
    expect(lost("air")).toBe(true);
    await boards.reported("porch", "air", warm);
    expect(lost("air")).toBe(false);
  });
});

/** A leak sensor, a door and a radar on a board that is always there, and the same leak sensor on one that sleeps. */
const WATCHES: DeviceDescription = descriptionOf({
  device: { model: "made-up" },
  events: [
    { id: "sink", kind: "safety.water" },
    { id: "way", kind: "contact.door" },
    { id: "radar", kind: "presence.entered" },
  ],
});
const SLEEPS: DeviceDescription = descriptionOf({
  device: { model: "made-up" },
  capabilities: { reach: { mode: "sleeps", wakes: { everyS: 3_600 } } },
  events: [{ id: "sink", kind: "safety.water" }],
});
const says = (state: string, on: boolean, ageMs = 0) => ({ kind: "device.state", data: { state, on }, ageMs }) as const;

describe("a door, an alarm or presence of a device's own", () => {
  const MINUTE = 60_000;
  const known = (approved: KnownBoards["approved"], more: Partial<KnownBoards> = {}): KnownBoards => ({ approved, settings: [], ...more });
  const BOTH = new Map<string | null, DeviceDescription>([
    ["near", WATCHES],
    ["far", SLEEPS],
  ]);
  /** With no home that a person named: a leak is one wherever it is. */
  function told() {
    const clock = { ms: 1_000 };
    const hub = createSensorHub({ monotonicMs: () => clock.ms, wallMs: () => Date.parse("2026-12-27T12:00:00Z") + clock.ms });
    const now: { known: KnownBoards | undefined; held: Promise<void> } = { known: known(BOTH), held: Promise.resolve() };
    const boards = boardSensors({
      home: () => undefined,
      known: async () => {
        await now.held;
        return now.known;
      },
      ledger: async () => hub.home,
      onState: () => undefined,
      monotonicMs: () => clock.ms,
      warn: (message) => expect.unreachable(message),
    });
    const water = (board: string) => hub.home.now(`device:cellar/${board}/sink`, "water");
    const door = () => hub.home.now("device:cellar/near/way", "contact");
    return { boards, now, hub, water, door, pass: (ms: number) => void (clock.ms += ms) };
  }

  it("is not heard for as long as its own sensor says nothing, whatever else its board says", async () => {
    const { boards, water, door, pass } = told();
    await boards.connected("cellar", ["near", "far"]);
    expect(water("near")).toBeUndefined();
    await boards.reported("cellar", "near", says("sink", false));
    await boards.reported("cellar", "near", says("way", false));
    expect(water("near")).toMatchObject({ fact: { is: "water", on: false }, lost: false });
    pass(20 * MINUTE);
    await boards.reported("cellar", "near", says("way", true));
    pass(10 * MINUTE);
    await boards.connected("cellar", ["near", "far"]);
    expect(water("near")).toMatchObject({ lost: true });
    expect(door()).toMatchObject({ fact: { is: "contact", open: true }, lost: false });
  });

  it("is not heard two minutes after its board went away, and not by the board alone being back", async () => {
    const { boards, water, pass } = told();
    await boards.reported("cellar", "near", says("sink", false));
    await boards.connected("cellar", []);
    pass(2 * MINUTE - 1);
    expect(water("near")).toMatchObject({ lost: false });
    pass(1);
    expect(water("near")).toMatchObject({ lost: true });
    await boards.connected("cellar", ["near"]);
    expect(water("near")).toMatchObject({ lost: true });
    await boards.reported("cellar", "near", says("sink", false));
    expect(water("near")).toMatchObject({ lost: false });
  });

  it("is waited for as long as a board that sleeps said that it does", async () => {
    const { boards, water, pass } = told();
    await boards.reported("cellar", "far", says("sink", false));
    await boards.connected("cellar", []);
    pass(125 * MINUTE - 1);
    expect(water("far")).toMatchObject({ lost: false });
    pass(1);
    expect(water("far")).toMatchObject({ lost: true });
  });

  it("stays an alarm until its own sensor says that it is over", async () => {
    const { boards, water, pass } = told();
    await boards.reported("cellar", "near", says("sink", true));
    await boards.connected("cellar", []);
    pass(24 * 60 * MINUTE);
    expect(water("near")).toMatchObject({ fact: { on: true }, lost: true, sinceAt: Date.parse("2026-12-27T12:00:01Z") });
    // What was read before it sounded, and comes only now.
    await boards.reported("cellar", "near", says("sink", false, 25 * 60 * MINUTE));
    expect(water("near")).toMatchObject({ fact: { on: true } });
    await boards.reported("cellar", "near", says("sink", false));
    expect(water("near")).toMatchObject({ fact: { on: false }, lost: false });
  });

  it("has a heartbeat look as an alarm begins, no more than three times in an hour, and is shown each time", async () => {
    const { boards, hub, pass } = told();
    const sounds = async (on: boolean) => await boards.reported("cellar", "near", says("sink", on));
    expect([await sounds(false), await sounds(true), await sounds(true)]).toEqual([false, true, false]);
    // What is open, or who is there, is none; and the same alarm after a silence is no other one.
    expect(await boards.reported("cellar", "near", says("way", true))).toBe(false);
    pass(60 * MINUTE - 1);
    expect(await sounds(true)).toBe(false);
    const began: boolean[] = [];
    for (let more = 0; more < 3; more += 1) {
      await sounds(false);
      began.push(await sounds(true));
    }
    expect(began).toEqual([true, true, false]);
    // Another sensor has its own three.
    expect(await boards.reported("cellar", "far", says("sink", true))).toBe(true);
    expect(hub.world.ambient().alarms).toEqual(["safety.water"]);
    await sounds(false);
    pass(1);
    expect(await sounds(true)).toBe(true);
  });

  it("is waited for from the start, and is not heard while it never says a word", async () => {
    const { boards, now, hub } = told();
    const unheard = () => hub.world.ambient().unheard.map(({ source }) => source);
    await boards.described("cellar");
    expect(unheard()).toEqual(["device:cellar/near/sink", "device:cellar/near/way", "device:cellar/far/sink"]);
    await boards.reported("cellar", "near", says("sink", false));
    expect(unheard()).toEqual(["device:cellar/near/way", "device:cellar/far/sink"]);
    // Its door is gone from what a person approved, and then all of it.
    now.known = known(new Map([["near", descriptionOf({ events: [{ id: "sink", kind: "safety.water" }] })]]));
    await boards.described("cellar");
    expect(unheard()).toEqual([]);
    now.known = undefined;
    await boards.described("cellar");
    expect(hub.home.of("device")).toEqual([]);
  });

  it("goes away with its board, also where that goes as the last of it is still looked up", async () => {
    const { boards, now, water, pass } = told();
    let goOn = (): void => undefined;
    now.held = new Promise((resolve) => (goOn = resolve));
    const reported = boards.reported("cellar", "near", says("sink", false));
    const gone = boards.connected("cellar", []);
    goOn();
    await Promise.all([reported, gone]);
    pass(2 * MINUTE);
    expect(water("near")).toMatchObject({ lost: true });
  });

  it("goes away with its board too where the last of it was still being answered", async () => {
    const { boards, water, pass } = told();
    const cameMs = 1_000;
    pass(5);
    await boards.connected("cellar", ["far"]);
    await boards.reported("cellar", "near", { ...says("sink", false), cameMs });
    pass(2 * MINUTE - 1);
    expect(water("near")).toMatchObject({ lost: false });
    pass(1);
    expect(water("near")).toMatchObject({ lost: true });
    // What it says once it is there again counts as ever.
    await boards.connected("cellar", ["near", "far"]);
    await boards.reported("cellar", "near", says("sink", false));
    pass(20 * MINUTE);
    expect(water("near")).toMatchObject({ lost: false });
  });

  it("stays away with its board where an alarm or an open door of it is taken only after it went", async () => {
    const { boards, water, door, pass } = told();
    await boards.connected("cellar", ["near"]);
    pass(3 * MINUTE);
    await boards.connected("cellar", []);
    pass(MINUTE);
    const late = 2 * MINUTE;
    await boards.reported("cellar", "near", { ...says("sink", true), ageMs: late });
    await boards.reported("cellar", "near", { ...says("way", true), ageMs: late });
    pass(3 * MINUTE);
    expect(water("near")).toMatchObject({ fact: { on: true }, lost: true });
    expect(door()).toMatchObject({ lost: true });
  });

  it("is said not to be known where what was approved cannot be read", async () => {
    const warned: string[] = [];
    let fails = true;
    const boards = boardSensors({
      home: () => undefined,
      known: async () => {
        if (fails) throw new Error("no file");
        return known(BOTH);
      },
      ledger: async () => createSensorHub({ monotonicMs: () => 0 }).home,
      onState: () => undefined,
      monotonicMs: () => 0,
      warn: (message) => void warned.push(message),
    });
    expect(await boards.described("cellar")).toBe(false);
    fails = false;
    expect(await boards.described("cellar")).toBe(true);
    expect(warned).toHaveLength(1);
  });

  it("goes away with its board also while what was approved of it cannot be read", async () => {
    const { boards, now, water, pass } = told();
    await boards.reported("cellar", "near", says("sink", false));
    now.held = Promise.reject(new Error("no file"));
    now.held.catch(() => undefined);
    await boards.connected("cellar", []);
    pass(2 * MINUTE);
    expect(water("near")).toMatchObject({ lost: true });
  });

  it("is not heard until a board speaks that took the place of another, and an alarm of the old one stays", async () => {
    const { boards, water, door } = told();
    await boards.reported("cellar", "near", says("sink", true));
    await boards.reported("cellar", "near", says("way", false));
    await boards.described("cellar", ["near"]);
    expect([water("near"), door()]).toMatchObject([{ fact: { on: true }, lost: true }, { lost: true }]);
    await boards.reported("cellar", "near", says("sink", false));
    expect(water("near")).toMatchObject({ fact: { on: false }, lost: false });
  });

  it("is not heard while its board says that the sensor watches something else, and forgotten once that is approved", async () => {
    const { boards, now, water, door, hub } = told();
    await boards.reported("cellar", "near", says("sink", true));
    await boards.reported("cellar", "near", says("way", false));
    now.known = known(BOTH, { changedStates: new Map([["near", new Set(["sink", "way"])]]) });
    await boards.described("cellar");
    // It sounded, and nobody said that it is over.
    expect(water("near")).toMatchObject({ fact: { on: true }, lost: true });
    expect(door()).toMatchObject({ lost: true });
    // Taken before the new firmware was known of, and told after it.
    await boards.reported("cellar", "near", says("sink", false));
    expect(water("near")).toMatchObject({ fact: { on: true }, lost: true });
    const other = descriptionOf({ events: [{ id: "sink", kind: "safety.smoke" }] });
    now.known = known(new Map([["near", other]]));
    await boards.described("cellar");
    expect([water("near"), door()]).toEqual([undefined, undefined]);
    await boards.reported("cellar", "near", says("sink", true));
    expect(hub.home.now("device:cellar/near/sink", "smoke")).toMatchObject({ fact: { on: true }, lost: false });
    now.known = undefined;
    await boards.described("cellar");
    expect(hub.home.of("device")).toEqual([]);
  });

  it("is one sensor of presence, however its board says who comes and goes", async () => {
    const { boards, hub } = told();
    const radar = () => hub.home.now("device:cellar/near/radar", "presence");
    await boards.reported("cellar", "near", { kind: "presence.entered" });
    expect(radar()).toMatchObject({ fact: { there: true }, lost: false });
    await boards.reported("cellar", "near", { kind: "presence.left" });
    expect(radar()).toMatchObject({ fact: { there: false }, lost: false });
    // While its person has it sense nothing, nobody knows who is there; a leak is one all the same.
    await boards.reported("cellar", "near", { kind: "presence.entered", paused: true });
    expect(radar()).toMatchObject({ lost: true });
    await boards.reported("cellar", "near", { ...says("sink", true), paused: true });
    expect(hub.world.ambient().alarms).toEqual(["safety.water"]);
    await boards.reported("cellar", "near", { kind: "presence.entered" });
    expect(radar()).toMatchObject({ fact: { there: true }, lost: false });
    // What none of its sensors is, and what is no state.
    await boards.reported("cellar", "near", says("attic", true));
    await boards.reported("cellar", "near", { kind: "button.pressed", data: { button: "sink" } });
    expect(hub.home.of("device").map(({ sensor }) => sensor)).toEqual(["device:cellar/near/sink", "device:cellar/near/radar"]);
  });
});

import type { DeviceManifest, HomeSensors } from "@tavi/contracts";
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
    { sensor: "ha:sensor.kitchen", is: "noise", room: "Attic" },
    { sensor: "device:porch/air/soil", is: "of:soilMoisture", room: "Balcony", measure: { unit: "%", digits: 0 } },
  ],
};
const MANIFEST: DeviceManifest = {
  manifest: 1,
  device: { model: "made-up" },
  readings: [
    { id: "warmth", quantity: "temperatureC", unit: "Cel", everyS: { min: 60, max: 3_600, setting: "every" } },
    { id: "damp", quantity: "humidityPct", unit: "%" },
    { id: "soil", quantity: "soilMoisture", unit: "%" },
  ],
  settings: [{ id: "every", type: "integer", min: 60, max: 3_600, default: 600, unit: "s", level: "preference" }],
};
const every = (value?: number): StandingSetting => ({
  board: "air",
  setting: { id: "every", type: "integer", min: 60, max: 3_600, default: 600, unit: "s" },
  leastLevel: "preference",
  level: "preference",
  held: false,
  record:
    value === undefined
      ? undefined
      : { device: "porch", board: "air", id: "every", n: 1, pinned: false, said: { value, status: "applied", n: 1, at: "" } },
});
const approvedAs = (manifest: DeviceManifest): KnownBoards["approved"] =>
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
    const inGrams = { ...MANIFEST, readings: [{ id: "soil", quantity: "soilMoisture", unit: "g" }] };
    expect(signOfBoard(HOME, of({ approved: approvedAs(inGrams) }), soil)).toBeUndefined();
    expect(signOfBoard(HOME, of(), { kind: "button.pressed", data: { button: "warmth" } })).toBeUndefined();
    const inFahrenheit = { ...MANIFEST, readings: [{ id: "warmth", quantity: "temperatureC", unit: "[degF]" }] };
    expect(signOfBoard(HOME, of({ approved: approvedAs(inFahrenheit) }), warm)).toBeUndefined();
    // Newer firmware measures the damp by the name that was placed as a temperature.
    const another = { ...MANIFEST, readings: [{ id: "warmth", quantity: "humidityPct", unit: "%" }] };
    expect(signOfBoard(HOME, of({ approved: approvedAs(another) }), warm)).toBeUndefined();
  });
});

describe("what a reading is called in the home", () => {
  const soil = (more: object): DeviceManifest => ({
    ...MANIFEST,
    readings: [{ id: "soil", quantity: "soilMoisture", unit: "%", ...more }],
  });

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
    expect(measureOf({ id: "one", quantity: "made", unit: "V", ...says }).digits).toBe(digits);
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

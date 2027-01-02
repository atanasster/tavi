import {
  STANDARD_CLUSTERS,
  TAVI_CLUSTERS,
  type CapabilityRef,
  type CatalogueEntry,
  type ControlNow,
  type DeviceFacts,
  type HomeSensorFact,
  type ShownDeviceSetting,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { readNow, type ReadSources } from "../../../src/features/catalogue/read.js";

/** How each capability is now, from each place that keeps one: what the places say is made up here, and only the routing is tried. */

const NOW = Date.parse("2026-06-01T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const elementOf = (cluster: { readonly id: number }, attribute: { readonly id: number }) => ({ cluster: cluster.id, id: attribute.id });
const { Board, Hearing } = TAVI_CLUSTERS;
const { PowerSource, GeneralDiagnostics } = STANDARD_CLUSTERS;

const HALL: CatalogueEntry = {
  id: "device:hall",
  is: "device",
  name: "Hall",
  types: [],
  state: "there",
  capabilities: [
    { name: "temperature", sort: "read", type: "number", of: "temperatureC", unit: "Cel" },
    { name: "soil", sort: "read", type: "number", of: "soilMoisturePct", unit: "%" },
    { name: "door", sort: "read", type: "boolean", of: "door" },
    { name: "somebody", sort: "read", type: "boolean", of: "presence" },
    { name: "rssi", sort: "read", type: "integer", unit: "dBm", element: elementOf(Board, Board.attributes.Rssi) },
    {
      name: "up_time",
      sort: "read",
      type: "integer",
      unit: "s",
      element: elementOf(GeneralDiagnostics, GeneralDiagnostics.attributes.UpTime),
    },
    { name: "probe", sort: "read", type: "number", of: "temperatureC", unit: "Cel" },
    {
      ...{ name: "bat_percent_remaining", sort: "read", type: "number", unit: "%" },
      element: elementOf(PowerSource, PowerSource.attributes.BatPercentRemaining),
    },
    { name: "bat_voltage", sort: "read", type: "number", unit: "V", element: elementOf(PowerSource, PowerSource.attributes.BatVoltage) },
    {
      ...{ name: "bat_charge_state", sort: "read", type: "choice", values: ["Unknown", "IsCharging", "IsAtFullCharge", "IsNotCharging"] },
      element: elementOf(PowerSource, PowerSource.attributes.BatChargeState),
    },
    { name: "muted", sort: "read", type: "boolean", element: elementOf(Hearing, Hearing.attributes.Muted) },
    { name: "volume", sort: "set", type: "integer", min: 0, max: 100, unit: "%", level: "preference" },
    { name: "greets", sort: "set", type: "boolean", level: "behaviour" },
    { name: "ring", sort: "do", class: "write" },
  ],
};
const LAMP: CatalogueEntry = {
  id: "fake:1",
  is: "thing",
  types: ["light"],
  state: "there",
  capabilities: [
    { name: "onOff", sort: "set", type: "boolean", part: "1" },
    { name: "level", sort: "set", type: "integer", unit: "%", part: "1" },
  ],
};
const DARK: CatalogueEntry = { ...LAMP, id: "fake:2", state: "away" };
const LIGHTS: CatalogueEntry = {
  ...{ id: "group:r1/light", is: "group", types: ["light"], members: ["fake:1", "fake:2"] },
  capabilities: [
    { name: "onOff", sort: "set", type: "boolean" },
    { name: "level", sort: "set", type: "integer", unit: "%" },
  ],
};
const PROBE: CatalogueEntry = {
  id: "ha:probe",
  is: "thing",
  types: ["sensor"],
  state: "there",
  capabilities: [
    { name: "temperature", sort: "read", type: "number", of: "temperatureC", part: "t" },
    { name: "door", sort: "read", type: "boolean", of: "door" },
    { name: "presence", sort: "read", type: "boolean", of: "presence" },
  ],
};
const ENTRIES = [HALL, LAMP, DARK, LIGHTS, PROBE];
const BOARDS = new Map([["device:hall", { device: "hall", board: null }]]);

const FACTS: DeviceFacts = {
  id: "hall",
  name: "Hall",
  connected: true,
  boards: [{ board: null }],
  can: { measures: [{ board: null, id: "soil", quantity: "soilMoisturePct", unit: "%" }] },
  now: {
    reports: [
      {
        board: null,
        readings: [
          { quantity: "temperatureC", value: 21.4, at: ago(90_000), stale: true },
          { id: "probe", quantity: "temperatureC", value: 55, at: ago(2_000), stale: false },
        ],
        health: { rssi: -61, uptime: 262_143, batteryMv: 3_912, charging: false, at: ago(4_000) },
      },
    ],
    watches: [
      { board: null, id: "door", is: "door", said: { on: true, since: ago(600_000), heard: ago(30_000), lost: false } },
      { board: null, id: "somebody", is: "presence" },
    ],
  },
};
const setting = (id: string, more: Partial<ShownDeviceSetting>): ShownDeviceSetting => ({
  ...{ board: null, id, type: "integer", restarts: false, level: "preference", leastLevel: "preference" },
  ...{ pinned: false, waits: false, held: false },
  ...more,
});
const SETTINGS = [
  setting("volume", { wanted: 80, said: { value: 60, status: "applied", at: ago(5_000) }, waits: true }),
  setting("greets", { type: "boolean", wanted: true, said: { value: true, status: "applied", at: ago(1_000) } }),
];

const sources = (more: Partial<ReadSources> = {}): ReadSources => ({
  isAdmin: true,
  nowMs: () => NOW,
  monotonicMs: () => 50_000,
  // The bulb that answers is off and the one that does not was on: a percent is kept in the standard's steps of 254.
  said: ((id: string, _part: string, trait: string) => {
    if (trait === "onOff") return { value: id === "fake:2", atMs: 48_000 };
    return id === "fake:1" ? { value: 127, atMs: 49_000 } : undefined;
  }) as ReadSources["said"],
  sensed: (sensor, is) => {
    const facts: Record<string, HomeSensorFact> = {
      "ha:probe/t temperature": { is: "temperature", value: 19.5 },
      "ha:probe contact": { is: "contact", open: false },
    };
    const fact = facts[`${sensor} ${is}`];
    return fact === undefined ? undefined : { fact, heardAt: NOW - 7_000, sinceAt: NOW - 3_600_000, lost: is === "contact" };
  },
  facts: async () => await Promise.resolve(FACTS),
  settings: async () => await Promise.resolve(SETTINGS),
  ...more,
});
const ref = (entry: CatalogueEntry, name: string): CapabilityRef => {
  const capability = entry.capabilities.find((one) => one.name === name);
  return { entry: entry.id, sort: capability?.sort ?? "read", name, ...(capability?.part === undefined ? {} : { part: capability.part }) };
};
const read = async (entry: CatalogueEntry, names: readonly string[], more?: Partial<ReadSources>): Promise<readonly ControlNow[]> =>
  await readNow(
    sources(more),
    { entries: ENTRIES, boards: BOARDS },
    names.map((name) => ref(entry, name)),
  );

describe("how the capabilities of a home are now", () => {
  it("has what a board measures and watches from its facts, with how old it is and since when", async () => {
    const [temperature, probe, soil, door, somebody] = await read(HALL, ["temperature", "probe", "soil", "door", "somebody"]);
    expect(temperature).toEqual({ state: "there", value: 21.4, ageMs: 90_000, stale: true });
    // One with a name of its own is not answered by another that measures the same.
    expect(probe).toEqual({ state: "there", value: 55, ageMs: 2_000 });
    // It measures it, and has not said it yet.
    expect(soil).toEqual({ state: "there" });
    expect(door).toEqual({ state: "there", value: true, ageMs: 30_000, sinceMs: 600_000 });
    // Who is in a room is told to no page.
    expect(somebody).toEqual({ state: "there", untold: "nobody" });
  });

  it("has what a board says of itself by the standard's numbers, whatever its door calls it", async () => {
    const names = ["rssi", "up_time", "bat_voltage", "bat_charge_state", "muted"];
    const [rssi, upTime, volts, charge, muted] = await read(HALL, names);
    expect(rssi).toEqual({ state: "there", value: -61, ageMs: 4_000 });
    expect(upTime).toMatchObject({ value: 262_143 });
    // The door keeps millivolts, and the catalogue has volts.
    expect(volts).toMatchObject({ value: 3.912 });
    expect(charge).toMatchObject({ value: "IsNotCharging" });
    // What its door keeps nothing of is in no answer.
    expect(muted).toEqual({ state: "there", untold: "nobody" });
    // A board that is not connected says nothing of itself: its facts keep the last that it said of its battery.
    const away = { board: null, readings: [], battery: { pct: 42, charging: true, at: ago(3_600_000) } };
    const apart: DeviceFacts = { ...FACTS, now: { reports: [away], watches: [] } };
    expect(
      await read(HALL, ["rssi", "bat_percent_remaining", "bat_charge_state", "bat_voltage"], {
        facts: async () => await Promise.resolve(apart),
      }),
    ).toEqual([
      { state: "there" },
      { state: "there", value: 42, ageMs: 3_600_000 },
      { state: "there", value: "IsCharging", ageMs: 3_600_000 },
      { state: "there" },
    ]);
    const unknown: DeviceFacts = { ...FACTS, now: { reports: [], watches: [] } };
    expect(await read(HALL, ["rssi"], { facts: async () => await Promise.resolve(unknown) })).toEqual([{ state: "there" }]);
  });

  it("has of a setting what is in force, and what is wanted where that is something else", async () => {
    const [volume, greets, ring] = await read(HALL, ["volume", "greets", "ring"]);
    expect(volume).toEqual({ state: "there", value: 60, ageMs: 5_000, wanted: 80, waits: true });
    expect(greets).toEqual({ state: "there", value: true, ageMs: 1_000 });
    // Something that is done has no value.
    expect(ring).toEqual({ state: "there" });
  });

  it("asks once of each device, and tells what its own request would not tell as that request says", async () => {
    let asked = 0;
    const facts = async (): Promise<DeviceFacts> =>
      await Promise.resolve(((asked += 1), { ...FACTS, closed: true as const, now: undefined }));
    const names = ["temperature", "door", "rssi", "volume"];
    const now = await read(HALL, names, { facts, settings: async () => await Promise.resolve("admin" as const) });
    expect(now).toEqual(names.map(() => ({ state: "there", untold: "admin" })));
    expect(asked).toBe(1);
    // A read that failed says nothing of why: the reading is not known now, and the board is still of the home.
    expect(await read(HALL, ["temperature"], { facts: async () => await Promise.resolve(undefined) })).toEqual([{ state: "there" }]);
    expect(await read(HALL, ["temperature"], { facts: async () => await Promise.resolve("gone" as const) })).toEqual([
      { state: "there", untold: "gone" },
    ]);
  });

  it("has what a thing is set to from the things, in percent, and a group from those of it that answer", async () => {
    expect(await read(LAMP, ["onOff", "level"])).toEqual([
      { state: "there", value: false, ageMs: 2_000 },
      { state: "there", value: 50, ageMs: 1_000 },
    ]);
    // The one that is on does not answer: what cannot be reached is not on.
    expect(await read(LIGHTS, ["onOff", "level"])).toEqual([
      { value: false, ageMs: 2_000 },
      { value: 50, ageMs: 1_000 },
    ]);
    // When it was said is an admin's, as in a member's own list of things.
    expect(await read(LAMP, ["onOff", "level"], { isAdmin: false })).toEqual([
      { state: "there", value: false },
      { state: "there", value: 50 },
    ]);
    expect(await read(LIGHTS, ["onOff", "level"], { isAdmin: false })).toEqual([{ value: false }, { value: 50 }]);
  });

  it("has what a thing senses from the home's ledger, for an admin alone", async () => {
    const names = ["temperature", "door", "presence"];
    expect(await read(PROBE, names)).toEqual([
      { state: "there", value: 19.5, ageMs: 7_000 },
      { state: "there", value: false, ageMs: 7_000, sinceMs: 3_600_000, stale: true },
      { state: "there", untold: "nobody" },
    ]);
    expect(await read(PROBE, names, { isAdmin: false })).toEqual([
      { state: "there", untold: "admin" },
      { state: "there", untold: "admin" },
      { state: "there", untold: "nobody" },
    ]);
  });

  it("says of what whoever asks does not have that it is gone, and of what a thing of theirs has not that it has nothing so called", async () => {
    const now = await readNow(sources(), { entries: ENTRIES, boards: BOARDS }, [
      { entry: "fake:9", sort: "set", name: "onOff" },
      { entry: "fake:1", sort: "read", name: "power" },
      { entry: "fake:1", sort: "set", name: "onOff", part: "2" },
    ]);
    expect(now).toEqual([{ untold: "gone" }, { untold: "nothing" }, { untold: "nothing" }]);
  });
});

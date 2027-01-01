import { describe, expect, it } from "vitest";

import {
  capabilityAt,
  catalogueOf,
  CatalogueEntrySchema,
  CataloguePayloadSchema,
  IPC_COMMANDS,
  lookedAt,
  pageAccessLevel,
  UI_BRIDGE_COMMANDS,
  deviceEntries,
  deviceEntryId,
  HOME_CHART_STEPS,
  HOME_HISTORY_STEP_S,
  keptFigure,
  lastDayFrom,
  refKey,
  refOf,
  seriesOf,
  thingEntry,
  type Capability,
  type CatalogueEntry,
  type Home,
  type HomeThing,
} from "../src/index.js";
import { ARM, AROMA, BENCH, COACH, HEAD, PROBE, SAMPLES } from "./fixtures/sample-manifests.mjs";
import { describedAs } from "./described.js";

const boardOf = (manifest: object, board: string | null = null): CatalogueEntry => {
  const [entry] = deviceEntries({ id: "shed", name: "Shed", room: "Garden", boards: [{ board, description: describedAs(manifest) }] });
  if (entry === undefined) throw new Error("no entry");
  return entry;
};
const named = ({ capabilities }: CatalogueEntry, sort: Capability["sort"], name: string): Capability | undefined =>
  capabilities.find((one) => one.sort === sort && one.name === name);

/** What every board says of itself: how well it hears the network, its free memory, how warm it is and how long it has run. */
const ITSELF = ["rssi", "heap_free", "temp_c", "up_time"];

describe("what a board can be read for, set to and told to do", () => {
  it("is each reading, setting and tool of its description, under the name the rest of Tavi calls it", () => {
    const coach = boardOf(COACH);
    expect(coach).toMatchObject({ id: "device:shed", is: "device", name: "Shed", room: "Garden" });
    expect(coach.types).toContain("TemperatureSensor");
    expect(coach.capabilities.map(({ sort, name }) => `${sort} ${name}`)).toEqual([
      "read temperature",
      "read humidity",
      "read co2",
      "read light",
      ...ITSELF.map((name) => `read ${name}`),
      "set measure_every",
      "do measure_now",
    ]);
    expect(named(coach, "read", "temperature")).toEqual({
      ...{ name: "temperature", sort: "read", type: "number", part: "air", of: "temperatureC", unit: "Cel", min: -10, max: 60 },
      element: { cluster: 1026, id: 0 },
    });
    expect(named(coach, "set", "measure_every")).toMatchObject({
      ...{ type: "integer", unit: "s", min: 60, max: 3_600, default: 600, level: "preference", title: "Measures every" },
    });
    // What takes nothing says so by saying nothing of what it takes.
    expect(named(coach, "do", "measure_now")).toMatchObject({ class: "read", part: "air" });
    expect(named(coach, "do", "measure_now")?.takes).toBeUndefined();
  });

  it("has a sensor that says a state as a yes or no, in the words a home has for it, and nothing for what only happens", () => {
    const probe = boardOf(PROBE);
    expect(probe.capabilities.slice(0, 3).map(({ name, type, of }) => [name, type, of])).toEqual([
      ["sink", "boolean", "water"],
      ["hatch", "boolean", "door"],
      ["room", "boolean", "presence"],
    ]);
  });

  it("has what a board holds and says that is no reading and no setting: its battery, whether it was muted", () => {
    const told = (manifest: object): readonly Capability[] =>
      boardOf(manifest).capabilities.filter(({ part, sort }) => sort === "read" && part !== "air");
    expect(told(COACH).map(({ name }) => name)).toEqual(["light", ...ITSELF]);
    expect(named(boardOf(COACH), "read", "rssi")).toMatchObject({ type: "integer", unit: "dBm", min: -127, max: 0 });
    expect(named(boardOf(COACH), "read", "rssi")?.part).toBeUndefined();
    // Half percents on the wire are percent to a person.
    expect(named(boardOf(PROBE), "read", "bat_percent_remaining")).toMatchObject({ type: "number", unit: "%", min: 0, max: 100 });
    const bench = boardOf(BENCH);
    expect(named(bench, "read", "bat_charge_state")).toMatchObject({
      type: "choice",
      values: ["Unknown", "IsCharging", "IsAtFullCharge", "IsNotCharging"],
    });
    expect(named(bench, "read", "muted")).toMatchObject({ type: "boolean", part: "mic" });
    // A list and what a board is by its build are no values to show.
    expect(bench.capabilities.map(({ name }) => name)).not.toEqual(expect.arrayContaining(["poses"]));
    expect(named(bench, "read", "family")).toBeUndefined();
  });

  it("keeps a name for the sensor that has it, where its part holds something else of that name too", () => {
    const muted = boardOf({
      ...HEAD,
      device: { model: "muted" },
      parts: [
        {
          ...{ id: "muted", types: ["OccupancySensor", "Tavi.Hearing"], has: ["Hearing.Muted"] },
          is: { "Hearing.Trigger": "push", "Hearing.Echo": "none" },
        },
      ],
    });
    expect(muted.capabilities.filter(({ name }) => name === "muted")).toMatchObject([{ type: "boolean", of: "presence" }]);
    const keys = muted.capabilities.map((one) => refKey(refOf(muted, one)));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("says what a tool takes, each value with its form", () => {
    const grip = named(boardOf(ARM), "do", "grip");
    expect(grip).toMatchObject({ class: "gesture", part: "arm" });
    expect(grip?.takes).toEqual([
      { name: "width_mm", type: "integer", min: 0, max: 80, unit: "mm" },
      { name: "speed", type: "number", min: 0.1, max: 1, optional: true },
      { name: "gently", type: "boolean", optional: true },
      { name: "mode", type: "choice", values: ["soft", "firm"], optional: true },
      // How long words may be is no bound of a figure.
      { name: "label", type: "text", optional: true },
    ]);
  });

  it("has a cluster that nobody wrote code for like any other", () => {
    const aroma = boardOf(AROMA);
    expect(aroma.types).toEqual(["Own.Aroma"]);
    expect(
      aroma.capabilities.filter(({ part }) => part === "mist").map(({ name, sort, type, level }) => [name, sort, type, level]),
    ).toEqual([
      ["diffusing", "set", "boolean", "preference"],
      ["strength", "set", "integer", "preference"],
      ["lasts", "set", "integer", "preference"],
      ["scent", "set", "choice", "behaviour"],
      ["puff", "do", undefined, undefined],
    ]);
    expect(named(aroma, "set", "strength")).toMatchObject({ min: 0, max: 10, default: 3, title: "Strength", part: "mist" });
    expect(named(aroma, "set", "scent")).toMatchObject({ values: ["pine", "citrus"], default: "pine" });
  });

  it("is an entry a board, each one that can be sent, with no two capabilities of one name", () => {
    for (const [sample, manifest] of Object.entries({ ...SAMPLES, aroma: AROMA })) {
      const entry = boardOf(manifest, "main");
      expect(entry.id, sample).toBe(deviceEntryId("shed", "main"));
      expect(CatalogueEntrySchema.safeParse(entry).success, sample).toBe(true);
      const keys = entry.capabilities.map((one) => refKey(refOf(entry, one)));
      expect(new Set(keys).size, sample).toBe(keys.length);
    }
  });
});

const refs = () => [{ entry: "matter:home/1", sort: "set", name: "level" }] as const;
const ROOMS: Home["rooms"] = [
  { id: "r1", name: "Kitchen" },
  { id: "r2", name: "Garden" },
];
const light = (id: string, more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: `matter:home/${id}`, kind: "light", room: "Kitchen" },
  has: [{ is: "onOff" }, { is: "level" }],
  ...more,
});

describe("what a thing of the home can be read for and set to", () => {
  const HOME = { history: { kinds: ["temperature" as const] } };

  it("is each trait as a person reads it: percent, kelvin, watts", () => {
    const lamp = thingEntry(
      HOME,
      light("1", { name: "Lamp", has: [{ is: "onOff" }, { is: "level" }, { is: "colorTemp", mireds: [153, 370] }, { is: "color" }] }),
    );
    expect(lamp).toMatchObject({ id: "matter:home/1", is: "thing", name: "Lamp", room: "Kitchen", types: ["light"] });
    expect(lamp.capabilities).toEqual([
      { name: "onOff", sort: "set", type: "boolean", element: { cluster: 6, id: 0 }, care: "free" },
      { name: "level", sort: "set", type: "integer", unit: "%", min: 1, max: 100, step: 1, element: { cluster: 8, id: 0 }, care: "free" },
      // The fewest mireds are the most kelvin.
      {
        name: "colorTemp",
        sort: "set",
        type: "integer",
        unit: "K",
        min: 2_700,
        max: 6_540,
        element: { cluster: 768, id: 7 },
        care: "free",
      },
      { name: "color", sort: "set", type: "colour", element: { cluster: 768, id: 0 }, care: "free" },
    ]);
  });

  it("is as careful as the home is today: a heater is asked about before it starts, and not before it stops", () => {
    const heater = thingEntry(HOME, {
      ...{ id: "matter:home/2", kind: "plug", holds: "heater", remember: "year" },
      has: [
        { part: "socket", is: "onOff" },
        { part: "meter", is: "power" },
      ],
    });
    expect(heater.capabilities).toEqual([
      { name: "onOff", sort: "set", type: "boolean", part: "socket", element: { cluster: 6, id: 0 }, care: "each", careOff: "free" },
      { name: "power", sort: "read", type: "number", unit: "W", part: "meter", remembered: true, element: { cluster: 144, id: 8 } },
    ]);
    // Of what a plug measures, what it draws and what it used are kept, and nothing else.
    const meter = thingEntry(HOME, {
      ...{ id: "matter:home/4", kind: "plug", remember: "year" },
      has: [{ is: "onOff" }, { is: "energy" }, { is: "voltage" }, { is: "current" }],
    });
    expect(meter.capabilities.map(({ name, remembered }) => [name, remembered])).toEqual([
      ["onOff", undefined],
      ["energy", true],
      ["voltage", undefined],
      ["current", undefined],
    ]);
    const unsaid = thingEntry(HOME, { id: "matter:home/3", kind: "plug", has: [{ is: "onOff" }] });
    expect(unsaid.capabilities[0]).toMatchObject({ care: "once" });
    expect(unsaid.capabilities[0]?.careOff).toBeUndefined();
  });

  it("has what a sensor measures as a number in its unit, and what it watches as a yes or no", () => {
    const sensor = thingEntry(HOME, {
      ...{ id: "ha:home/9", kind: "sensor", room: "Garden" },
      has: [
        { part: "t", is: "temperature" },
        { part: "h", is: "humidity" },
        { part: "d", is: "door" },
        { part: "s", is: "of:soilMoisture", measure: { title: "Soil", unit: "%", digits: 1 } },
      ],
    });
    expect(sensor.capabilities).toEqual([
      { name: "temperature", sort: "read", type: "number", of: "temperatureC", part: "t", unit: "Cel", remembered: true },
      { name: "humidity", sort: "read", type: "number", of: "humidityPct", part: "h", unit: "%" },
      { name: "door", sort: "read", type: "boolean", of: "door", part: "d" },
      { name: "of:soilMoisture", sort: "read", type: "number", of: "soilMoisture", part: "s", title: "Soil", unit: "%", step: 0.1 },
    ]);
    expect(CatalogueEntrySchema.safeParse(sensor).success).toBe(true);
  });
});

describe("all that a home has", () => {
  const coach = { id: "shed", name: "Shed", room: "Kitchen", boards: [{ board: "coach", description: describedAs(COACH) }] };

  it("is its boards, its things, and those of its things that are one to say", () => {
    const things = [light("1", { name: "Ceiling" }), light("2", { name: "Ceiling" }), light("3", { has: [{ is: "onOff" }] })];
    const entries = catalogueOf({ home: { rooms: ROOMS, things }, devices: [coach] });
    expect(entries.map(({ id }) => id)).toEqual([
      "device:shed/coach",
      "matter:home/1",
      "matter:home/2",
      "matter:home/3",
      "group:r1/light",
      "group:r1/light/ceiling",
    ]);
    const [, , , , all, ceiling] = entries;
    // What one of them cannot do, they cannot do together.
    expect(all).toMatchObject({
      is: "group",
      room: "Kitchen",
      types: ["light"],
      members: ["matter:home/1", "matter:home/2", "matter:home/3"],
    });
    expect(all?.capabilities.map(({ name }) => name)).toEqual(["onOff"]);
    expect(ceiling).toMatchObject({ name: "Ceiling", members: ["matter:home/1", "matter:home/2"] });
    expect(ceiling?.capabilities.map(({ name }) => name)).toEqual(["onOff", "level"]);
    for (const entry of entries) expect(CatalogueEntrySchema.safeParse(entry).success, entry.id).toBe(true);
  });

  it("has no group of one, none of things that share nothing to set, and one where two would be the same", () => {
    const ids = (things: readonly HomeThing[]): readonly string[] =>
      catalogueOf({ home: { rooms: ROOMS, things }, devices: [] }).flatMap(({ id, is }) => (is === "group" ? [id] : []));
    expect(ids([light("1")])).toEqual([]);
    expect(ids([light("1", { has: [{ is: "power" }] }), light("2", { has: [{ is: "power" }] })])).toEqual([]);
    expect(ids([light("1", { name: "Ceiling" }), light("2", { name: "Ceiling" })])).toEqual(["group:r1/light"]);
    // A room that the home does not have groups nothing.
    expect(ids([light("1", { room: "Attic" }), light("2", { room: "Attic" })])).toEqual([]);
  });

  it("is as careful with a group as with the one of it that asks for most", () => {
    const plug = (id: string, holds: HomeThing["holds"]): HomeThing => ({
      id: `matter:home/${id}`,
      kind: "plug",
      room: "Kitchen",
      holds,
      has: [{ is: "onOff" }],
    });
    const [group] = catalogueOf({ home: { rooms: ROOMS, things: [plug("1", "lamp"), plug("2", "heater")] }, devices: [] }).filter(
      ({ is }) => is === "group",
    );
    expect(group?.capabilities).toEqual([
      { name: "onOff", sort: "set", type: "boolean", element: { cluster: 6, id: 0 }, care: "each", careOff: "free" },
    ]);
    // What a room's "off" leaves on holds nobody back from turning the room off; by a name of their own it is turned off too.
    const careOf = (things: readonly HomeThing[]) =>
      catalogueOf({ home: { rooms: ROOMS, things }, devices: [] }).flatMap(({ is, name, capabilities }) =>
        is === "group" ? [[name, capabilities[0]?.care, capabilities[0]?.careOff]] : [],
      );
    expect(careOf([plug("1", "lamp"), plug("2", "alwaysOn")])).toEqual([[undefined, "free", undefined]]);
    expect(careOf([plug("1", "alwaysOn"), plug("2", "alwaysOn")])).toEqual([[undefined, "free", undefined]]);
    const named = (id: string, holds: HomeThing["holds"]): HomeThing => ({ ...plug(id, holds), name: "desk" });
    expect(careOf([named("1", "lamp"), named("2", "alwaysOn"), plug("3", "lamp")])).toEqual([
      [undefined, "free", undefined],
      ["desk", "free", "each"],
    ]);
  });

  it("has what a strip of outlets can be set to once in a group, whichever of the group it is", () => {
    const strip: HomeThing = {
      ...{ id: "matter:home/1", kind: "plug", room: "Kitchen", holds: "heater" },
      has: [
        { part: "1", is: "onOff" },
        { part: "2", is: "onOff" },
      ],
    };
    const plug: HomeThing = { id: "matter:home/2", kind: "plug", room: "Kitchen", holds: "lamp", has: [{ is: "onOff" }] };
    for (const things of [
      [strip, plug],
      [plug, strip],
    ]) {
      const [group] = catalogueOf({ home: { rooms: ROOMS, things }, devices: [] }).filter(({ is }) => is === "group");
      expect(group?.capabilities).toEqual([
        { name: "onOff", sort: "set", type: "boolean", element: { cluster: 6, id: 0 }, care: "each", careOff: "free" },
      ]);
    }
  });

  it("has what a board watches under the name a person gave it, as what they said it is", () => {
    const probe = { id: "cellar", name: "Cellar probe", room: "Kitchen", boards: [{ board: null, description: describedAs(PROBE) }] };
    const hatch: HomeThing = { id: "device:cellar/hatch", kind: "sensor", room: "Garden", name: "Back window", has: [{ is: "window" }] };
    const entries = catalogueOf({ home: { rooms: ROOMS, things: [hatch] }, devices: [probe] });
    expect(entries.map(({ id }) => id)).toEqual(["device:cellar"]);
    expect(entries[0]?.capabilities.find(({ name }) => name === "hatch")).toMatchObject({
      ...{ type: "boolean", of: "window", room: "Garden", called: "Back window" },
    });
    expect(entries[0]?.capabilities.find(({ name }) => name === "sink")).toMatchObject({ of: "water" });
    expect(CatalogueEntrySchema.safeParse(entries[0]).success).toBe(true);
  });

  it("takes for a board's what is of its kind and in its unit, and not what other firmware measured under that name", () => {
    const sensor = (id: string, has: HomeThing["has"]): HomeThing => ({ id, kind: "sensor", room: "Garden", has });
    const light = (unit: string): HomeThing["has"] => [{ is: "of:illuminanceLux", measure: { title: "Light", unit, digits: 0 } }];
    const ids = (things: readonly HomeThing[]) => catalogueOf({ home: { rooms: ROOMS, things }, devices: [coach] }).map(({ id }) => id);
    expect(ids([sensor("device:shed/coach/light", light("lx"))])).toEqual(["device:shed/coach"]);
    // Another unit, or another kind, is what the board measured once.
    expect(ids([sensor("device:shed/coach/light", light("fc"))])).toEqual(["device:shed/coach", "device:shed/coach/light"]);
    expect(ids([sensor("device:shed/coach/temperature", [{ is: "humidity" }])])).toEqual([
      "device:shed/coach",
      "device:shed/coach/temperature",
    ]);
    // What goes by the board's own id would be taken for the board.
    expect(ids([sensor("device:shed/coach", [{ is: "temperature" }])])).toEqual(["device:shed/coach"]);
  });

  it("has what a board measures once: the board's, with where the home has it and whether it is remembered", () => {
    const placed: HomeThing = { id: "device:shed/coach/temperature", kind: "sensor", room: "Garden", has: [{ is: "temperature" }] };
    const stray: HomeThing = { id: "device:gone/soil", kind: "sensor", room: "Garden", has: [{ is: "of:soilMoisture" }] };
    const entries = catalogueOf({
      home: { rooms: ROOMS, things: [placed, stray], history: { kinds: ["temperature"] } },
      devices: [coach],
    });
    // One of a device that the catalogue was not given stays the home's own.
    expect(entries.map(({ id }) => id)).toEqual(["device:shed/coach", "device:gone/soil"]);
    const [board] = entries;
    expect(board?.capabilities.find(({ name }) => name === "temperature")).toMatchObject({ room: "Garden", remembered: true });
    expect(board?.capabilities.find(({ name }) => name === "humidity")?.room).toBeUndefined();
  });

  it("says which series the home keeps of what it remembers, and none of what it does not or of a counter", () => {
    const placed: HomeThing = { id: "device:shed/coach/temperature", kind: "sensor", room: "Garden", has: [{ is: "temperature" }] };
    const sensor: HomeThing = {
      ...{ id: "ha:home/9", kind: "sensor", room: "Garden" },
      has: [
        { part: "t", is: "temperature" },
        { part: "h", is: "humidity" },
      ],
    };
    const plug: HomeThing = {
      ...{ id: "matter:home/3", kind: "plug", room: "Kitchen", remember: "month" },
      has: [
        { part: "1", is: "onOff" },
        { part: "1", is: "power" },
        { part: "1", is: "energy" },
      ],
    };
    const things = [placed, sensor, plug];
    const entries = catalogueOf({ home: { rooms: ROOMS, things, history: { kinds: ["temperature"] } }, devices: [coach] });
    const series = (entry: string, name: string, part?: string) =>
      seriesOf(entries, things, { entry, sort: "read", name, ...(part === undefined ? {} : { part }) });
    // What a board measures is kept as the thing that the home placed of it.
    const [board] = entries;
    const ofBoard = (name: string) => {
      const capability = board?.capabilities.find((one) => one.name === name);
      return board === undefined || capability === undefined ? undefined : seriesOf(entries, things, refOf(board, capability));
    };
    expect(ofBoard("temperature")).toEqual({ sensor: "device:shed/coach/temperature", is: "temperature" });
    expect(board?.capabilities.some(({ name }) => name === "humidity")).toBe(true);
    expect(ofBoard("humidity")).toBeUndefined();
    expect(series("ha:home/9", "temperature", "t")).toEqual({ sensor: "ha:home/9/t", is: "temperature" });
    expect(series("ha:home/9", "humidity", "h")).toBeUndefined();
    expect(series("matter:home/3", "power", "1")).toEqual({ sensor: "matter:home/3/1", is: "power" });
    // What is kept of a counter is what was drawn while it went on: no course of its own figure.
    expect(series("matter:home/3", "energy", "1")).toBeUndefined();
    expect(seriesOf(entries, things, { entry: "matter:home/3", sort: "set", name: "onOff", part: "1" })).toBeUndefined();
    expect(series("matter:home/nowhere", "power")).toBeUndefined();
  });

  it("begins the last 24 hours with the ten minutes that leave those of now as their last, and says a kept figure in its unit", () => {
    const step = HOME_HISTORY_STEP_S * 1_000;
    const now = Date.parse("2026-06-01T12:34:56.000Z");
    const from = lastDayFrom(now);
    expect(from % step).toBe(0);
    expect(from + HOME_CHART_STEPS * step).toBe(Date.parse("2026-06-01T12:40:00.000Z"));
    expect(lastDayFrom(Date.parse("2026-06-01T12:40:00.000Z"))).toBe(from + step);
    // A reading is kept in tenths, and what a thing draws in milliwatts.
    expect(keptFigure("temperature", 214)).toBe(21.4);
    expect(keptFigure("power", 1_500)).toBe(1.5);
  });
});

describe("what of it is looked at", () => {
  const coach = { id: "shed", name: "Shed", room: "Kitchen", boards: [{ board: null, description: describedAs(COACH) }] };
  const placed: HomeThing = { id: "device:shed/temperature", kind: "sensor", room: "Garden", has: [{ is: "temperature" }] };
  const entries = catalogueOf({
    home: { rooms: ROOMS, things: [light("1"), light("2"), light("3", { room: "Garden" }), placed] },
    devices: [coach],
  });
  const seen = (look: Parameters<typeof lookedAt>[1]): readonly (readonly [string, readonly string[]])[] =>
    lookedAt(entries, look).map(({ id, capabilities }) => [id, capabilities.map(({ name }) => name)]);

  it("is all of it where nothing is asked for", () => {
    expect(lookedAt(entries, {})).toEqual(entries);
  });

  it("is a room: what stands in it without what it measures elsewhere, and what a board elsewhere measures in it", () => {
    expect(seen({ room: "Kitchen" })).toEqual([
      ["device:shed", ["humidity", "co2", "light", ...ITSELF, "measure_every", "measure_now"]],
      ["matter:home/1", ["onOff", "level"]],
      ["matter:home/2", ["onOff", "level"]],
      ["group:r1/light", ["onOff", "level"]],
    ]);
    expect(seen({ room: "Garden" })).toEqual([
      ["device:shed", ["temperature"]],
      ["matter:home/3", ["onOff", "level"]],
    ]);
    expect(seen({ room: "Attic" })).toEqual([]);
  });

  it("is one entry, or given capabilities with nothing else of their entries", () => {
    expect(seen({ entry: "matter:home/2" })).toEqual([["matter:home/2", ["onOff", "level"]]]);
    const refs = [
      { entry: "matter:home/1", sort: "set", name: "level" },
      { entry: "device:shed", sort: "do", name: "measure_now", part: "air" },
      { entry: "device:shed", sort: "read", name: "nothing" },
    ] as const;
    expect(seen({ refs })).toEqual([
      ["device:shed", ["measure_now"]],
      ["matter:home/1", ["level"]],
    ]);
    expect(seen({ refs, room: "Garden" })).toEqual([]);
    expect(seen({ refs, entry: "matter:home/1" })).toEqual([["matter:home/1", ["level"]]]);
  });

  it("is asked for in one form, and in no other", () => {
    const takes = (payload: unknown): boolean => CataloguePayloadSchema.safeParse(payload).success;
    expect(takes({ action: "look" })).toBe(true);
    expect(takes({ action: "look", room: "Kitchen", entry: "matter:home/1", refs: [...refs()] })).toBe(true);
    for (const payload of [
      {},
      { action: "see" },
      { action: "look", refs: [] },
      { action: "look", refs: [{ entry: "x", sort: "say", name: "y" }] },
      { action: "read" },
      { action: "read", refs: [] },
      { action: "day" },
      { action: "day", refs: [] },
      { action: "day", ref: refs()[0] },
      { action: "day", refs: Array.from({ length: 33 }, () => refs()[0]) },
      { action: "do", ref: refs()[0] },
      { action: "do", ref: refs()[0], value: null },
      { action: "do", refs: [...refs()], value: true },
    ])
      expect(takes(payload), JSON.stringify(payload)).toBe(false);
    expect(takes({ action: "read", refs: [...refs()] })).toBe(true);
    expect(takes({ action: "day", refs: [...refs()] })).toBe(true);
    for (const value of [true, 40, "pine", { hue: 120, saturation: 80 }])
      expect(takes({ action: "do", ref: refs()[0], value }), JSON.stringify(value)).toBe(true);
    expect(IPC_COMMANDS).toContain("catalogue");
    expect(UI_BRIDGE_COMMANDS).toContain("catalogue");
    // A member looks, and has what is theirs of it.
    expect(pageAccessLevel("catalogue", { action: "look" })).toBe("member");
    // What is read and set is held by the request that each asks of.
    expect(pageAccessLevel("catalogue", { action: "read" })).toBe("member");
    // A day tells nobody more than how it is now does: the same request decides who is told.
    expect(pageAccessLevel("catalogue", { action: "day" })).toBe("member");
    expect(pageAccessLevel("catalogue", { action: "do" })).toBe("member");
    expect(pageAccessLevel("catalogue", { action: "call" })).toBeUndefined();
  });
});

describe("a reference to a capability", () => {
  it("finds it again, and tells a setting from a reading of the same name", () => {
    const entry: CatalogueEntry = {
      ...{ id: "device:x", is: "device", types: [] },
      capabilities: [
        { name: "brightness", sort: "read", type: "number" },
        { name: "brightness", sort: "set", type: "integer", min: 0, max: 100 },
        { name: "onOff", sort: "set", type: "boolean", part: "left" },
        { name: "onOff", sort: "set", type: "boolean", part: "right" },
      ],
    };
    for (const one of entry.capabilities) expect(capabilityAt([entry], refOf(entry, one))).toBe(one);
    expect(capabilityAt([entry], { entry: "device:x", sort: "do", name: "brightness" })).toBeUndefined();
    expect(capabilityAt([entry], { entry: "device:y", sort: "set", name: "brightness" })).toBeUndefined();
    expect(new Set(entry.capabilities.map((one) => refKey(refOf(entry, one)))).size).toBe(4);
  });
});

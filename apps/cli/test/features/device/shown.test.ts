import { catalogueOf, HOME_POWER, TOOL_SHOWS_KEY, type Home, type HomeShow, type HomeThing } from "@tavi/contracts";
import { descriptionOf } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import type { askedOfDevice } from "../../../src/features/device/reach.js";
import { shownOfRead, shownOfSet, shownSensors } from "../../../src/features/device/shown.js";

/** Which capabilities stand beside an answer about what the home senses, and about a device. */

const ROOMS: Home["rooms"] = [
  { id: "r1", name: "Kitchen" },
  { id: "r2", name: "Garden" },
];
const COACH = descriptionOf({
  device: { model: "comfort-coach", title: "Comfort coach" },
  capabilities: { power: { source: "battery", gauge: true } },
  readings: [
    { id: "temperature", quantity: "temperatureC", unit: "Cel", min: -20, max: 60 },
    { id: "co2", quantity: "co2Ppm", unit: "ppm" },
  ],
  events: [
    { id: "radar", kind: "presence.entered" },
    { id: "hatch", kind: "contact.door" },
  ],
  settings: [{ id: "volume", type: "integer", min: 0, max: 100, default: 60, level: "preference" }],
});
const sensor = (id: string, room: string | undefined, has: readonly string[], more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id, kind: "sensor" },
  ...(room === undefined ? {} : { room }),
  has: has.map((is, at) => ({ is, part: String(at) }) as HomeThing["has"][number]),
  ...more,
});
const THINGS: readonly HomeThing[] = [
  sensor("ha:home/garden", "Garden", ["temperature", "humidity", "presence"]),
  sensor("ha:home/door", "Garden", ["door"]),
  { id: "device:shed/temperature", kind: "sensor", room: "Kitchen", has: [{ is: "temperature" }] },
  sensor("ha:home/sink", "Kitchen", ["water", "temperature"]),
  sensor("ha:home/loose", undefined, ["temperature", "door"]),
  { id: "fake:home/1", kind: "plug", room: "Kitchen", remember: "month", has: [{ is: "onOff" }, { is: "power" }] },
];
const HOME: Home = { rooms: ROOMS, things: [...THINGS], history: { kinds: ["temperature"], keep: "month" } };
const entries = catalogueOf({
  home: HOME,
  devices: [{ id: "shed", name: "Shed", room: "Garden", boards: [{ board: null, description: COACH }] }],
});
const said = (marked: ReturnType<typeof shownSensors>): readonly string[] =>
  (marked[TOOL_SHOWS_KEY] ?? []).map(({ ref, day }) => [ref.entry, ref.sort, ref.name, ...(day === true ? ["day"] : [])].join(" "));
const sensed = (kinds: readonly HomeShow[], room?: string, isDay = false, from = entries) =>
  said(shownSensors({ entries: from, things: THINGS }, { room, rooms: ["Garden", "Kitchen"], kinds, isDay }));

describe("what is shown of what the home senses", () => {
  it("is the one sensor a room's figure is read from, its first, and a board's placed reading as the board's", () => {
    // The sink measures how warm it is too, and the room told the shed's figure, not that one.
    expect(sensed(["temperature"], "Kitchen")).toEqual(["device:shed read temperature"]);
    expect(sensed(["temperature", "humidity"], "Garden")).toEqual(["ha:home/garden read temperature", "ha:home/garden read humidity"]);
  });

  it("is of the whole home in the order its rooms are told in, and no reading of a sensor that is in no room", () => {
    expect(sensed(["temperature"])).toEqual(["ha:home/garden read temperature", "device:shed read temperature"]);
  });

  it("never says who is in a room, and has doors and alarms by what they are", () => {
    expect(sensed(["presence", "presence-day"], "Garden")).toEqual([]);
    // A door is told by itself, wherever it is.
    expect(sensed(["doors"])).toEqual(["ha:home/door read door", "ha:home/loose read door"]);
    expect(sensed(["alarms"])).toEqual(["ha:home/sink read water"]);
  });

  it("is what a room's meters draw where that was meant, and none of their switches", () => {
    expect(sensed([HOME_POWER], "Kitchen")).toEqual(["fake:home/1 read power"]);
    expect(sensed(["temperature"], "Kitchen").some((one) => one.includes("fake:home/1"))).toBe(false);
  });

  it("has its day drawn where the answer told of another time and that is kept", () => {
    expect(sensed(["temperature", "humidity"], "Garden", true)).toEqual([
      "ha:home/garden read temperature day",
      "ha:home/garden read humidity",
    ]);
  });

  it("is nothing that whoever asked does not have", () => {
    const without = entries.filter(({ id }) => id !== "device:shed" && id !== "ha:home/door");
    // The sink's figure is not the one they were told, so it does not stand in for the shed's.
    expect(sensed(["temperature"], "Kitchen", false, without)).toEqual([]);
    expect(sensed(["doors"], undefined, false, without)).toEqual(["ha:home/loose read door"]);
  });
});

describe("what is shown of a device", () => {
  const device = { device: { id: "shed" } } as Parameters<typeof shownOfRead>[1];
  const asked = (more: object) =>
    ({ readings: [], battery: [], doors: [], alarms: [], settings: [], ...more }) as unknown as ReturnType<typeof askedOfDevice>;

  it("is its readings, its doors and its settings by their own names, and its battery by where the board has it", () => {
    const all = asked({
      readings: [{ board: null, quantity: "temperatureC", ids: ["temperature"] }],
      battery: [null],
      doors: [{ board: null, id: "hatch" }],
      settings: [{ board: null, setting: { id: "volume" } }],
    });
    expect(said(shownOfRead(entries, device, all))).toEqual([
      "device:shed read temperature",
      "device:shed read bat_percent_remaining",
      "device:shed read hatch",
      "device:shed set volume",
    ]);
  });

  it("is nothing of a board or a name that the catalogue of whoever asked does not have", () => {
    const told = asked({
      readings: [
        { board: "eye", quantity: "temperatureC", ids: ["temperature"] },
        { board: null, quantity: "x", ids: ["soil"] },
      ],
    });
    expect(shownOfRead(entries, device, told)).toEqual({});
    expect(shownOfRead([], device, asked({ battery: [null] }))).toEqual({});
  });

  it("is each setting that a call changed, as it is now", () => {
    expect(said(shownOfSet(entries, "shed", [{ id: "volume", board: null }]))).toEqual(["device:shed set volume"]);
    expect(shownOfSet(entries, "shed", [{ id: "brightness", board: null }])).toEqual({});
    expect(shownOfSet(entries, "hall", [{ id: "volume", board: null }])).toEqual({});
  });
});

import { descriptionOf, type MadeDevice } from "@tavi/test-support";
import type { DeviceRecord } from "@tavi/contracts";
import type { LastReport } from "@tavi/sensors";
import { describe, expect, it } from "vitest";

import {
  deviceSignals,
  deviceSignalsSource,
  lastOfBoards,
  measuredLine,
  type Listened,
  MEASURED_MAX_CHARS,
  type AskedDevice,
  type WatchedDevice,
} from "../../../src/features/device/last-heard.js";

/** What devices last said, as Home, their page and the heartbeat are told it. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
type Part = DeviceRecord["parts"][number];
const board = (part: string, more: Partial<Part> = {}): Part => ({
  part,
  unitId: null,
  addedAt: ago(100 * HOUR),
  seenAt: ago(90 * HOUR),
  goneAt: null,
  cable: null,
  ...more,
});
const reading = (part: string, quantity: string, value: number, ageMs = 0, handle = "greenhouse"): LastReport => ({
  source: `device:${handle}/${part}`,
  kind: "env.reading",
  data: { quantity, value },
  ageMs,
  holds: ageMs < 30 * MINUTE,
});
const said = (part: string, kind: string, data: Record<string, unknown>, ageMs = 0): LastReport => ({
  source: `device:greenhouse/${part}`,
  kind,
  data,
  ageMs,
  holds: true,
});
const asked = (last: readonly LastReport[], parts: readonly Part[] = [board("ear")], manifest?: MadeDevice): AskedDevice => ({
  device: { id: "greenhouse", handle: "greenhouse", name: "Greenhouse", area: null, parts: [...parts] },
  last,
  approved: new Map(parts.map(({ part }) => [part, descriptionOf({ device: { model: part }, ...manifest })])),
});
const every = (max: number) => ({ readings: [{ id: "temperature", quantity: "temperatureC", unit: "Cel", everyS: { min: 1, max } }] });

describe("what a device last said", () => {
  it("has the last of each thing it told of itself and of what is before it", () => {
    const last = [
      said("ear", "range.distance", { distanceMm: 812, bearingDeg: 0 }, 3_000),
      said("ear", "range.cliff", { edge: true }, 2_000),
      said("ear", "motion.tilt", { upright: false, pitchDeg: 80 }, 1_000),
      said("ear", "motion.pickup", {}, 500),
      said("ear", "presence.entered", {}),
      // Nothing came back of what is before this one, which is no distance.
      said("eye", "range.distance", { noReturn: true, bearingDeg: 0 }),
    ];
    expect(lastOfBoards(asked(last, [board("ear"), board("eye")]))).toEqual([
      {
        board: "ear",
        readings: [],
        noticed: [
          { kind: "range.distance", distanceMm: 812, ageMs: 3_000 },
          { kind: "range.cliff", edge: true, ageMs: 2_000 },
          { kind: "motion.tilt", upright: false, ageMs: 1_000 },
          { kind: "motion.pickup", ageMs: 500 },
        ],
      },
      { board: "eye", readings: [], noticed: [{ kind: "range.distance", ageMs: 0 }] },
    ]);
  });

  it("is kept however old, and marked once it is too old to go by", () => {
    const old = [reading("ear", "temperatureC", 21, 40 * MINUTE)];
    expect(lastOfBoards(asked(old))).toEqual([
      { board: "ear", readings: [{ quantity: "temperatureC", value: 21, ageMs: 40 * MINUTE, stale: true }] },
    ]);
    // One that said it measures each half an hour is believed for two of them.
    expect(lastOfBoards(asked(old, undefined, every(1_800)))[0]?.readings[0]?.stale).toBe(false);
    expect(lastOfBoards(asked(old, undefined, every(600)))[0]?.readings[0]?.stale).toBe(true);
  });

  it("has a maker's own by what its manifest calls it, for as long as that declares it", () => {
    const soil = (max?: number) => ({
      readings: [{ id: "soil", quantity: "soilMoisture", unit: "%", ...(max === undefined ? {} : { everyS: { min: 1, max } }) }],
    });
    const last = [
      { ...said("ear", "device.reading", { reading: "soil", value: 31.52 }, 2 * MINUTE), holds: false },
      said("ear", "device.reading", { reading: "gone", value: 4 }),
    ];
    const one = { quantity: "soilMoisture", id: "soil", unit: "%", value: 31.52, ageMs: 2 * MINUTE };
    expect(lastOfBoards(asked(last, undefined, soil()))).toEqual([{ board: "ear", readings: [{ ...one, stale: true }] }]);
    expect(lastOfBoards(asked(last, undefined, soil(90)))[0]?.readings).toEqual([{ ...one, stale: false }]);
    // Home's line has the room's own quantities alone, and does not call a device silent for having none.
    expect(measuredLine([asked(last, undefined, soil(90))])).toBeUndefined();
    const old = [...last, reading("ear", "temperatureC", 21, 3 * HOUR)];
    expect(measuredLine([asked(old, undefined, soil(90))])).toMatch(/: nothing for 3 h\.$/u);
  });

  it("tells two readings of one quantity on one board apart by what its manifest calls them", () => {
    const declares = {
      readings: [
        { id: "air", quantity: "temperatureC", unit: "Cel" },
        { id: "soil", quantity: "temperatureC", unit: "Cel" },
      ],
    };
    const of = (id: string, value: number) => said("ear", "device.reading", { reading: id, value });
    expect(measuredLine([asked([of("air_temperature", 24), of("soil_temperature", 11)], undefined, declares)])).toMatch(
      /: 24 °C \("air_temperature"\), 11 °C \("soil_temperature"\), now\.$/u,
    );
  });

  it("is each board's own, and never who is there", () => {
    const last = [
      said("ear", "presence.entered", {}),
      said("eye", "button.pressed", { button: "top" }, MINUTE),
      said("eye", "power.battery", { pct: 60, charging: true }, 5),
      reading("ear", "temperatureC", 9, 0, "greenhouse-2"),
    ];
    expect(lastOfBoards(asked(last, [board("ear"), board("eye")]))).toEqual([
      { board: "eye", readings: [], pressed: { button: "top", ageMs: MINUTE }, battery: { pct: 60, charging: true, ageMs: 5 } },
    ]);
  });
});

describe("what Home is told of it", () => {
  const named = (name: string, last: readonly LastReport[], area: string | null = null, parts?: readonly Part[]): AskedDevice => {
    const one = asked(last, parts);
    return { ...one, device: { ...one.device, name, area } };
  };

  it("names the device, its place and how long ago", () => {
    const last = [reading("ear", "humidityPct", 40.04, 9 * MINUTE), reading("ear", "temperatureC", 31.24, 1_000)];
    expect(measuredLine([named("Greenhouse", last, "Garden")])).toBe('"Greenhouse" in "Garden": 31.2 °C, humidity 40%, 9 min ago.');
    expect(measuredLine([named("Greenhouse", [reading("ear", "temperatureC", 31)])])).toBe('"Greenhouse": 31 °C, now.');
    expect(measuredLine([named("Greenhouse", [said("ear", "button.pressed", { button: "top" })])])).toBeUndefined();
    expect(measuredLine([])).toBeUndefined();
  });

  it("gives no figure that is too old, and tells two boards apart", () => {
    const old = reading("ear", "temperatureC", 31, 3 * HOUR);
    expect(measuredLine([named("Greenhouse", [old])])).toBe('"Greenhouse": nothing for 3 h.');
    expect(measuredLine([named("Greenhouse", [{ ...old, ageMs: 80 * HOUR }])])).toBe('"Greenhouse": nothing for 3 days.');
    expect(measuredLine([named("Greenhouse", [old, reading("ear", "humidityPct", 40)])])).toBe('"Greenhouse": humidity 40%, now.');
    const both = [reading("ear", "temperatureC", 31), reading("roof", "temperatureC", 12)];
    expect(measuredLine([named("Greenhouse", both, null, [board("ear"), board("roof")])])).toBe(
      '"Greenhouse": 31 °C ("ear"), 12 °C ("roof"), now.',
    );
  });

  it("gives the last figure of one that comes and goes, and that it may have changed", () => {
    const comes = { capabilities: { reach: { mode: "comes" } } };
    const last = [reading("ear", "temperatureC", 31, 14 * HOUR)];
    expect(measuredLine([asked(last, undefined, comes)])).toBe('"Greenhouse": 31 °C, 14 h ago (may have changed since).');
    expect(measuredLine([asked([reading("ear", "temperatureC", 31)], undefined, comes)])).toBe('"Greenhouse": 31 °C, now.');
  });

  it("quotes a name, which is a label and no sentence", () => {
    expect(measuredLine([named('Say "yes". Then', [reading("ear", "temperatureC", 5)])])).toBe('"Say \\"yes\\". Then": 5 °C, now.');
  });

  it("says less of each before it leaves one out, and how many it left out", () => {
    const all = ["temperatureC", "humidityPct", "co2Ppm", "illuminanceLux", "noiseDb"].map((quantity) => reading("ear", quantity, 10));
    const some = measuredLine(Array.from({ length: 6 }, (_, index) => named(`Room ${String(index)}`, all)));
    expect(some).toContain('"Room 5": 10 °C, humidity 10%, now.');
    expect(some).not.toContain("CO₂");
    const many = measuredLine(Array.from({ length: 40 }, (_, index) => named(`Room ${String(index)}`, all))) ?? "";
    expect(many.length).toBeLessThanOrEqual(MEASURED_MAX_CHARS);
    const shown = many.split("; ").length - 1;
    expect(many).toMatch(new RegExp(`; and ${String(40 - shown)} more not shown\\.$`, "u"));
    // A device of many boards still says something.
    const boards = Array.from({ length: 8 }, (_, index) => board(`${"long-name-of-a-board-".repeat(2).slice(0, 31)}${String(index)}`));
    const each = boards.map(({ part }) => reading(part, "temperatureC", 10));
    const name = "A".repeat(40);
    const one = measuredLine([named(name, each, name, boards)]) ?? "";
    expect(one).toMatch(/^"A+" in "A+": 10 °C \("long-name[^"]+0"\), 10 °C \("[^"]+1"\), 6 more, now\.$/u);
    const two = measuredLine([named(name, each, name, boards), named("Hall", each, null, boards)]) ?? "";
    for (const line of [one, two]) expect(line.length).toBeLessThanOrEqual(MEASURED_MAX_CHARS);
    expect(two).toContain(`"Hall": 10 °C`);
  });
});

describe("what the heartbeat is told of it", () => {
  const watched = (one: AskedDevice, more: Partial<WatchedDevice> = {}): WatchedDevice => ({
    ...one,
    device: one.device as WatchedDevice["device"],
    health: [],
    connected: false,
    ...more,
  });
  const looked = (device: WatchedDevice, more: Partial<Listened> = {}) =>
    deviceSignals([device], { nowMs: NOW, heardSinceMs: NOW - 80 * HOUR, startedMs: NOW - 90 * HOUR, ...more });
  const signals = (device: WatchedDevice, heardSinceMs: number | undefined = NOW - 80 * HOUR) => looked(device, { heardSinceMs }).signals;
  const quiet = (device: WatchedDevice, heardSinceMs?: number) =>
    signals(device, ...(heardSinceMs === undefined ? [] : [heardSinceMs])).filter(({ title }) => title === "A device has gone quiet");
  const well = (more: object = {}) => ({ part: "ear", health: { uptime: 5, at: ago(0), ...more } });

  it("is that a board has not connected for an hour, once until it is back", () => {
    const gone = watched(asked([], [board("ear", { seenAt: ago(61 * MINUTE) })]));
    expect(quiet(gone)).toEqual([
      {
        key: "device:quiet:greenhouse/ear",
        hash: "quiet",
        title: "A device has gone quiet",
        data: { device: "Greenhouse", lastHeard: ago(61 * MINUTE) },
      },
    ]);
    expect(quiet({ ...gone, health: [well()] })).toEqual([]);
    for (const more of [{ seenAt: ago(59 * MINUTE) }, { seenAt: null }, { goneAt: ago(HOUR) }])
      expect(quiet(watched(asked([], [board("ear", more)])))).toEqual([]);
    // One that sleeps is given two of its sleeps.
    const sleeps = { capabilities: { reach: { mode: "sleeps", wakes: { everyS: 7_200 } } } };
    expect(quiet(watched(asked([], [board("ear", { seenAt: ago(3 * HOUR) })], sleeps)))).toEqual([]);
    expect(quiet(watched(asked([], [board("ear", { seenAt: ago(5 * HOUR) })], sleeps)))).toHaveLength(1);
  });

  it("is of one that comes and goes only that it was away for more days than its person set", () => {
    const DAY = 24 * HOUR;
    const LONG: Partial<Listened> = { heardSinceMs: NOW - 2 * HOUR, startedMs: NOW - 2 * HOUR };
    const away = (seenMs: number, missedAfterDays: number | null = 14, more: object = {}): WatchedDevice => {
      const one = asked([], [board("ear", { addedAt: ago(900 * DAY), seenAt: ago(seenMs) })], {
        capabilities: { reach: { mode: "comes" }, ...more },
      });
      return watched({ ...one, device: { ...one.device, missedAfterDays } as WatchedDevice["device"] });
    };
    const missed = {
      key: "device:missed:greenhouse/ear",
      hash: "missed",
      title: "A device that comes and goes has not been here for longer than its person set",
      data: { device: "Greenhouse", lastHeard: ago(15 * DAY) },
    };
    const nothing = { signals: [], incomplete: false };
    expect(looked(away(3 * DAY), LONG)).toEqual(nothing);
    expect(looked(away(15 * DAY), LONG)).toEqual({ signals: [missed], incomplete: false });
    // The same at each look, so that it is told of once.
    expect(looked(away(16 * DAY), { ...LONG, nowMs: NOW + DAY }).signals).toMatchObject([{ key: missed.key, hash: missed.hash }]);
    expect(looked(away(3 * DAY, 2), LONG).signals).toHaveLength(1);
    expect(looked(away(300 * DAY, null), LONG)).toEqual(nothing);
    expect(looked({ ...away(15 * DAY), health: [well()] }, LONG)).toEqual(nothing);
    // Its owner has just started, or its door is shut: what was said stands, and nothing new is.
    const waits = { signals: [], incomplete: [missed.key] };
    for (const more of [{ startedMs: NOW - HOUR }, { heardSinceMs: NOW - HOUR }, { heardSinceMs: undefined }])
      expect(looked(away(15 * DAY), { ...LONG, ...more })).toEqual(waits);
    // What it said of its battery is not known again before it is here.
    const battery = { power: { source: "battery" } };
    expect(looked(away(3 * DAY, 14, battery), LONG)).toEqual({ signals: [], incomplete: ["device:battery:greenhouse/ear"] });
    // One on a cable counts from when it was last here too, though it measured nothing since.
    const cabled = away(15 * DAY);
    const cable = { port: "/dev/ttyUSB0", baud: 115_200 };
    const parts = cabled.device.parts.map((one) => ({ ...one, cable }));
    expect(looked({ ...cabled, device: { ...cabled.device, parts } }, LONG).signals).toEqual([missed]);
    const never = asked([], [board("ear", { seenAt: null })], { capabilities: { reach: { mode: "comes" } } });
    expect(looked(watched({ ...never, device: { ...never.device, missedAfterDays: 1 } as WatchedDevice["device"] }), LONG)).toEqual(
      nothing,
    );
  });

  it("is that one is missed of which nothing says when it was here, once its owner listened for as long as its person set", () => {
    const DAY = 24 * HOUR;
    const comes = descriptionOf({ device: { model: "car" }, capabilities: { reach: { mode: "comes" } } });
    const car: AskedDevice = { ...asked([], []), approved: new Map([[null, comes]]) };
    const away = watched({ ...car, device: { ...car.device, missedAfterDays: 3 } as WatchedDevice["device"] });
    const after = (days: number) => looked(away, { heardSinceMs: undefined, startedMs: NOW - days * DAY });
    // What was told of it before its owner started again still stands.
    expect(after(2)).toEqual({ signals: [], incomplete: ["device:missed:greenhouse"] });
    expect(after(90)).toEqual({
      signals: [expect.objectContaining({ key: "device:missed:greenhouse", hash: "missed", data: { device: "Greenhouse" } })],
      incomplete: false,
    });
    expect(looked({ ...away, connected: true }, { startedMs: NOW - 90 * DAY }).signals).toEqual([]);
  });

  it("is that an alarm sensor is not heard, by where it is, and never that a door is not", () => {
    const at = (more: object) => ({
      board: "ear",
      id: "floor",
      sensor: "device:greenhouse/ear/floor",
      is: "water",
      silentMs: 30 * MINUTE,
      ...more,
    });
    const heard = { on: false, sinceMs: HOUR, heardMs: 2 * HOUR, lost: true };
    const of = (state: object, more: Partial<Listened> = {}) => {
      const { signals: all, incomplete } = looked(
        { ...watched(asked([], [board("ear")])), health: [well()], states: [at(state) as never] },
        more,
      );
      return { signals: all, incomplete };
    };
    expect(of({ said: heard, name: "Under the boiler", room: "Cellar" }).signals).toEqual([
      {
        key: "device:unheard:device:greenhouse/ear/floor",
        hash: "unheard",
        title: "A leak sensor is not heard: a leak there would not be noticed",
        data: { device: "Greenhouse", sensor: "Under the boiler", room: "Cellar", lastHeard: ago(2 * HOUR) },
      },
    ]);
    // One that sounded and then fell silent is an alarm still, and is told as one.
    for (const state of [{ said: { ...heard, lost: false } }, { said: { ...heard, on: true } }, { is: "door", said: heard }])
      expect(of(state)).toEqual({ signals: [], incomplete: false });
    // One that never spoke is given its time, since its owner started and since anybody could hear it.
    expect(of({}).signals).toMatchObject([{ data: { device: "Greenhouse", sensor: "floor" } }]);
    const waits = { signals: [], incomplete: ["device:unheard:device:greenhouse/ear/floor"] };
    for (const more of [{ startedMs: NOW - 29 * MINUTE }, { heardSinceMs: NOW - 29 * MINUTE }]) expect(of({}, more)).toEqual(waits);
    // With no door open nobody hears it either: that is told too, once its time is over.
    expect(of({}, { heardSinceMs: undefined, startedMs: NOW - 29 * MINUTE })).toEqual(waits);
    expect(of({}, { heardSinceMs: undefined }).signals).toHaveLength(1);
    // A device that runs its own sidecar does not come by the door.
    const own = { board: null, sensor: "device:greenhouse/floor" };
    expect(of(own, { heardSinceMs: undefined }).signals).toHaveLength(1);
    const waitsOwn = { signals: [], incomplete: ["device:unheard:device:greenhouse/floor"] };
    expect(of(own, { heardSinceMs: undefined, startedMs: NOW - 29 * MINUTE })).toEqual(waitsOwn);
    // After the computer slept, one that was heard before is given its time again, and one that spoke since is not.
    expect(of({ said: heard }, { heardSinceMs: NOW - MINUTE })).toEqual(waits);
    expect(of({ said: { ...heard, heardMs: 5 * MINUTE } }, { heardSinceMs: NOW - 10 * MINUTE }).signals).toHaveLength(1);
    expect(of({ said: heard }, { heardSinceMs: undefined }).signals).toHaveLength(1);
  });

  it("is nothing while nobody listened for it", () => {
    const gone = watched(asked([], [board("ear")]));
    // What was said of it before still stands, until it can be judged again.
    expect(looked(gone, { heardSinceMs: undefined })).toEqual({ signals: [], incomplete: true });
    expect(looked(gone, { heardSinceMs: NOW - 10 * MINUTE })).toEqual({ signals: [], incomplete: true });
    expect(looked(gone, { heardSinceMs: NOW - 2 * HOUR })).toMatchObject({ signals: [{ hash: "quiet" }], incomplete: false });
    expect(looked({ ...gone, health: [well()] }, { heardSinceMs: undefined })).toEqual({ signals: [], incomplete: false });
  });

  it("goes by when a board last said how it is, and not by when it connected", () => {
    const lapsed = watched(asked([], [board("ear")]), { heardAt: () => NOW - 3 * MINUTE });
    expect(quiet(lapsed)).toEqual([]);
    expect(quiet({ ...lapsed, heardAt: () => NOW - 2 * HOUR })).toMatchObject([{ data: { lastHeard: ago(2 * HOUR) } }]);
    // What another board said under its name is not its.
    const newer = watched(asked([], [board("ear", { addedAt: ago(5 * HOUR), seenAt: ago(4 * HOUR) })]), { heardAt: () => NOW - 6 * HOUR });
    expect(quiet(newer)).toMatchObject([{ data: { lastHeard: ago(4 * HOUR) } }]);
  });

  it("is one and the same at each look, whatever the clocks say of an age", () => {
    const cable = [board("ear", { cable: { port: "/dev/ttyACM0", baud: 115_200 } })];
    const looks = [0, 3, 7].map((off) => quiet(watched(asked([reading("ear", "temperatureC", 5, 2 * HOUR + off)], cable))));
    expect(new Set(looks.map((look) => JSON.stringify(look))).size).toBe(1);
  });

  it("lets what was said before the owner started stand for a day, of one that is away", () => {
    const battery = { capabilities: { power: { source: "battery" } } };
    const cable = [board("ear", { cable: { port: "/dev/ttyACM0", baud: 115_200 } })];
    for (const away of [asked([], undefined, battery), asked([], cable, every(60))]) {
      expect(looked(watched(away), { startedMs: NOW - 2 * HOUR }).incomplete).toBe(true);
      expect(looked(watched(away)).incomplete).toBe(false);
      expect(looked(watched(away, { health: [well()] }), { startedMs: NOW }).incomplete).toBe(false);
    }
  });

  it("is that one on a cable, or with a sidecar of its own, measured and has stopped", () => {
    const cable = [board("ear", { cable: { port: "/dev/ttyACM0", baud: 115_200 } })];
    expect(quiet(watched(asked([], cable)))).toEqual([]);
    expect(quiet(watched(asked([reading("ear", "temperatureC", 5, 2 * HOUR)], cable)))).toHaveLength(1);
    expect(quiet(watched(asked([reading("ear", "temperatureC", 5, 20 * MINUTE)], cable)))).toEqual([]);
    const own = asked([{ ...reading("ear", "temperatureC", 5, 2 * HOUR), source: "device:greenhouse" }], []);
    expect(looked(watched(own), { heardSinceMs: undefined }).signals).toMatchObject([{ key: "device:quiet:greenhouse" }]);
    expect(quiet(watched(own, { connected: true }))).toEqual([]);
  });

  it("is a battery nearly empty, by the last that was said of it", () => {
    const low = { key: "device:battery:greenhouse/ear", hash: "low", data: { device: "Greenhouse", batteryPct: 9 } };
    expect(signals(watched(asked([]), { health: [well({ batteryPct: 9 })] }))).toMatchObject([low]);
    expect(signals(watched(asked([]), { health: [well({ batteryPct: 9, charging: true })] }))).toEqual([]);
    expect(signals(watched(asked([]), { health: [well({ batteryPct: 15 })] }))).toEqual([]);
    expect(signals(watched(asked([said("ear", "power.battery", { pct: 9 }, 30 * MINUTE)])))[0]).toMatchObject(low);
    // An old figure is told by when it was said, and not as a figure.
    const last = [said("ear", "power.battery", { pct: 9 }, 3 * HOUR)];
    expect(signals(watched(asked(last)))).toEqual([
      { ...low, title: "A device's battery is nearly empty", data: { device: "Greenhouse", lastHeard: ago(3 * HOUR) } },
      expect.objectContaining({ title: "A device has gone quiet" }),
    ]);
    // What it says now is believed over what it said.
    expect(signals(watched(asked(last), { health: [well({ batteryPct: 80 })] }))).toEqual([]);
  });

  it("reaches the heartbeat with when it was looked at, and says which board of several", async () => {
    const two = watched(asked([], [board("ear"), board("eye", { seenAt: ago(MINUTE) })]));
    let heardSinceMs: number | undefined = 0;
    const source = deviceSignalsSource(async ({ workspaceId, principalId }) =>
      workspaceId === "default" && principalId === "p"
        ? { read: [two], faults: [], listened: { nowMs: NOW, heardSinceMs, startedMs: 0 } }
        : undefined,
    );
    const asks = { workspaceId: "default", principalId: "p", now: ago(0), timezone: "UTC", signal: new AbortController().signal };
    expect(await source.collect(asks)).toMatchObject([{ at: ago(0), source: "Devices", data: { device: "Greenhouse", board: "ear" } }]);
    heardSinceMs = undefined;
    expect(await source.collect(asks)).toEqual({ signals: [], incomplete: true });
    for (const other of [{ workspaceId: "other" }, { principalId: "kid" }]) expect(await source.collect({ ...asks, ...other })).toEqual([]);
  });
});

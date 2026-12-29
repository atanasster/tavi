import {
  BOARD_SENSOR_SOURCE,
  boardSensorId,
  deviceKey,
  deviceOfSensor,
  HOME_ROOMS_MAX,
  HomeNameSchema,
  isSetFromAfar,
  HomeSensorsSchema,
  isOtherKind,
  HOME_OTHERS_MAX,
  HOME_OTHERS_SHOWN,
  homeShowOf,
  keyedError,
  manifestBodies,
  unitWords,
  type DeviceManifest,
  type DeviceReading,
  type DeviceRecord,
  type HardwareCorrected,
  type HardwareHome,
  type HardwarePayload,
  type HardwareReport,
  type HomeMeasure,
  type HomeReadingKind,
  type HomeSensors,
  showsInOrder,
  type HomeShow,
  type ManifestTool,
  type TaviError,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { serialLock, type SerialLock } from "@tavi/node-kit";

import { kindOfReading, measureOf } from "../sensor/boards.js";
import { comfortableIn, withoutEmpty } from "../sensor/home-rooms.js";
import type { DeviceCallEnd } from "./calls.js";
import { approvedOf, changedReadingsOf, changedToolsOf, offersOf } from "./declared.js";
import { nearestOf } from "./declared-settings.js";
import { callMsOf } from "./declared-tools.js";
import { REAL_DEVICE_TIME, type DeviceTime } from "./device-time.js";
import type { DeviceRegistry } from "./registry.js";
import type { DeviceSettings, StandingSetting } from "./settings.js";

/**
 * A device among the home's sensors, as a person has it from a page or a phone: which room its readings are of, what of them
 * is remembered, and one of them put right by a better thermometer. What it measures, which of its settings corrects that and
 * which tool measures it now is all as its manifest says: nothing here knows one device from another.
 */

export interface HomePartDependencies {
  readonly registry: Pick<DeviceRegistry, "get" | "list" | "manifests" | "show">;
  readonly settings: Pick<DeviceSettings, "standing" | "want">;
  /** The home as its people named it, and whether its sensors are read. */
  readonly home: () => Promise<{ readonly home: HomeSensors | undefined; readonly reads: boolean }>;
  /** Keeps what `edit` makes of it, however many change it at once, and takes that into force. */
  readonly changeHome: (edit: (home: HomeSensors) => HomeSensors) => Promise<void>;
  readonly call: (deviceId: string, board: string | null, tool: string, maxMs: number) => Promise<DeviceCallEnd>;
  /** What its boards said last. */
  readonly reports: (device: DeviceRecord) => Promise<readonly HardwareReport[]>;
  readonly now: () => string;
  readonly time?: Pick<DeviceTime, "setTimeout">;
}

type HomeAsked = Extract<HardwarePayload, { readonly action: "home" | "room" | "remember" | "screen" | "comfortable" }>;
type ReadingAsked = Pick<Extract<HardwarePayload, { readonly action: "measure" }>, "board" | "reading">;

const NOTHING: HomeSensors = { rooms: [], sensors: [] };

/** A reading that one of a device's boards declares, with the tool that measures it now. */
interface DeclaredReading {
  readonly board: string | null;
  readonly reading: NonNullable<DeviceManifest["readings"]>[number];
  readonly is: HomeReadingKind | undefined;
  readonly tool: { readonly name: ManifestTool["name"]; readonly maxMs: number } | undefined;
  /** Its new firmware, which nobody approved yet, measures something else by that name, or another way. */
  readonly held: boolean;
  /** It is the only one of its board with its quantity: a board may name that alone. */
  readonly alone: boolean;
}

async function readingsOf(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<readonly DeclaredReading[]> {
  const [approved, changed, changedTools] = await Promise.all([
    approvedOf(registry, device),
    changedReadingsOf(registry, device),
    changedToolsOf(registry, device),
  ]);
  const boards = device.parts.length === 0 ? [null] : device.parts.map(({ part }) => part);
  return boards.flatMap((board) => {
    const manifest = approved.get(board);
    if (manifest === undefined) return [];
    const bodies = manifestBodies(manifest);
    const tools = bodies.flatMap(({ tools: its = [] }) => its);
    const readings = bodies.flatMap(({ readings: its = [] }) => its);
    return readings.map((reading) => {
      const { id, quantity, refreshedBy } = reading;
      const tool = tools.find(({ name }) => name === refreshedBy);
      return {
        board,
        reading,
        is: kindOfReading(reading),
        tool: tool === undefined ? undefined : { name: tool.name, maxMs: callMsOf(tool, manifest) },
        held: changed.get(board)?.has(id) === true || (tool !== undefined && changedTools.get(board)?.has(tool.name) === true),
        alone: readings.filter((other) => other.quantity === quantity).length === 1,
      };
    });
  });
}

/** The tool that measures a reading of a device's now. */
export interface Refresher {
  readonly deviceId: string;
  readonly board: string | null;
  readonly tool: string;
  readonly maxMs: number;
}
/** What measures a sensor of the home now: none of one that is no device's here, whose reading names no tool, or whose new firmware nobody approved yet. */
export async function refresherOf(registry: Pick<DeviceRegistry, "get" | "manifests">, sensor: string): Promise<Refresher | undefined> {
  const deviceId = deviceOfSensor(sensor);
  const device = deviceId === undefined ? undefined : registry.get(deviceId);
  if (device === undefined) return undefined;
  const one = (await readingsOf(registry, device)).find(({ board, reading }) => boardSensorId(device.id, board, reading.id) === sensor);
  return one?.tool === undefined || one.held
    ? undefined
    : { deviceId: device.id, board: one.board, tool: one.tool.name, maxMs: one.tool.maxMs };
}

/** What in the home is one of its readings, and which kind. */
type Placed = { readonly sensor: string; readonly is: HomeReadingKind; readonly measure?: HomeMeasure };
/** Where in the home a reading is as what it is now: what other firmware measured by that name, or in another unit, is not that. */
const placeIn = (
  home: HomeSensors,
  { sensor, is, unit }: { readonly sensor: string; readonly is: HomeReadingKind; readonly unit: string },
) => home.sensors.find((other) => other.sensor === sensor && other.is === is && (!isOtherKind(is) || other.measure?.unit === unit));

/** `home` with those readings in `room`, or with null in none; every other sensor stays where it is, the device's own too. */
function putIn(
  home: HomeSensors,
  device: DeviceRecord,
  readings: readonly DeclaredReading[],
  room: string | null,
  one: boolean,
): HomeSensors {
  const all = readings.flatMap(({ board, reading, is }): Placed[] =>
    is === undefined
      ? []
      : [{ sensor: boardSensorId(device.id, board, reading.id), is, ...(isOtherKind(is) ? { measure: measureOf(reading) } : {}) }],
  );
  const placeOf = ({ sensor, is }: Placed) => home.sensors.find((other) => other.sensor === sensor && other.is === is);
  const reasons: TaviError[] = [];
  if (room === null) {
    const out = new Set(all.map(({ sensor }) => sensor));
    // With all of it goes also what it measured by firmware that is gone.
    const isOut = (sensor: string): boolean => out.has(sensor) || (!one && sensor.startsWith(`${BOARD_SENSOR_SOURCE}:${device.id}/`));
    return withoutEmpty({ ...home, sensors: home.sensors.filter(({ sensor }) => !isOut(sensor)) });
  }
  const said = room.trim();
  if (!HomeNameSchema.safeParse(said).success) throw keyedError("INVALID_INPUT", "error.home.badRoom");
  if (all.length === 0) throw keyedError("CONFLICT", "error.home.nothingToPlace", { id: device.id });
  // "balcony" is the "Balcony" there is, unless there are both.
  const there = home.rooms.find(({ name }) => name === said) ?? home.rooms.find(({ name }) => deviceKey(name) === deviceKey(said));
  const name = there?.name ?? said;
  // A room has one of each kind: of several, the one that is meant is the first that is in no room yet.
  const meant = one
    ? all
    : [...new Set(all.map(({ is }) => is))].flatMap((is) => {
        const its = all.filter((other) => other.is === is);
        const [first] = its;
        if (its.length === 1 && first !== undefined) return [first];
        if (its.some((other) => placeOf(other)?.room === name)) return [];
        const free = its.find((other) => placeOf(other) === undefined);
        return free === undefined ? [] : [free];
      });
  const isOut = (sensor: string): boolean => !meant.some((placed) => placed.sensor === sensor);
  /** Whether another sensor measures the same in that room. */
  const isTaken = (kind: HomeReadingKind): boolean =>
    home.sensors.some(({ sensor, is, room: its }) => is === kind && its === name && isOut(sensor));
  // A room has one of each kind, and of the kinds that only its description has the home takes so many, and each in one unit:
  // where the whole device is placed, the others are left out. One that has a room already stays in it.
  const taken = new Map(home.sensors.filter(({ sensor }) => isOut(sensor)).map(({ is, measure }) => [is, measure?.unit]));
  const fits = (placed: Placed): boolean => {
    const { sensor, is, measure } = placed;
    if (isTaken(is)) {
      reasons.push(keyedError("CONFLICT", "error.home.roomHas", { room: name }));
      return false;
    }
    if (!isOtherKind(is)) return true;
    if (taken.has(is) && taken.get(is) !== measure?.unit) {
      const reading = sensor.slice(sensor.lastIndexOf("/") + 1);
      reasons.push(keyedError("CONFLICT", "error.home.otherUnit", { id: device.id, reading }));
      return false;
    }
    if (!taken.has(is) && [...taken.keys()].filter(isOtherKind).length >= HOME_OTHERS_MAX) {
      reasons.push(keyedError("CONFLICT", "error.home.manyKinds", { most: String(HOME_OTHERS_MAX) }));
      return false;
    }
    taken.set(is, measure?.unit);
    return true;
  };
  // What has a place keeps it before anything new takes one.
  const fitting = new Set(
    meant.toSorted((left, right) => Number(placeOf(right) !== undefined) - Number(placeOf(left) !== undefined)).filter(fits),
  );
  const mine = meant.filter((placed) => fitting.has(placed));
  const [reason] = reasons;
  if (reason !== undefined && mine.length === 0) throw reason;
  const moved = new Map(mine.map((placed) => [placed.sensor, placed]));
  const next = withoutEmpty({
    ...home,
    rooms: there === undefined ? [...home.rooms, { name }] : home.rooms,
    // In its place in the list, and with what else a person said of it.
    sensors: [
      ...home.sensors.flatMap((other) => {
        const placed = moved.get(other.sensor);
        // What it measured by other firmware is not measured any more.
        return placed === undefined ? [other] : placed.is === other.is ? [{ ...other, ...placed, room: name }] : [];
      }),
      ...mine.filter((placed) => placeOf(placed) === undefined).map((placed) => ({ ...placed, room: name })),
    ],
  });
  if (!HomeSensorsSchema.safeParse(next).success) throw keyedError("CONFLICT", "error.home.full", { most: String(HOME_ROOMS_MAX) });
  return next;
}

/** `home` once `asked` is done. */
function edited(home: HomeSensors, device: DeviceRecord, readings: readonly DeclaredReading[], asked: HomeAsked): HomeSensors {
  switch (asked.action) {
    case "home":
    case "screen":
      return home;
    case "room":
      return putIn(home, device, readings, asked.room, asked.reading !== undefined);
    case "remember": {
      const { history: before, ...rest } = home;
      const { on = [], off = [], keep = before?.keep ?? "month" } = asked;
      const kinds = [...new Set([...(before?.kinds ?? []), ...on])].filter((kind) => !off.includes(kind));
      return kinds.length === 0 ? rest : { ...rest, history: { kinds, keep } };
    }
    case "comfortable": {
      const { room } = asked;
      const its = room === undefined ? home : home.rooms.find(({ name }) => name === room);
      if (its === undefined) throw keyedError("NOT_FOUND", "error.home.notInRoom", { room: room ?? "" });
      const { comfortable: before } = its;
      const of = <Range>(range: Range | null | undefined, was: Range | undefined): Range | undefined =>
        range === undefined ? was : (range ?? undefined);
      const comfortable = definedOnly({
        temperature: of(asked.temperature, before?.temperature),
        humidity: of(asked.humidity, before?.humidity),
      });
      if (room === undefined && asked.outside !== undefined) throw keyedError("INVALID_INPUT", "error.home.outsideOfRoom");
      const isRange = [asked.temperature, asked.humidity].some((range) => range !== undefined && range !== null);
      return comfortableIn(home, room, { comfortable, outside: asked.outside, isRange });
    }
  }
}

export interface HomePart {
  /** What a device is in the home, once what was asked is done. */
  readonly home: (device: DeviceRecord, asked: HomeAsked) => Promise<Omit<HardwareHome, "device">>;
  /** Has it measure now, and answers what that reading is. */
  readonly measure: (device: DeviceRecord, asked: ReadingAsked) => Promise<number>;
  /** Puts a reading right by `shows`, what it truly is now, or with null as its maker has it. */
  readonly correct: (
    device: DeviceRecord,
    asked: ReadingAsked & { readonly shows: number | null },
  ) => Promise<Pick<HardwareCorrected, "correction" | "measured" | "waits">>;
}

/** How long a reading that was measured may take to be here once its board said that it is done, and how often it is looked for. */
const COMES_MS = 2_000;
const LOOK_MS = 100;
/**
 * How old may be what a board says again once it was asked to measure: a sensor that warmed itself rests for some seconds,
 * and has what it measured before that.
 */
const HELD_MS = 30_000;
/** Whether it was measured, or said again by a board that rests, since `asked`. */
const isSince = ({ at, saidAt = at }: HardwareReport["readings"][number], asked: number): boolean =>
  Date.parse(at) >= asked || (Date.parse(saidAt) >= asked && Date.parse(saidAt) - Date.parse(at) <= HELD_MS);
/** When a report was taken is told by its age, by two clocks: it may seem so much older than it is. */
const CLOCKS_DIFFER_MS = 5;
/** How often it is measured anew where its correction became another meanwhile. */
const CORRECT_TRIES = 2;

/** The setting that corrects a reading, where it is a number. */
type Correcting = StandingSetting & { readonly setting: { readonly type: "integer" | "number" } };
const isCorrecting = (one: StandingSetting | undefined): one is Correcting =>
  one !== undefined && (one.setting.type === "integer" || one.setting.type === "number");

export function homePart({
  registry,
  settings,
  home,
  changeHome,
  call,
  reports,
  now,
  time = REAL_DEVICE_TIME,
}: HomePartDependencies): HomePart {
  const pause = async (ms: number): Promise<void> => await new Promise((resolve) => void time.setTimeout(() => resolve(), ms));
  const declared = async (device: DeviceRecord, { board, reading: id }: ReadingAsked): Promise<DeclaredReading> => {
    const [one, another] = (await readingsOf(registry, device)).filter(
      ({ reading, board: its }) => reading.id === id && (board === undefined || its === board),
    );
    if (one === undefined) throw keyedError("NOT_FOUND", "error.rules.noReading", { id: device.id, reading: id });
    if (another !== undefined) throw keyedError("INVALID_INPUT", "error.home.whichBoard", { id: device.id, reading: id });
    return one;
  };
  /** The last the device said of a reading: by its name, or by its quantity alone where no other of that board has it. */
  const lastOf = async (device: DeviceRecord, { board, reading: { id, quantity }, alone: is }: DeclaredReading) =>
    (await reports(device))
      .filter((report) => report.board === board)
      .flatMap(({ readings }) => readings)
      .filter((one) => (one.id === undefined ? is && one.quantity === quantity : one.id === id))
      .toSorted((one, other) => Date.parse(other.at) - Date.parse(one.at))[0];
  const measured = async (device: DeviceRecord, one: DeclaredReading, since?: string): Promise<number> => {
    const named = { id: device.id, reading: one.reading.id };
    if (one.held) throw keyedError("CONFLICT", "error.home.newFirmware", named);
    if (one.tool === undefined) {
      const before = await lastOf(device, one);
      // It cannot be asked to: what it said last is what it shows.
      if (before === undefined || before.stale) throw keyedError("UNAVAILABLE", "error.home.notMeasured", named);
      // From before what is in force now, it has the correction before that in it.
      if (since !== undefined && Date.parse(before.at) < Date.parse(since)) throw keyedError("UNAVAILABLE", "error.home.notSince", named);
      return before.value;
    }
    const asked = Date.parse(now());
    const end = await call(device.id, one.board, one.tool.name, one.tool.maxMs);
    if (end.how === "away") throw keyedError("UNAVAILABLE", "error.home.away", { id: device.id });
    if (end.how !== "ended" || end.outcome !== "done") throw keyedError("UNAVAILABLE", "error.home.notMeasured", named);
    for (let waited = 0; ; waited += LOOK_MS) {
      const last = await lastOf(device, one);
      if (last !== undefined && isSince(last, asked - CLOCKS_DIFFER_MS)) return last.value;
      if (waited >= COMES_MS) throw keyedError("UNAVAILABLE", "error.home.notMeasured", named);
      await pause(LOOK_MS);
    }
  };

  /** What corrects `one`, as it stands now, where somebody may set it from here. */
  const correcting = async (device: DeviceRecord, { board, reading }: DeclaredReading): Promise<Correcting> => {
    const one = (await settings.standing(device)).find(({ board: its, setting }) => its === board && setting.id === reading.correctedBy);
    if (!isCorrecting(one)) throw keyedError("CONFLICT", "error.home.notCorrected", { id: device.id, reading: reading.id });
    const named = { id: device.id, setting: one.setting.id };
    // Before it measures for nothing.
    if (!isSetFromAfar(one.level)) throw keyedError("NOT_AUTHORIZED", "error.settings.atTheDevice", named);
    if (one.held) throw keyedError("CONFLICT", "error.settings.held", named);
    return one;
  };
  const setTo = async (
    device: DeviceRecord,
    { board, reading }: DeclaredReading,
    { setting }: Correcting,
    value: number,
  ): Promise<Pick<HardwareCorrected, "correction" | "waits">> => {
    const [end] = await settings.want(device, [{ board, id: setting.id, value }]);
    if (end?.how !== "said") return { correction: value, waits: true };
    if (end.status === "refused") throw keyedError("CONFLICT", "error.home.refused", { id: device.id, reading: reading.id });
    // One that it holds to less says what it made of it.
    return { correction: typeof end.value === "number" ? end.value : value, ...(end.status === "pending" ? { waits: true } : {}) };
  };
  /** One correction of a device is over before the next is measured, which else would add to what it does not know of. */
  const locks = new Map<string, SerialLock>();
  const alone = async <T>({ id }: DeviceRecord, work: () => Promise<T>): Promise<T> => {
    const lock = locks.get(id) ?? serialLock();
    locks.set(id, lock);
    return await lock(work);
  };
  const correct = async (device: DeviceRecord, one: DeclaredReading, shows: number) => {
    const named = { id: device.id, reading: one.reading.id };
    for (let tries = 1; ; tries += 1) {
      const { record } = await correcting(device, one);
      // What is in force, and not what it has yet to take.
      const inForce = record?.said?.value;
      if (typeof inForce !== "number") throw keyedError("UNAVAILABLE", "error.home.away", { id: device.id });
      const value = await measured(device, one, record?.said?.at);
      const after = await correcting(device, one);
      if (after.record?.said?.value !== inForce || after.record.said.n !== record?.said?.n) {
        // Somebody set it while it was measured: nobody knows which of the two is in the reading.
        if (tries < CORRECT_TRIES) continue;
        throw keyedError("UNAVAILABLE", "error.home.notMeasured", named);
      }
      const { setting } = after;
      const wanted = inForce + shows - value;
      const slack = (setting.step ?? 0) / 2;
      if (wanted < setting.min - slack || wanted > setting.max + slack) {
        const unit = unitWords(one.reading.unit);
        const said = (end: number): string => (unit === undefined ? String(end) : `${String(end)}\u00a0${unit}`);
        throw keyedError("INVALID_INPUT", "error.home.tooFar", { ...named, min: said(setting.min), max: said(setting.max) });
      }
      return { ...(await setTo(device, one, after, nearestOf(setting, wanted))), measured: value };
    }
  };

  return {
    home: async (device, asked) => {
      const readings = await readingsOf(registry, device);
      const meant =
        asked.action === "room" && asked.reading !== undefined ? [await declared(device, { ...asked, reading: asked.reading })] : readings;
      if (asked.action === "screen") {
        const kinds = asked.kinds ?? [...new Set(readings.flatMap(({ is }): HomeShow[] => (is === undefined ? [] : [is])))];
        const { home: now = NOTHING } = await home();
        // Only now: what it shows is written whole, and another may have changed it meanwhile.
        const screen = registry.get(asked.screen);
        if (screen === undefined) throw keyedError("NOT_FOUND", "error.hardware.unknown", { id: asked.screen });
        // One that nothing in the home measures any more keeps no place from one that something does.
        const isThere = (kind: HomeShow): boolean => !isOtherKind(kind) || now.sensors.some(({ is }) => is === kind);
        const always = asked.on && asked.asked !== true;
        // Whether somebody was in says also who is in now: without that it goes too.
        const isMeant = (kind: HomeShow): boolean =>
          kinds.includes(kind) || (!always && kind === "presence-day" && kinds.includes("presence"));
        const others = screen.shows.filter((kind) => !isMeant(kind) && isThere(kind));
        const shownAsked = screen.showsAsked.filter((kind) => isThere(kind) && (asked.asked !== false || !isMeant(kind)));
        // As many of its own as there is room for beside what the screen has already, always or when it is asked.
        const shown = new Set([...others, ...shownAsked].filter(isOtherKind));
        const taken = kinds.filter((kind) => {
          if (!isOtherKind(kind) || shown.has(kind)) return true;
          if (shown.size >= HOME_OTHERS_SHOWN) return false;
          shown.add(kind);
          return true;
        });
        if (asked.on && taken.length === 0 && kinds.length > 0)
          throw keyedError("CONFLICT", "error.home.screenFull", { name: screen.name, most: String(HOME_OTHERS_SHOWN) });
        // Those that it shows only when it is asked stay so where they are turned off, but where those are meant too.
        await registry.show(screen.id, {
          always: always ? [...others, ...taken] : others,
          asked: asked.on && !always ? [...shownAsked, ...taken] : shownAsked,
        });
      } else if (asked.action !== "home") await changeHome((before) => edited(before, device, meant, asked));
      const standing = (await settings.standing(device)).filter((one) => isCorrecting(one) && !one.held && isSetFromAfar(one.level));
      const { home: its = NOTHING, reads } = await home();
      const shows = await Promise.all(
        registry.list().map(async (one) => (offersOf(one, await approvedOf(registry, one)).includes("shows") ? [one] : [])),
      );
      return {
        readings: readings.map(({ board, reading, is, tool, held }): DeviceReading => {
          const { id, quantity, title, unit, everyS, correctedBy } = reading;
          const sensor = boardSensorId(device.id, board, id);
          return {
            ...{ board, id, quantity, unit },
            ...definedOnly({
              title,
              is,
              room: is === undefined ? undefined : placeIn(its, { sensor, is, unit })?.room,
              every: everyS?.setting,
              correctedBy: !held && standing.some((one) => one.board === board && one.setting.id === correctedBy) ? correctedBy : undefined,
              measureMs: held ? undefined : tool?.maxMs,
            }),
          };
        }),
        rooms: its.rooms.map(({ name }) => name),
        ...definedOnly({ history: its.history }),
        comfortable: its.comfortable ?? {},
        otherwise: its.rooms.flatMap(({ name, comfortable, outside }) =>
          comfortable === undefined && outside === undefined ? [] : [{ room: name, ...definedOnly({ comfortable, outside }) }],
        ),
        screens: shows.flat().map(({ id, name, shows: always, showsAsked }) => ({ id, name, shows: always, asked: showsAsked })),
        has: showsInOrder(its.sensors.flatMap(({ is }) => (is === "presence" ? [is, "presence-day"] : [homeShowOf(is)]))).map((kind) => ({
          kind,
          ...definedOnly({ title: its.sensors.find((one) => one.is === kind)?.measure?.title }),
        })),
        reads,
      };
    },
    measure: async (device, asked) => await measured(device, await declared(device, asked)),
    correct: async (device, asked) =>
      await alone(device, async () => {
        const one = await declared(device, asked);
        if (asked.shows !== null) return await correct(device, one, asked.shows);
        const its = await correcting(device, one);
        const { setting } = its;
        return await setTo(device, one, its, typeof setting.default === "number" ? setting.default : nearestOf(setting, 0));
      }),
  };
}

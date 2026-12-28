import {
  BOARD_SENSOR_SOURCE,
  boardSensorId,
  deviceKey,
  HOME_ROOMS_MAX,
  HomeNameSchema,
  homeReadingOf,
  isSetFromAfar,
  HomeSensorsSchema,
  isRoomQuantity,
  isRoomUnit,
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
  type HomeReadingKind,
  type HomeSensors,
  type HomeShow,
  type ManifestTool,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { serialLock, type SerialLock } from "@tavi/node-kit";

import { withoutEmpty } from "../sensor/home.js";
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
      const { id, quantity, unit, refreshedBy } = reading;
      const tool = tools.find(({ name }) => name === refreshedBy);
      return {
        board,
        reading,
        is: isRoomQuantity(quantity) && isRoomUnit(quantity, unit) ? homeReadingOf(quantity) : undefined,
        tool: tool === undefined ? undefined : { name: tool.name, maxMs: callMsOf(tool, manifest) },
        held: changed.get(board)?.has(id) === true || (tool !== undefined && changedTools.get(board)?.has(tool.name) === true),
        alone: readings.filter((other) => other.quantity === quantity).length === 1,
      };
    });
  });
}

/** What in the home is one of its readings, and which kind. */
type Placed = { readonly sensor: string; readonly is: HomeReadingKind };

/** `home` with those readings in `room`, or with null in none; every other sensor stays where it is, the device's own too. */
function putIn(
  home: HomeSensors,
  device: DeviceRecord,
  readings: readonly DeclaredReading[],
  room: string | null,
  one: boolean,
): HomeSensors {
  const all = readings.flatMap(({ board, reading, is }): Placed[] =>
    is === undefined ? [] : [{ sensor: boardSensorId(device.id, board, reading.id), is }],
  );
  const placeOf = ({ sensor, is }: Placed) => home.sensors.find((other) => other.sensor === sensor && other.is === is);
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
  const mine = one
    ? all
    : [...new Set(all.map(({ is }) => is))].flatMap((is) => {
        const its = all.filter((other) => other.is === is);
        const [first] = its;
        if (its.length === 1 && first !== undefined) return [first];
        if (its.some((other) => placeOf(other)?.room === name)) return [];
        const free = its.find((other) => placeOf(other) === undefined);
        return free === undefined ? [] : [free];
      });
  const moved = new Set(mine.map(({ sensor }) => sensor));
  const others = home.sensors.filter(({ sensor }) => !moved.has(sensor));
  if (mine.some(({ is }) => others.some((other) => other.is === is && other.room === name)))
    throw keyedError("CONFLICT", "error.home.roomHas", { room: name });
  const next = withoutEmpty({
    ...home,
    rooms: there === undefined ? [...home.rooms, { name }] : home.rooms,
    // In its place in the list, and with what else a person said of it.
    sensors: [
      ...home.sensors.map((other) => (moved.has(other.sensor) ? { ...other, room: name } : other)),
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
      const { comfortable: before, ...rest } = home;
      const of = <Range>(range: Range | null | undefined, was: Range | undefined): Range | undefined =>
        range === undefined ? was : (range ?? undefined);
      const comfortable = definedOnly({
        temperature: of(asked.temperature, before?.temperature),
        humidity: of(asked.humidity, before?.humidity),
      });
      return Object.keys(comfortable).length === 0 ? rest : { ...rest, comfortable };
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
      if (last !== undefined && Date.parse(last.at) >= asked - CLOCKS_DIFFER_MS) return last.value;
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
        const screen = registry.get(asked.screen);
        if (screen === undefined) throw keyedError("NOT_FOUND", "error.hardware.unknown", { id: asked.screen });
        const kinds: readonly HomeShow[] = readings.flatMap(({ is }) => (is === undefined ? [] : [is]));
        const others = screen.shows.filter((kind) => !kinds.includes(kind));
        // Those that it shows only when it is asked stay so where they are turned off.
        await registry.show(screen.id, { always: asked.on ? [...others, ...kinds] : others });
      } else if (asked.action !== "home") await changeHome((before) => edited(before, device, meant, asked));
      const standing = (await settings.standing(device)).filter((one) => isCorrecting(one) && !one.held && isSetFromAfar(one.level));
      const { home: its = NOTHING, reads } = await home();
      const shows = await Promise.all(
        registry.list().map(async (one) => (offersOf(one, await approvedOf(registry, one)).includes("shows") ? [one] : [])),
      );
      return {
        readings: readings.map(({ board, reading, is, tool, held }): DeviceReading => {
          const { id, quantity, unit, everyS, correctedBy } = reading;
          const sensor = boardSensorId(device.id, board, id);
          return {
            ...{ board, id, quantity, unit },
            ...definedOnly({
              is,
              room: its.sensors.find((one) => one.sensor === sensor)?.room,
              every: everyS?.setting,
              correctedBy: !held && standing.some((one) => one.board === board && one.setting.id === correctedBy) ? correctedBy : undefined,
              measureMs: held ? undefined : tool?.maxMs,
            }),
          };
        }),
        rooms: its.rooms.map(({ name }) => name),
        ...definedOnly({ history: its.history }),
        comfortable: its.comfortable ?? {},
        screens: shows.flat().map(({ id, name, shows: always, showsAsked }) => ({ id, name, shows: always, asked: showsAsked })),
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

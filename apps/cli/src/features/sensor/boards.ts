import { isDeepStrictEqual } from "node:util";

import {
  BOARD_SENSOR_SOURCE,
  EXTERNAL_SAFETY_PER_HOUR,
  boardSensorId,
  homeFactOf,
  homeKindOf,
  homeSensorsOf,
  homeStatesOf,
  deviceOfSensor,
  isOtherKind,
  isReadingKind,
  isRoomQuantity,
  isRoomUnit,
  manifestBodies,
  type DeviceHomeSensor,
  type DeviceManifest,
  type DevicePayload,
  type HomeAlarmKind,
  type HomeMeasure,
  type HomeReadingKind,
  type HomeSensorFact,
  type HomeSensors,
  type HomeSensorSign,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import type { HomeLedger } from "@tavi/sensors";

import type { StandingSetting } from "../device/settings.js";
import { hourly } from "./hourly.js";

/**
 * The sensors of the devices served by name, as sensors of the home (`sensor.home`): a person gives one its room as they do
 * a home system's, and from then on it is shown, remembered and told as any other is. What a sensor is comes from the
 * manifest they approved, and nothing here knows of one device or another. How a door, an alarm and somebody's presence are
 * is kept also of one with no room: a leak is one wherever it is.
 */

type Reading = NonNullable<DeviceManifest["readings"]>[number];
type Report = Pick<Extract<DevicePayload, { readonly action: "sensor" }>, "kind" | "data" | "ageMs"> & {
  /** Its person had it sense nothing for now: who is there is not told on. */
  readonly paused?: boolean;
  /** When it came, on the monotonic clock; now by default. */
  readonly cameMs?: number;
};

const readingsOf = (manifest: DeviceManifest): readonly Reading[] => manifestBodies(manifest).flatMap(({ readings = [] }) => readings);

/** Which kind of the home's a reading is, whatever it measures: none where it is in another unit than its quantity is kept in. */
export const kindOfReading = ({ quantity, unit }: Pick<Reading, "quantity" | "unit">): HomeReadingKind | undefined =>
  isRoomQuantity(quantity) && !isRoomUnit(quantity, unit) ? undefined : homeKindOf(quantity);

/** Of a range so many parts are told apart, where its maker says nothing of how fine it is. */
const PARTS = 1_000;
/** How a reading of a kind that Tavi has no word for is said, by its description. */
export function measureOf({ title, unit, step, min, max }: Reading): HomeMeasure {
  const least = step ?? (min === undefined || max === undefined ? 0.1 : Math.max(0, max - min) / PARTS);
  // Of a step that is no whole power of ten, as fine as it takes to say it: 0.25 is in hundredths.
  const digits = [0, 1, 2].find((by) => {
    const whole = least * 10 ** by;
    return step === undefined ? whole >= 1 : Math.abs(whole - Math.round(whole)) < 1e-6 && whole >= 1;
  });
  return { ...definedOnly({ title }), unit, digits: digits ?? 3 };
}

/** The reading of `manifest` that a report is of: by its name, or, from a board that says only the quantity, the first of that. */
function reportedReading(manifest: DeviceManifest, { kind, data = {} }: Report): Reading | undefined {
  const readings = readingsOf(manifest);
  if (kind === "device.reading") return readings.find(({ id }) => id === data["reading"]);
  return kind === "env.reading" ? readings.find(({ quantity }) => quantity === data["quantity"]) : undefined;
}

/** How long it may be before a reading comes again: as its setting is now, else the longest its manifest says. */
function everyMsOf({ everyS }: Reading, board: string | null, settings: readonly StandingSetting[]): number | undefined {
  if (everyS === undefined) return undefined;
  const standing = settings.find((one) => one.board === board && one.setting.id === everyS.setting);
  const now = standing?.record?.said?.value ?? standing?.setting.default;
  return 1_000 * (typeof now === "number" ? Math.min(everyS.max, Math.max(everyS.min, now)) : everyS.max);
}

/** The board that `sensor`, as the home names it, is of: null for a device that is one thing. */
const boardOf = (sensor: string): string | null => {
  const [, first = null, reading] = sensor.split("/");
  return reading === undefined ? null : first;
};
/** The sensors of the home that are `deviceId`'s. */
const placedOf = (home: HomeSensors | undefined, deviceId: string): readonly string[] =>
  homeSensorsOf(home, BOARD_SENSOR_SOURCE)
    .map((path) => `${BOARD_SENSOR_SOURCE}:${path}`)
    .filter((sensor) => deviceOfSensor(sensor) === deviceId);

/** What a person approved of a device's boards, by their names, and what each of its settings is now. */
export interface KnownBoards {
  readonly approved: ReadonlyMap<string | null, DeviceManifest>;
  readonly settings: readonly StandingSetting[];
  /** Of each board whose next manifest waits, its sensors that watch something else in it. */
  readonly changedStates?: ReadonlyMap<string | null, ReadonlySet<string>>;
}

/** A sensor of a device's that says a state, as the home has it. */
interface BoardState extends DeviceHomeSensor {
  readonly board: string | null;
  readonly sensor: string;
}
/** All of those that a person approved of `deviceId`. */
export const statesOf = (deviceId: string, { approved }: Pick<KnownBoards, "approved">): readonly BoardState[] =>
  [...approved].flatMap(([board, manifest]) =>
    homeStatesOf(manifest).map((one) => ({ ...one, board, sensor: boardSensorId(deviceId, board, one.id) })),
  );

const factOf = (is: BoardState["is"], on: boolean): HomeSensorFact => {
  const fact = homeFactOf(is);
  if (fact === "contact") return { is: fact, open: on };
  return is === "presence" ? { is, there: on } : { is: is as HomeAlarmKind, on };
};
/** Whether a report is one of those: what it says, and of which of its board's sensors. */
function saidState({ kind, data = {} }: Report): { readonly id?: string; readonly on: boolean } | undefined {
  if (kind === "device.state") {
    const { state, on } = data;
    return typeof state === "string" && typeof on === "boolean" ? { id: state, on } : undefined;
  }
  return kind === "presence.entered" || kind === "presence.left" ? { on: kind === "presence.entered" } : undefined;
}
/** Which sensor of `board` said a state, and what. */
export function stateSaid(
  states: readonly BoardState[],
  board: string | null,
  report: Report,
): { readonly state: BoardState; readonly fact: HomeSensorFact } | undefined {
  const said = saidState(report);
  // Who came and who left is said by the one sensor that has no silence of its own.
  const state = states.find((one) => one.board === board && (said?.id === undefined ? one.silence === undefined : one.id === said.id));
  return said === undefined || state === undefined ? undefined : { state, fact: factOf(state.is, said.on) };
}

/** What a report that was taken says of a sensor of the home: undefined where it is none that a person placed as what it is. */
export function signOfBoard(
  home: HomeSensors | undefined,
  { deviceId, board, approved, settings }: KnownBoards & { readonly deviceId: string; readonly board: string | null },
  report: Report,
): HomeSensorSign | undefined {
  const manifest = approved.get(board);
  const reading = manifest === undefined ? undefined : reportedReading(manifest, report);
  const value = report.data?.["value"];
  if (reading === undefined || typeof value !== "number") return undefined;
  const is = kindOfReading(reading);
  const sensor = boardSensorId(deviceId, board, reading.id);
  const placed = home?.sensors.find((one) => one.sensor === sensor && one.is === is);
  // Newer firmware may measure something else under the name, or in another unit: then what it was placed as is not heard any more.
  if (is === undefined || placed === undefined || (isOtherKind(is) && placed.measure?.unit !== reading.unit)) return undefined;
  return { sensor, fact: { is, value }, ageMs: report.ageMs ?? 0, ...definedOnly({ everyMs: everyMsOf(reading, board, settings) }) };
}

/** `home` with what `deviceId`'s readings are called and how fine they are as its description has it now; the same one where nothing is another. */
export function renewed(home: HomeSensors, deviceId: string, approved: KnownBoards["approved"]): HomeSensors {
  const now = new Map(
    [...approved].flatMap(([board, manifest]) =>
      readingsOf(manifest).map((reading) => [boardSensorId(deviceId, board, reading.id), reading] as const),
    ),
  );
  let isOther = false;
  const sensors = home.sensors.map((one) => {
    const reading = now.get(one.sensor);
    // In another unit it is another reading, and is given its place anew.
    if (reading === undefined || !isOtherKind(one.is) || kindOfReading(reading) !== one.is || one.measure?.unit !== reading.unit)
      return one;
    const measure = measureOf(reading);
    if (isDeepStrictEqual(measure, one.measure)) return one;
    isOther = true;
    return { ...one, measure };
  });
  return isOther ? { ...home, sensors } : home;
}

export interface BoardSensorsDependencies {
  /** The home as its person named it; undefined while its sensors are not read. */
  readonly home: () => HomeSensors | undefined;
  /** Undefined of a device that was taken out. */
  readonly known: (deviceId: string) => Promise<KnownBoards | undefined>;
  readonly ledger: () => Promise<Pick<HomeLedger, "heard" | "down" | "silent" | "silentAfter" | "forget" | "now" | "of" | "expect">>;
  /** It has a door, an alarm or presence of a device's, heard or waited for. */
  readonly onState: () => void;
  readonly monotonicMs: () => number;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** What the home is told of the boards. Each is told in the order it came in, beside whatever the device is answered. */
export interface BoardSensors {
  /**
   * A report of `board`, null for a device that is one thing, that was believed. Answers whether an alarm began to sound
   * by it that somebody is to be told of at once: of no more than so many in an hour, though each is shown.
   */
  readonly reported: (deviceId: string, board: string | null, report: Report) => Promise<boolean>;
  /** The boards of the device that are connected now, with nothing for the device itself: the others are away. */
  readonly connected: (deviceId: string, here: readonly (string | undefined)[]) => Promise<void>;
  /** A setting of `board` may be another now, and how often it measures with it. */
  readonly set: (deviceId: string, board: string | null) => Promise<void>;
  /**
   * What the device is by what a person approved of it, as the owner starts and whenever that may be another now or it was
   * taken out: its doors and alarms are waited for, and what it says of a sensor that watches something else is not that
   * one's, nor what a board said that another took the place of, one of `replaced`.
   */
  readonly described: (deviceId: string, replaced?: readonly string[]) => Promise<boolean>;
}

export function boardSensors({ home, known, ledger, onState, monotonicMs, warn }: BoardSensorsDependencies): BoardSensors {
  /** The last that is being told of each device: a reading that is looked up must not come after the board that went away since. */
  const telling = new Map<string, Promise<void>>();
  /** By sensor and kind: one that is wet and dry in turns takes no look from the smoke alarm. */
  const letsAlarm = new Map<string, (nowMs: number) => boolean>();
  /** Which boards of each device were there when that was last said, and when it was. */
  const lastHere = new Map<string, { readonly atMs: number; readonly here: readonly (string | undefined)[] }>();
  /** The devices whose doors, alarms or presence it knows of. */
  const said = new Set<string>();
  /** Whether it was told of any, or is about to be. */
  const saysStates = (deviceId: string): boolean => said.has(deviceId) || telling.has(deviceId);
  /** False, and said in the log, where that could not be told. */
  const inOrder = async (deviceId: string, tell: () => Promise<void>): Promise<boolean> => {
    let isTold = true;
    const told = (telling.get(deviceId) ?? Promise.resolve()).then(tell).catch((error: unknown) => {
      isTold = false;
      warn("a device's readings could not be told to the home", { device: deviceId, error: errorMessage(error) });
    });
    telling.set(deviceId, told);
    await told;
    if (telling.get(deviceId) === told) telling.delete(deviceId);
    return isTold;
  };
  return {
    reported: async (deviceId, board, report) => {
      const isState = saidState(report) !== undefined;
      if (!isState && ((report.kind !== "device.reading" && report.kind !== "env.reading") || placedOf(home(), deviceId).length === 0))
        return false;
      const cameMs = report.cameMs ?? monotonicMs();
      let begins = false;
      await inOrder(deviceId, async () => {
        const boards = await known(deviceId);
        if (boards === undefined) return;
        const state = isState ? stateSaid(statesOf(deviceId, boards), board, report) : undefined;
        // Taken before its board named firmware that makes something else of the sensor, which it is not to be told as.
        if (state !== undefined && boards.changedStates?.get(board)?.has(state.state.id) === true) return;
        const sign: HomeSensorSign | undefined =
          state === undefined
            ? signOfBoard(home(), { ...boards, deviceId, board }, report)
            : { sensor: state.state.sensor, fact: state.fact, ageMs: report.ageMs ?? 0 };
        if (sign === undefined) return;
        const { heard, down, now, silent, silentAfter } = await ledger();
        if (state?.state.is === "presence" && report.paused === true) {
          // Nor is the last that was told so any more.
          silent([sign.sensor]);
          return;
        }
        if (state !== undefined) {
          said.add(deviceId);
          silentAfter(sign.sensor, state.state.silence);
        }
        const { sensor, fact } = sign;
        const sounds = (): boolean => {
          const is = fact === undefined || !("on" in fact) ? undefined : now(sensor, fact.is)?.fact;
          return is !== undefined && "on" in is && is.on;
        };
        const sounded = sounds();
        heard({ ...sign, ageMs: (sign.ageMs ?? 0) + monotonicMs() - cameMs });
        if (!sounded && fact !== undefined && sounds()) {
          const alarm = `${sensor} ${fact.is}`;
          const lets = letsAlarm.get(alarm) ?? hourly(EXTERNAL_SAFETY_PER_HOUR);
          letsAlarm.set(alarm, lets);
          begins = lets(monotonicMs());
        }
        if (state !== undefined) onState();
        // Its board went away while the report was being answered, or before the door had it taken: that it was heard does not bring it back.
        const last = lastHere.get(deviceId);
        if (last !== undefined && last.atMs >= cameMs - (report.ageMs ?? 0) && !last.here.includes(board ?? undefined)) down([sign.sensor]);
      });
      return begins;
    },
    connected: async (deviceId, here) => {
      lastHere.set(deviceId, { atMs: monotonicMs(), here });
      if (!saysStates(deviceId) && placedOf(home(), deviceId).length === 0) return;
      await inOrder(deviceId, async () => {
        const { heard, down, of } = await ledger();
        const placed = placedOf(home(), deviceId);
        const told = of(BOARD_SENSOR_SOURCE).filter(({ sensor }) => deviceOfSensor(sensor) === deviceId);
        const isHere = (sensor: string): boolean => here.includes(boardOf(sensor) ?? undefined);
        down([...new Set([...placed, ...told.map(({ sensor }) => sensor)])].filter((sensor) => !isHere(sensor)));
        // A board that is back says nothing yet of what it measures. Of a door or an alarm only that sensor's own word counts: it may be broken.
        for (const { sensor, is } of home()?.sensors ?? [])
          if (isReadingKind(is) && placed.includes(sensor) && isHere(sensor)) heard({ sensor });
      });
    },
    set: async (deviceId, board) => {
      if (placedOf(home(), deviceId).length === 0) return;
      await inOrder(deviceId, async () => {
        const [boards, { heard }] = await Promise.all([known(deviceId), ledger()]);
        const manifest = boards?.approved.get(board);
        if (boards === undefined || manifest === undefined) return;
        const placed = new Set(placedOf(home(), deviceId));
        for (const reading of readingsOf(manifest)) {
          const sensor = boardSensorId(deviceId, board, reading.id);
          if (reading.everyS?.setting !== undefined && placed.has(sensor))
            heard({ sensor, ...definedOnly({ everyMs: everyMsOf(reading, board, boards.settings) }) });
        }
      });
    },
    described: async (deviceId, replaced = []) => {
      return await inOrder(deviceId, async () => {
        const boards = await known(deviceId);
        const states = boards === undefined ? [] : statesOf(deviceId, boards);
        if (states.length === 0 && !said.has(deviceId)) return;
        const { expect, forget, silent } = await ledger();
        const its = new Set(states.map(({ sensor, is }) => `${sensor} ${homeFactOf(is)}`));
        forget((sensor, is) => deviceOfSensor(sensor) === deviceId && !isReadingKind(is) && !its.has(`${sensor} ${is}`));
        for (const alarm of letsAlarm.keys())
          if (deviceOfSensor(alarm.split(" ")[0] ?? "") === deviceId && !its.has(alarm)) letsAlarm.delete(alarm);
        expect(
          states.flatMap(({ sensor, is }) =>
            is === "presence" ? [] : [{ sensor, is: is === "door" || is === "window" ? "contact" : is }],
          ),
        );
        if (states.length === 0) said.delete(deviceId);
        else {
          said.add(deviceId);
          onState();
        }
        if (boards === undefined) lastHere.delete(deviceId);
        // An alarm that sounds stays one while a person has not said yes to what its sensor is from now on, and until the new board speaks.
        const isOther = ({ board, id }: BoardState): boolean =>
          (board !== null && replaced.includes(board)) || boards?.changedStates?.get(board)?.has(id) === true;
        silent(states.filter(isOther).map(({ sensor }) => sensor));
      });
    },
  };
}

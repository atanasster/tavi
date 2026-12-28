import { isDeepStrictEqual } from "node:util";

import {
  BOARD_SENSOR_SOURCE,
  boardSensorId,
  homeKindOf,
  homeSensorsOf,
  isOtherKind,
  isRoomQuantity,
  isRoomUnit,
  manifestBodies,
  type DeviceManifest,
  type DevicePayload,
  type HomeMeasure,
  type HomeReadingKind,
  type HomeSensors,
  type HomeSensorSign,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import type { HomeLedger } from "@tavi/sensors";

import type { StandingSetting } from "../device/settings.js";

/**
 * The readings of the devices served by name, as sensors of the home (`sensor.home`): a person gives one its room as they do
 * a home system's, and from then on it is shown, remembered and told as any other is. What a reading is comes from the
 * manifest they approved, and nothing here knows of one device or another.
 */

type Reading = NonNullable<DeviceManifest["readings"]>[number];
type Report = Pick<Extract<DevicePayload, { readonly action: "sensor" }>, "kind" | "data" | "ageMs">;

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

/** The sensors of the home that are `deviceId`'s readings, each with the board that measures it. */
const placedOf = (home: HomeSensors | undefined, deviceId: string): readonly { readonly sensor: string; readonly board: string | null }[] =>
  homeSensorsOf(home, BOARD_SENSOR_SOURCE).flatMap((path) => {
    const [device, first, reading] = path.split("/");
    if (device !== deviceId || first === undefined) return [];
    return [{ sensor: `${BOARD_SENSOR_SOURCE}:${path}`, board: reading === undefined ? null : first }];
  });

/** What a person approved of a device's boards, by their names, and what each of its settings is now. */
export interface KnownBoards {
  readonly approved: ReadonlyMap<string | null, DeviceManifest>;
  readonly settings: readonly StandingSetting[];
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
  readonly ledger: () => Promise<Pick<HomeLedger, "heard" | "down">>;
  readonly monotonicMs: () => number;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** What the home is told of the boards. Each is told in the order it came in, beside whatever the device is answered. */
export interface BoardSensors {
  /** A report of `board`, null for a device that is one thing, that was believed. */
  readonly reported: (deviceId: string, board: string | null, report: Report) => Promise<void>;
  /** The boards of the device that are connected now, with nothing for the device itself: the others are away. */
  readonly connected: (deviceId: string, here: readonly (string | undefined)[]) => Promise<void>;
  /** A setting of `board` may be another now, and how often it measures with it. */
  readonly set: (deviceId: string, board: string | null) => Promise<void>;
}

export function boardSensors({ home, known, ledger, monotonicMs, warn }: BoardSensorsDependencies): BoardSensors {
  /** The last that is being told of each device: a reading that is looked up must not come after the board that went away since. */
  const telling = new Map<string, Promise<void>>();
  const inOrder = async (deviceId: string, tell: () => Promise<void>): Promise<void> => {
    if (placedOf(home(), deviceId).length === 0) return;
    const told = (telling.get(deviceId) ?? Promise.resolve())
      .then(tell)
      .catch((error: unknown) =>
        warn("a device's readings could not be told to the home", { device: deviceId, error: errorMessage(error) }),
      );
    telling.set(deviceId, told);
    await told;
    if (telling.get(deviceId) === told) telling.delete(deviceId);
  };
  return {
    reported: async (deviceId, board, report) => {
      if (report.kind !== "device.reading" && report.kind !== "env.reading") return;
      const cameMs = monotonicMs();
      await inOrder(deviceId, async () => {
        const [boards, { heard }] = await Promise.all([known(deviceId), ledger()]);
        const sign = boards === undefined ? undefined : signOfBoard(home(), { ...boards, deviceId, board }, report);
        if (sign !== undefined) heard({ ...sign, ageMs: (sign.ageMs ?? 0) + monotonicMs() - cameMs });
      });
    },
    connected: async (deviceId, here) =>
      await inOrder(deviceId, async () => {
        const { heard, down } = await ledger();
        const placed = placedOf(home(), deviceId);
        const isHere = ({ board }: { readonly board: string | null }): boolean => here.includes(board ?? undefined);
        down(placed.filter((one) => !isHere(one)).map(({ sensor }) => sensor));
        // A board that is back says nothing yet of what it measures.
        for (const { sensor } of placed.filter(isHere)) heard({ sensor });
      }),
    set: async (deviceId, board) =>
      await inOrder(deviceId, async () => {
        const [boards, { heard }] = await Promise.all([known(deviceId), ledger()]);
        const manifest = boards?.approved.get(board);
        if (boards === undefined || manifest === undefined) return;
        const placed = new Set(placedOf(home(), deviceId).map(({ sensor }) => sensor));
        for (const reading of readingsOf(manifest)) {
          const sensor = boardSensorId(deviceId, board, reading.id);
          if (reading.everyS?.setting !== undefined && placed.has(sensor))
            heard({ sensor, ...definedOnly({ everyMs: everyMsOf(reading, board, boards.settings) }) });
        }
      }),
  };
}

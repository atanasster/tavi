import {
  BATTERY_LOW_PCT,
  comesAndGoes,
  HARDWARE_NOTICED_KINDS,
  makersFigure,
  manifestBodies,
  type DeviceManifest,
  type DeviceRecord,
  type ENV_QUANTITIES,
  type HardwareReport,
  type HomeAlarmKind,
  type HeartbeatSignal,
  type HeartbeatSignalBatch,
  type HeartbeatSignalSource,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { LastReport } from "@tavi/sensors";

import type { BoardHealth } from "../door/owner.js";
import { isAlarmSensor, type StateNow } from "../sensor/states.js";
import type { CatalogsOf } from "./catalogs.js";
import type { DeviceFaultsNow } from "./faults.js";
import { faultSignals, type FaultsHeard } from "./faults-told.js";
import type { StandingSetting } from "./settings.js";

/**
 * What the devices served by name last measured, and how long ago: for the device's page, for Home, and for the
 * heartbeat, which is told of one that went quiet. Who is there is told to none of them. A device's name and place are
 * the household's words for it, and a board's may be its own: each is quoted. Of what its maker wrote come from here the ids,
 * the quantities and the units of the readings a person approved, none of which has a space in it.
 */

/** Who a report of device `handle` is from, when `part` of it made it. */
export const sourceOf = (handle: string, part: string | undefined): string => `device:${handle}${part === undefined ? "" : `/${part}`}`;

/** A device that is asked after. */
export interface AskedDevice {
  readonly device: Pick<DeviceRecord, "id" | "handle" | "name" | "area" | "parts">;
  /** The last its sources said (`WorldState.last`). */
  readonly last: readonly LastReport[];
  /** What was approved of each of its boards, or of the whole. */
  readonly approved: ReadonlyMap<string | null, DeviceManifest>;
  /** What the lists of each of its boards hold now. */
  readonly catalogs?: CatalogsOf;
}

export interface LastReading {
  readonly quantity: string;
  /** What its manifest calls it, of one that was sent by that, with the unit it gives. */
  readonly id?: string;
  readonly unit?: string;
  readonly value: number;
  readonly ageMs: number;
  /** How long ago the device said it, where that is known. */
  readonly saidMs?: number | undefined;
  /** It is older than such a reading holds, and than two of the longest waits its device declared between them. */
  readonly stale: boolean;
}

type Noticed = Omit<NonNullable<HardwareReport["noticed"]>[number], "at"> & { readonly ageMs: number };

/** What one board last said, or a device that is one thing. */
export interface LastOfBoard {
  readonly board: string | null;
  readonly readings: readonly LastReading[];
  readonly noticed?: readonly Noticed[];
  readonly pressed?: { readonly button: string; readonly ageMs: number };
  readonly battery?: { readonly pct: number; readonly charging?: boolean; readonly ageMs: number };
}

const declaredIn = (manifest: DeviceManifest | undefined) =>
  (manifest === undefined ? [] : manifestBodies(manifest)).flatMap(({ readings = [] }) => readings);

/** The longest a device said it lets pass between two reports of what `reading` is one of. */
function longestWaitMs(manifest: DeviceManifest | undefined, { id, quantity }: Pick<LastReading, "id" | "quantity">): number {
  const waits = declaredIn(manifest).flatMap((reading) =>
    (id === undefined ? reading.quantity === quantity : reading.id === id) && reading.everyS !== undefined ? [reading.everyS.max] : [],
  );
  return Math.max(0, ...waits) * 1_000;
}

/** The reading a report is, if it is one: of a room's quantity, or of the maker's own that is still declared. */
function readingOf(
  manifest: DeviceManifest | undefined,
  { kind, data }: LastReport,
): Omit<LastReading, "ageMs" | "saidMs" | "stale"> | undefined {
  const { value } = data;
  if (typeof value !== "number") return undefined;
  if (kind === "env.reading") return typeof data["quantity"] === "string" ? { quantity: data["quantity"], value } : undefined;
  if (kind !== "device.reading") return undefined;
  const declared = declaredIn(manifest).find(({ id }) => id === data["reading"]);
  return declared === undefined ? undefined : { quantity: declared.quantity, id: declared.id, unit: declared.unit, value };
}

const newest = <T extends { readonly ageMs: number }>(all: readonly T[]): T | undefined =>
  all.toSorted((one, other) => one.ageMs - other.ageMs)[0];

/** What `board` of a device said; of one that is one thing, whatever sensor of its own it names. */
export const saidBy = ({ device: { handle }, last }: Pick<AskedDevice, "device" | "last">, board: string | null): readonly LastReport[] => {
  const source = sourceOf(handle, board ?? undefined);
  return last.filter((report) => report.source === source || (board === null && report.source.startsWith(`${source}/`)));
};

/** What each board of a device last said, those that said nothing left out. */
export function lastOfBoards({ device, last, approved }: AskedDevice): readonly LastOfBoard[] {
  const boards = device.parts.length === 0 ? [null] : device.parts.map(({ part }) => part);
  return boards.flatMap((board): LastOfBoard[] => {
    const said = saidBy({ device, last }, board);
    const manifest = approved.get(board);
    const readings = said.flatMap((report): LastReading[] => {
      const reading = readingOf(manifest, report);
      const { ageMs, saidMs, holds } = report;
      return reading === undefined
        ? []
        : [{ ...reading, ageMs, ...definedOnly({ saidMs }), stale: !holds && ageMs > 2 * longestWaitMs(manifest, reading) }];
    });
    const pressed = newest(
      said.flatMap(({ kind, data: { button }, ageMs }) =>
        kind === "button.pressed" && typeof button === "string" ? [{ button, ageMs }] : [],
      ),
    );
    const battery = newest(
      said.flatMap(({ kind, data: { pct, charging }, ageMs }) =>
        kind === "power.battery" && typeof pct === "number" ? [{ pct, ...(typeof charging === "boolean" ? { charging } : {}), ageMs }] : [],
      ),
    );
    const noticed = HARDWARE_NOTICED_KINDS.flatMap((kind) => {
      const last = newest(said.filter((report) => report.kind === kind));
      if (last === undefined) return [];
      const { distanceMm, edge, upright } = last.data;
      return [
        {
          kind,
          ...(typeof distanceMm === "number" ? { distanceMm } : {}),
          ...(typeof edge === "boolean" ? { edge } : {}),
          ...(typeof upright === "boolean" ? { upright } : {}),
          ageMs: last.ageMs,
        },
      ];
    });
    return readings.length === 0 && noticed.length === 0 && pressed === undefined && battery === undefined
      ? []
      : [{ board, readings, ...(noticed.length === 0 ? {} : { noticed }), ...definedOnly({ pressed, battery }) }];
  });
}

/** The longest that Home is told of all the devices together, in characters: some eighty tokens of English. */
export const MEASURED_MAX_CHARS = 320;

/** Each quantity as a figure is written: what comes before it, and its unit. The one asked after most first. */
const FIGURES: Readonly<Record<string, readonly [says: string, unit: string]>> = {
  temperatureC: ["", " °C"],
  humidityPct: ["humidity ", "%"],
  co2Ppm: ["CO₂ ", " ppm"],
  illuminanceLux: ["light ", " lx"],
  airQualityIndex: ["air quality index ", ""],
  noiseDb: ["noise ", " dB"],
  pressureHpa: ["pressure ", " hPa"],
} satisfies Record<(typeof ENV_QUANTITIES)[number], readonly [string, string]>;
const ORDER = Object.keys(FIGURES);
/** Where a reading stands among them; a maker's own after them all. */
const placeIn = ({ quantity }: Pick<LastReading, "quantity">): number => {
  const at = ORDER.indexOf(quantity);
  return at === -1 ? ORDER.length : at;
};
const rounded = (value: number): number => Math.round(value * 10) / 10;

/** A figure as a model is given it: no finer than anybody says one, with its unit; of a maker's own, with the unit it declared. */
export function figureOf({ quantity, value, unit: declared }: Pick<LastReading, "quantity" | "value" | "unit">): {
  readonly value: number;
  readonly unit?: string;
} {
  const known = FIGURES[quantity];
  if (known === undefined) return makersFigure(value, declared);
  const unit = known[1].trim();
  return { value: rounded(value), ...(unit === "" ? {} : { unit }) };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** How long that is, in the largest unit that says it. */
function lengthOf(ms: number): string {
  if (ms < HOUR_MS) return `${String(Math.max(1, Math.round(ms / MINUTE_MS)))} min`;
  if (ms < 48 * HOUR_MS) return `${String(Math.round(ms / HOUR_MS))} h`;
  return `${String(Math.round(ms / (24 * HOUR_MS)))} days`;
}
export const agoOf = (ms: number): string => (ms < MINUTE_MS ? "now" : `${lengthOf(ms)} ago`);

/**
 * One device in the line: at most `most` of its quantities and `figuresMax` figures, how old the oldest of them is, and none
 * too old to go by, but of a board that comes and goes, whose last figures are told as those of then.
 */
function measuredBy(asked: AskedDevice, most: number, figuresMax: number): string | undefined {
  const { name, area } = asked.device;
  const boards = lastOfBoards(asked);
  // A maker's own are read by tool: a device that measures nothing else is not in this line, nor said to be silent in it.
  const readings = boards.flatMap(({ board, readings: all }) =>
    all.filter(({ quantity }) => FIGURES[quantity] !== undefined).map((reading) => ({ ...reading, board })),
  );
  const latest = newest(readings);
  if (latest === undefined) return undefined;
  const who = `${JSON.stringify(name)}${area === null ? "" : ` in ${JSON.stringify(area)}`}`;
  const isOfThen = ({ board, stale }: (typeof readings)[number]): boolean => stale && comesAndGoes(asked.approved.get(board));
  const fresh = readings.filter((one) => !one.stale || isOfThen(one)).toSorted((one, other) => placeIn(one) - placeIn(other));
  if (fresh.length === 0) return `${who}: nothing for ${lengthOf(latest.ageMs)}`;
  const quantities = [...new Set(fresh.map(({ quantity }) => quantity))].slice(0, most);
  const all = fresh.filter(({ quantity }) => quantities.includes(quantity));
  const shown = all.slice(0, figuresMax);
  const figures = shown.map(({ quantity, id, value, board }) => {
    const [says, unit] = FIGURES[quantity] ?? ["", ""];
    const figure = `${says}${String(rounded(value))}${unit}`;
    // Two of its boards may measure the same, and one board may in two places.
    const alike = all.filter((one) => one.quantity === quantity);
    const of = [
      ...(alike.length > 1 && board !== null && alike.some((one) => one.board !== board) ? [board] : []),
      ...(id !== undefined && alike.filter((one) => one.board === board).length > 1 ? [id] : []),
    ];
    return of.length === 0 ? figure : `${figure} (${of.map((one) => JSON.stringify(one)).join(" ")})`;
  });
  if (all.length > shown.length) figures.push(`${String(all.length - shown.length)} more`);
  const age = Math.max(...shown.map(({ ageMs }) => ageMs));
  return `${who}: ${figures.join(", ")}, ${agoOf(age)}${shown.some(isOfThen) ? " (may have changed since)" : ""}`;
}

/**
 * One line for Home's step note: what each device last measured, by the name the household gave it, and how long ago. Where
 * that is too much, of each its first quantities alone, and then the devices there is room for. Undefined when none
 * measured anything.
 */
export function measuredLine(devices: readonly AskedDevice[]): string | undefined {
  const said = (most: number, figuresMax = Infinity): string[] => devices.flatMap((asked) => measuredBy(asked, most, figuresMax) ?? []);
  if (said(1).length === 0) return undefined;
  const line = (parts: readonly string[], more = 0): string =>
    `${parts.join("; ")}${more === 0 ? "" : `; and ${String(more)} more not shown`}.`;
  for (const most of [ORDER.length, 2, 1]) {
    const whole = line(said(most));
    if (whole.length <= MEASURED_MAX_CHARS) return whole;
  }
  const all = said(1, 2);
  let kept = all.length;
  while (kept > 1 && line(all.slice(0, kept), all.length - kept).length > MEASURED_MAX_CHARS) kept -= 1;
  return line(all.slice(0, kept), all.length - kept);
}

const DAY_MS = 24 * HOUR_MS;
/** How long a device that is always there is not heard from before it is said to be quiet. */
export const QUIET_AFTER_MS = HOUR_MS;

/** A device as it is now: what it last said, and which of its boards are connected. */
export interface WatchedDevice extends AskedDevice {
  readonly device: DeviceRecord;
  readonly health: readonly BoardHealth[];
  /** A sidecar of its own is connected. */
  readonly connected: boolean;
  /** When a board last said how it is, in ms, also one that says it no more. */
  readonly heardAt?: (part: string) => number | undefined;
  /** The tools of each board that its next manifest, which waits, makes another thing of. */
  readonly changedTools?: ReadonlyMap<string | null, ReadonlySet<string>>;
  /** Its doors, its alarms and its presence sensors, those that it says the state of. */
  readonly states?: readonly StateNow[];
  /** What it says its faults are; none of one whose approved description has no list of them. */
  readonly faults?: DeviceFaultsNow;
  /** Its settings, with what is wanted of each and in force; none where a chat is not what asks. */
  readonly settings?: readonly StandingSetting[];
}

/** When the devices were looked at, and since when they could have been heard. */
export interface Listened {
  readonly nowMs: number;
  /** When boards began to be listened to, undefined while nobody does. */
  readonly heardSinceMs: number | undefined;
  /** When the owner started, which knows nothing that a device said before. */
  readonly startedMs: number;
}

/** That instant to the minute, so that the same one is said the same way each time. */
const minuteOf = (ms: number): string => new Date(Math.round(ms / MINUTE_MS) * MINUTE_MS).toISOString();

export const runsOnBattery = (manifest: DeviceManifest | undefined): boolean =>
  manifest !== undefined && manifestBodies(manifest).some(({ capabilities }) => capabilities?.power?.source === "battery");

/** How often a board that sleeps said it wakes. */
const wakesEveryMs = (manifest: DeviceManifest | undefined): number =>
  Math.max(
    0,
    ...(manifest === undefined ? [] : manifestBodies(manifest)).map(({ capabilities }) => capabilities?.reach?.wakes?.everyS ?? 0),
  ) * 1_000;

/** One board of a device now, or a device that is one thing (`part` null): whether it is here, and what it last said. */
interface BoardNow {
  readonly part: string | null;
  readonly manifest: DeviceManifest | undefined;
  /** It connects by itself, and says how it is all the time. Of any other, only one that measures is known to have stopped. */
  readonly dials: boolean;
  readonly isHere: boolean;
  readonly read: LastReading | undefined;
  /** `ageMs` is 0 while it says so of itself. */
  readonly battery: { readonly pct: number; readonly charging?: boolean | undefined; readonly ageMs: number } | undefined;
  /** When it was last heard, in ms, where that is known. */
  readonly heardMs: number | undefined;
}

/** Each board of a device as it is now, but those that were reset and are no longer the board they were. */
function boardsNow(watched: WatchedDevice, nowMs: number): readonly BoardNow[] {
  const { device, health, approved, connected } = watched;
  const lasts = lastOfBoards(watched);
  const boards = device.parts.length === 0 ? [undefined] : device.parts.filter(({ goneAt }) => goneAt === null);
  return boards.map((board) => {
    const part = board?.part ?? null;
    const last = lasts.find((one) => one.board === part);
    const well = health.find((one) => one.part === part)?.health;
    const read = newest(last?.readings ?? []);
    const readMs = read === undefined ? undefined : nowMs - read.ageMs;
    const dials = board !== undefined && board.cable === null;
    const seenMs = board?.seenAt == null ? undefined : Date.parse(board.seenAt);
    const saidMs = board === undefined ? undefined : watched.heardAt?.(board.part);
    // What was said under its name before it came was another board's.
    const wellMs = saidMs !== undefined && board !== undefined && saidMs >= Date.parse(board.addedAt) ? saidMs : 0;
    const manifest = approved.get(part);
    // How long one that comes and goes is away counts from when it was last here, by whatever way it comes, and measured or not.
    const isSeen = dials || (comesAndGoes(manifest) && seenMs !== undefined);
    return {
      part,
      manifest,
      dials,
      isHere: board === undefined ? connected : well !== undefined,
      read,
      battery: well?.batteryPct === undefined ? last?.battery : { pct: well.batteryPct, charging: well.charging, ageMs: 0 },
      heardMs: isSeen ? (seenMs === undefined ? undefined : Math.max(seenMs, readMs ?? 0, wellMs)) : readMs,
    };
  });
}

const isLow = ({ pct, charging }: NonNullable<BoardNow["battery"]>): boolean => pct < BATTERY_LOW_PCT && charging !== true;

/**
 * Whether a board that is not here has been silent for longer than it may: `leastMs`, two of the waits it said it sleeps
 * for, or two of the longest it lets pass between readings. `unjudged` while nobody has listened for as long as that.
 */
function silenceOf(
  { part, manifest, read, heardMs }: BoardNow,
  { nowMs, heardSinceMs }: Listened,
  leastMs: number,
): { readonly is: "quiet"; readonly heardMs: number } | { readonly is: "unjudged" | "expected" } {
  // How often one that comes and goes measures says nothing of how long it stays away.
  const waitsMs = comesAndGoes(manifest)
    ? leastMs
    : Math.max(leastMs, 2 * wakesEveryMs(manifest), read === undefined ? 0 : 2 * longestWaitMs(manifest, read));
  if (heardMs === undefined || nowMs - heardMs <= waitsMs) return { is: "expected" };
  const wasListening = part === null || (heardSinceMs !== undefined && nowMs - heardSinceMs > waitsMs);
  return wasListening ? { is: "quiet", heardMs } : { is: "unjudged" };
}

/**
 * Whether a board that comes and goes, and is not here, was away for longer than its person lets it be before they are told.
 * `unjudged` while nobody could have heard it for long enough to know: its owner has just started, or its door is shut. Of
 * one that nothing says when it was here, that is as long as its person set: it was not here since the owner began to listen.
 */
function missedOf(
  { part, dials, heardMs }: BoardNow,
  { nowMs, heardSinceMs, startedMs }: Listened,
  afterDays: number | null,
): "missed" | "unjudged" | "expected" {
  if (afterDays === null) return "expected";
  // One that dials in and was never here is not missed yet.
  if (heardMs === undefined && dials) return "expected";
  const longestMs = afterDays * DAY_MS;
  if (heardMs !== undefined && nowMs - heardMs <= longestMs) return "expected";
  const listensMs = part === null ? startedMs : heardSinceMs === undefined ? undefined : Math.max(heardSinceMs, startedMs);
  const leastMs = heardMs === undefined ? longestMs : QUIET_AFTER_MS;
  return listensMs !== undefined && nowMs - listensMs > leastMs ? "missed" : "unjudged";
}

/** How long a device that should be there is gone before a page says so: long enough to start again. */
export const AWAY_AFTER_MS = 2 * MINUTE_MS;

/** How a device is, as one line of a list says it. */
export interface DeviceStanding {
  readonly connected: boolean;
  /** It should be there and is not; when it was last heard, where that is known. `comes`: it comes and goes, and no fault is in it. */
  readonly away?: { readonly heardMs?: number; readonly comes?: true };
  readonly batteryLow?: true;
  /** The first thing it measures that is new enough to go by, those of a room before its maker's own. */
  readonly reading?: ReturnType<typeof figureOf>;
}

/** The same rules as the heartbeat's (`deviceSignals`), but that it is away sooner, and as a whole: while no board of it is here. */
export function standingNow(watched: WatchedDevice, listened: Listened): DeviceStanding {
  const boards = boardsNow(watched, listened.nowMs);
  const connected = boards.some(({ isHere }) => isHere);
  const [reading] = lastOfBoards(watched)
    .flatMap(({ readings }) => readings)
    .filter(({ stale }) => !stale)
    .toSorted((one, other) => placeIn(one) - placeIn(other));
  const quiet = boards.flatMap((board) => {
    const silence = silenceOf(board, listened, AWAY_AFTER_MS);
    return silence.is === "quiet" ? [{ heardMs: silence.heardMs, comes: comesAndGoes(board.manifest) }] : [];
  });
  const away = {
    ...(quiet.length === 0 ? {} : { heardMs: Math.max(...quiet.map(({ heardMs }) => heardMs)) }),
    ...(quiet.length > 0 && quiet.every(({ comes }) => comes) ? { comes: true as const } : {}),
  };
  const [whole] = boards;
  // One that is one thing says by its own sidecar that it is here: once a person approved what it is, it should be.
  const neverCame =
    whole?.part === null &&
    whole.manifest !== undefined &&
    !comesAndGoes(whole.manifest) &&
    whole.heardMs === undefined &&
    listened.nowMs - listened.startedMs > Math.max(AWAY_AFTER_MS, 2 * wakesEveryMs(whole.manifest));
  return {
    connected,
    ...(connected || (quiet.length === 0 && !neverCame) ? {} : { away }),
    ...(boards.some(({ battery }) => battery !== undefined && isLow(battery)) ? { batteryLow: true as const } : {}),
    ...(reading === undefined ? {} : { reading: figureOf(reading) }),
  };
}

/** What is said of an alarm sensor that is not heard, by its kind: what nobody would be told of meanwhile. */
const UNHEARD = {
  water: "A leak sensor is not heard: a leak there would not be noticed",
  smoke: "A smoke alarm is not heard: smoke there would not be noticed",
  co: "A carbon monoxide alarm is not heard: carbon monoxide there would not be noticed",
} as const satisfies Record<HomeAlarmKind, string>;

/**
 * Its alarm sensors that are not heard. One that was not since anybody could hear it, as after its owner started or the
 * computer slept, is given as long as any may be silent; one that sounded and then fell silent is an alarm still, which is told as that.
 */
function unheardSignals({ device, states = [] }: WatchedDevice, { nowMs, heardSinceMs, startedMs }: Listened) {
  const unjudged: string[] = [];
  const signals = states.filter(isAlarmSensor).flatMap(({ board, id, sensor, is, name, room, silentMs, said }) => {
    if (said?.on === true || said?.lost === false) return [];
    const key = `device:unheard:${sensor}`;
    // Boards come by the door; a device that runs its own sidecar does not. Where no door is open, nobody hears a leak either.
    const listensMs = board === null || heardSinceMs === undefined ? startedMs : Math.max(heardSinceMs, startedMs);
    const wasHeardSince = said !== undefined && nowMs - said.heardMs >= listensMs;
    if (!wasHeardSince && nowMs - listensMs <= silentMs) {
      unjudged.push(key);
      return [];
    }
    return [
      {
        key,
        hash: "unheard",
        title: UNHEARD[is],
        data: {
          device: device.name,
          ...(board === null || device.parts.length < 2 ? {} : { board }),
          sensor: name ?? id,
          ...definedOnly({ room, lastHeard: said === undefined ? undefined : minuteOf(nowMs - said.heardMs) }),
        },
      },
    ];
  });
  return { signals, unjudged };
}

/**
 * What the heartbeat should hear of the devices at `nowMs`: an alarm sensor that is not heard; a board that has not connected for an hour, or two of the
 * waits it said it sleeps for; one that measured, has stopped and is no longer connected; and a battery nearly empty.
 * One that comes and goes is never quiet: it is told of once it was away for more days than its person set.
 * Each is one signal while it lasts. None is quiet for a time when nobody was listening. While one that is away cannot
 * be judged, by that or because the owner has just started, what was said of the devices still stands (`incomplete`); and
 * while it is only an alarm sensor that nobody could hear yet, or a device that comes and goes, what was said of that one.
 */
export function deviceSignals(
  devices: readonly WatchedDevice[],
  listened: Listened,
): { readonly signals: readonly Omit<HeartbeatSignal, "at" | "source">[]; readonly incomplete: boolean | readonly string[] } {
  const { nowMs, startedMs } = listened;
  let incomplete = false;
  const unjudged: string[] = [];
  const isNew = nowMs - startedMs < DAY_MS;
  const found = devices.flatMap((watched) => {
    const { device } = watched;
    const unheard = unheardSignals(watched, listened);
    unjudged.push(...unheard.unjudged);
    const ofBoards = boardsNow(watched, nowMs).flatMap((board) => {
      const { part, manifest, dials, read, battery, isHere } = board;
      const key = part === null ? device.id : `${device.id}/${part}`;
      const named = { device: device.name, ...(part === null || device.parts.length < 2 ? {} : { board: part }) };
      const signals: Omit<HeartbeatSignal, "at" | "source">[] = [];
      if (battery !== undefined && isLow(battery)) {
        // A figure from long ago is none to go by: then when it was said is told in its place.
        const { pct, ageMs } = battery;
        signals.push({
          key: `device:battery:${key}`,
          hash: "low",
          title: "A device's battery is nearly empty",
          data: { ...named, ...(ageMs > QUIET_AFTER_MS ? { lastHeard: minuteOf(nowMs - ageMs) } : { batteryPct: Math.round(pct) }) },
        });
      }
      if (isHere) return signals;
      if (comesAndGoes(manifest)) {
        const missed = missedOf(board, listened, device.missedAfterDays);
        if (missed === "missed")
          signals.push({
            key: `device:missed:${key}`,
            hash: "missed",
            title: "A device that comes and goes has not been here for longer than its person set",
            data: { ...named, ...(board.heardMs === undefined ? {} : { lastHeard: minuteOf(board.heardMs) }) },
          });
        if (missed === "unjudged") unjudged.push(`device:missed:${key}`);
        // Its battery is not known again before it is here again.
        if (battery === undefined && runsOnBattery(manifest)) unjudged.push(`device:battery:${key}`);
        return signals;
      }
      const silence = silenceOf(board, listened, QUIET_AFTER_MS);
      if (silence.is === "quiet")
        signals.push({
          key: `device:quiet:${key}`,
          hash: "quiet",
          title: "A device has gone quiet",
          data: { ...named, lastHeard: minuteOf(silence.heardMs) },
        });
      if (silence.is === "unjudged") incomplete = true;
      // Its owner heard nothing of it since it started, and may have said something of it before.
      const measures = manifest !== undefined && manifestBodies(manifest).some(({ readings = [] }) => readings.length > 0);
      if (isNew && ((runsOnBattery(manifest) && battery === undefined) || (!dials && measures && read === undefined))) incomplete = true;
      return signals;
    });
    return [...unheard.signals, ...ofBoards];
  });
  return { signals: found, incomplete: incomplete || (unjudged.length > 0 && unjudged) };
}

/** What the heartbeat calls the source of what it hears of the devices, which a person may turn off. */
export const DEVICE_SIGNALS_SOURCE = "devices";

/** What one person's heartbeat hears of the devices by: those they may read, and those whose faults they are told of. */
export interface SignalledDevices {
  readonly read: readonly WatchedDevice[];
  readonly faults: readonly FaultsHeard[];
  readonly listened: Listened;
}

/**
 * The signals of the devices one person may read (`deviceSignals`), and of the faults they may hear of (`faultSignals`); a
 * device's name in them is a label, untrusted as a page's text is, and so is what it calls a fault.
 */
export function deviceSignalsSource(
  look: (whose: { readonly workspaceId: string; readonly principalId: string }) => Promise<SignalledDevices | undefined>,
): HeartbeatSignalSource {
  return {
    id: DEVICE_SIGNALS_SOURCE,
    offer:
      "A device in your home that has gone quiet or whose battery is running out, one that says it has a new fault, one that comes and goes and was away for too long, or an alarm sensor of one that is not heard",
    async collect({ workspaceId, principalId, now, timezone }): Promise<readonly HeartbeatSignal[] | HeartbeatSignalBatch> {
      const seen = await look({ workspaceId, principalId });
      if (seen === undefined) return [];
      const { signals: found, incomplete: unseen } = deviceSignals(seen.read, seen.listened);
      const faults = faultSignals(seen.faults, timezone);
      const parts = [...(typeof unseen === "boolean" ? [] : unseen), ...faults.incomplete];
      const incomplete = unseen === true || (parts.length > 0 && parts);
      const signals = [...found, ...faults.signals].map((signal) => ({ ...signal, at: now, source: "Devices" }));
      return incomplete === false ? signals : { signals, incomplete };
    },
  };
}

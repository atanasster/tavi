import {
  comesAndGoes,
  isRoomQuantity,
  DEFAULT_WORKSPACE_ID,
  deviceKey,
  deviceOfChat,
  isHousehold,
  localDateTime,
  TaviError,
  type HomeAlarmKind,
  type InvocationContext,
  type Permit,
  type PermitHolder,
  type PersistenceRepositories,
  type ToolOfferContext,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { quantityGivesOrder } from "@tavi/runtime";

import { isAlarmSensor, type StateNow } from "../sensor/states.js";
import { isTold } from "./declared-settings.js";
import { PRESENCE_KINDS } from "./declared.js";
import { doesForChat } from "./does.js";
import type { DeviceFaultsNow } from "./faults.js";
import { faultsForModel, hearsFaults, localDay } from "./faults-told.js";
import type { DeviceHolders } from "./holder.js";
import type { DeviceRegistry } from "./registry.js";
import {
  agoOf,
  figureOf,
  lastOfBoards,
  measuredLine,
  QUIET_AFTER_MS,
  runsOnBattery,
  saidBy,
  type LastReading,
  type WatchedDevice,
} from "./last-heard.js";
import { isMember, permittedOn, reachesDevices, type PermitRepositories } from "./permits.js";

/**
 * What a chat can reach of the devices served by name: which it is told of, and what they last said, for the tools that
 * read them and for the note a turn is given. A chat is one person's own, or a device's; one that others read reaches
 * nothing. What is not permitted is answered as what is not there.
 */

/** Who asks: the person whose chat it is, or the device. */
type Asker = Pick<ToolOfferContext, "workspaceId" | "principalId" | "forDeviceId" | "memoryReach">;

export interface ReachDependencies {
  readonly registry: Pick<DeviceRegistry, "list">;
  readonly holders: Pick<DeviceHolders, "of">;
  readonly repositories: PermitRepositories & Pick<PersistenceRepositories, "tasks">;
  /** A device as it is asked after now. */
  readonly look: (id: string) => Promise<WatchedDevice | undefined>;
}

/** A device a chat is told of, and what of it. */
export interface ReachedDevice extends WatchedDevice {
  readonly can: readonly Permit[];
}

/** Who holds what this chat may do: its device, or else its person. */
export const holderOfAsker = ({ forDeviceId, principalId }: Pick<Asker, "forDeviceId" | "principalId">): PermitHolder | undefined =>
  forDeviceId !== undefined
    ? { kind: "device", id: forDeviceId }
    : principalId === undefined
      ? undefined
      : { kind: "person", id: principalId };

/** A device whose faults a chat is told of, and nothing else: it knows it by its name and its handle, and not where it is. */
export interface FaultyDevice {
  readonly device: Pick<WatchedDevice["device"], "id" | "handle" | "name" | "parts" | "keepsSaid">;
  readonly faults: DeviceFaultsNow;
}

export interface DeviceReach {
  readonly asker: (context: InvocationContext) => Promise<Asker>;
  /** The devices that whoever asks is told of, in the order of their handles. */
  readonly devices: (asker: Asker) => Promise<readonly ReachedDevice[]>;
  /** The devices of which whoever asks is told the faults by their day, and nothing else: those are not among `devices`. */
  readonly faultsAlone: (asker: Asker) => Promise<readonly FaultyDevice[]>;
  /**
   * What a turn is told unasked: `devices`, what those last measured, for a person's Home and a device's own chat;
   * `reach`, what it can read; `acts`, what it can have others do.
   */
  readonly told: (
    context: InvocationContext,
    isHome: boolean,
  ) => Promise<{ readonly devices?: string; readonly reach?: string; readonly acts?: string }>;
  /** What the chat of a call reached when its turn's step was last told, and the device whose own chat it is. */
  readonly listed: (context: InvocationContext) => { readonly devices: readonly ReachedDevice[]; readonly itself?: string } | undefined;
}

const boardsOf = ({ device: { parts } }: WatchedDevice): readonly (string | null)[] =>
  parts.length === 0 ? [null] : parts.map(({ part }) => part);

/** Whether that board is connected now, or a device that is one thing. */
const isHere = (watched: WatchedDevice, board: string | null): boolean =>
  board === null ? watched.connected : watched.health.some(({ part }) => part === board);

/** One thing a device was approved to measure, by its board, with the last it said of it. */
interface Declared {
  readonly board: string | null;
  readonly quantity: string;
  /** What its maker calls it; each of several that measure the same, where which of them a figure is from is not told. */
  readonly ids: readonly string[];
  readonly last: LastReading | undefined;
}

export function declaredBy(watched: WatchedDevice): readonly Declared[] {
  const lasts = lastOfBoards(watched);
  return boardsOf(watched).flatMap((board) => {
    const manifest = watched.approved.get(board);
    const last = lasts.find((one) => one.board === board)?.readings ?? [];
    const ids = new Map<string, string[]>();
    for (const { id, quantity } of manifest?.readings ?? []) ids.set(quantity, [...(ids.get(quantity) ?? []), id]);
    return [...ids].flatMap(([quantity, all]): Declared[] => {
      const said = last.filter((one) => one.quantity === quantity);
      const byId = all.flatMap((id): Declared[] => {
        const mine = said.find((one) => one.id === id);
        return mine === undefined ? [] : [{ board, quantity, ids: [id], last: mine }];
      });
      // One that came with no id is of one of those that sent nothing under theirs.
      const others = all.filter((id) => !byId.some(({ ids }) => ids[0] === id));
      return [...byId, ...(others.length === 0 ? [] : [{ board, quantity, ids: others, last: said.find(({ id }) => id === undefined) }])];
    });
  });
}

const DOORS = ["door", "window"] as const;
/** What each alarm sensor is called, for a model. */
export const ALARM_SENSORS = {
  water: "leak sensor",
  smoke: "smoke alarm",
  co: "carbon monoxide alarm",
} as const satisfies Record<HomeAlarmKind, string>;
/** What is read of a device by name and is no number. */
export const STATES_READ: readonly string[] = ["doors", "alarms", "faults", "presence"];
const isDoor = ({ is }: StateNow): boolean => (DOORS as readonly string[]).includes(is);
const isPresence = ({ is }: StateNow): boolean => is === "presence";
const statesOf = ({ states = [] }: WatchedDevice, which: (one: StateNow) => boolean): readonly StateNow[] => states.filter(which);

/** The boards that were approved to say who came and who left. */
const sensing = (watched: WatchedDevice): readonly (string | null)[] =>
  boardsOf(watched).filter((board) => watched.approved.get(board)?.events.some(({ kind }) => PRESENCE_KINDS.includes(kind)) === true);

/** Whether one of its boards senses somebody there now; undefined while that is not known. Nobody is, only when every one says so. */
export function somebodyIsAt(watched: WatchedDevice): boolean | undefined {
  const read = readDevice({ ...watched, can: ["presence"] }, "presence") as
    | { readonly presence?: readonly Record<string, unknown>[] }
    | undefined;
  const all = read?.presence ?? [];
  const known = all.filter(({ status }) => status === "ok");
  if (known.some(({ somebodyThere }) => somebodyThere === true)) return true;
  return known.length > 0 && known.length === all.length ? false : undefined;
}

/** What whoever holds `can` may read of a device, by name: quantities, `battery`, `doors`, `alarms`, `faults`, `presence`. */
export function readable(reached: ReachedDevice): readonly string[] {
  const { can, approved } = reached;
  return [
    ...(can.includes("read") ? new Set(declaredBy(reached).map(({ quantity }) => quantity)) : []),
    ...(can.includes("read") && boardsOf(reached).some((board) => runsOnBattery(approved.get(board))) ? ["battery"] : []),
    ...(can.includes("read") && statesOf(reached, isDoor).length > 0 ? ["doors"] : []),
    ...(can.includes("read") && statesOf(reached, isAlarmSensor).length > 0 ? ["alarms"] : []),
    ...(hearsFaults(can) !== undefined && reached.faults !== undefined ? ["faults"] : []),
    ...(can.includes("presence") && sensing(reached).length + statesOf(reached, isPresence).length > 0 ? ["presence"] : []),
  ];
}

const same = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** Whether `only` names that reading, or none is named. */
export const isAsked = ({ quantity, ids }: { readonly quantity: string; readonly ids: readonly string[] }, only?: string): boolean =>
  only === undefined || [quantity, ...ids].some((name) => same(name, only));

/** How a chat is told when something was: to the minute, and by the day alone. */
export interface TimesSaid {
  readonly minute: (at: string) => string;
  readonly day: (at: string) => string;
}
/** `2026-03-01 18:40`, in that zone. */
export function localMinute(at: Date, timeZone: string): string {
  const { hour, minute } = localDateTime(at, timeZone);
  return `${localDay(at, timeZone)} ${[hour, minute].map((part) => String(part).padStart(2, "0")).join(":")}`;
}
export const timesIn = (timeZone: string): TimesSaid => ({
  minute: (at) => localMinute(new Date(at), timeZone),
  day: (at) => localDay(new Date(at), timeZone),
});
const TIMES_IN_UTC = timesIn("UTC");

/** What `only` names of a device's faults: all of them, or the one of its lists; undefined where it names something else. */
function faultsAsked(now: DeviceFaultsNow, only: string | undefined): DeviceFaultsNow | undefined {
  if (only === undefined || same(only, "faults")) return now;
  const lists = now.lists.filter(({ id }) => same(id, only));
  return lists.length === 0 ? undefined : { ...now, lists };
}

/** What whoever hears of a device's faults alone is told, `only` as they name it; undefined for anything else of it. */
export function readFaultsAlone(
  { device, faults }: FaultyDevice,
  only: string | undefined,
  says: TimesSaid,
): Record<string, unknown> | undefined {
  const asked = faultsAsked(faults, only);
  if (asked === undefined) return undefined;
  const { faults: told, notes } = faultsForModel(asked, { severalBoards: false, dayOf: says.day });
  return { device: device.handle, name: device.name, faults: told, note: [...notes, FAULTS_ALONE].join(" ") };
}
const FAULTS_ALONE = "This chat is told of the faults of this device and of nothing else: say so if more is asked.";

/**
 * What of a device a read of `only` is about, or of all of it: its readings, the boards whose battery is told, its doors, its
 * alarm sensors and its settings. One choice for what a model is told (`readDevice`) and for what a page shows beside the
 * answer, so that the two cannot come apart.
 */
export function askedOfDevice(reached: ReachedDevice, only?: string) {
  const { can } = reached;
  const reads = can.includes("read");
  const wants = (...names: readonly string[]): boolean => only === undefined || names.some((name) => same(name, only));
  const wantsState = ({ id, is, name }: StateNow, all: string): boolean => wants(all, id, is, ...(name === undefined ? [] : [name]));
  const alarmSensors = reads ? (reached.states ?? []).filter(isAlarmSensor) : [];
  return {
    ...{ wants, wantsState, alarmSensors },
    readings: (reads ? declaredBy(reached) : []).filter((one) => isAsked(one, only)),
    battery: reads && wants("battery") ? boardsOf(reached) : [],
    doors: (reads ? statesOf(reached, isDoor) : []).filter((one) => wantsState(one, "doors")),
    // One that sounds is told whatever else was asked of its device.
    alarms: alarmSensors.filter((one) => one.said?.on === true || wantsState(one, "alarms")),
    settings: (reads ? (reached.settings ?? []).filter(isTold) : []).filter(({ setting }) => wants(setting.id)),
  };
}

/**
 * What a device last said, for a model: what is too old to go by has no figure, so that none is told as if it held now. Only
 * of a board that comes and goes is the last figure given all the same, with `asOf`, when that was: `when` says it of what is
 * so old, and else it is how long ago.
 */
export function readDevice(
  reached: ReachedDevice,
  only?: string,
  when: (ageMs: number) => string = agoOf,
  says: TimesSaid = TIMES_IN_UTC,
): Record<string, unknown> | undefined {
  const { device, can, approved } = reached;
  const lasts = lastOfBoards(reached);
  const several = device.parts.length > 1;
  const onBoard = (board: string | null) => (several && board !== null ? { board } : {});
  const age = (ageMs: number) => ({ ageS: Math.round(ageMs / 1_000), heard: agoOf(ageMs) });
  const comes = (board: string | null): boolean => comesAndGoes(approved.get(board));
  const then = (ageMs: number) => ({ asOf: when(ageMs), heard: agoOf(ageMs), status: "asOf" });
  const asked = askedOfDevice(reached, only);
  const { wants } = asked;

  const readings = asked.readings.map(({ board, quantity, ids, last }) => {
    const what = { ...onBoard(board), reading: ids.join(", "), quantity };
    if (last === undefined) return { ...what, status: "unavailable" };
    if (last.stale && comes(board)) return { ...what, ...figureOf(last), ...then(last.ageMs) };
    if (last.stale) return { ...what, status: "stale", lastHeard: agoOf(last.ageMs) };
    return { ...what, ...figureOf(last), ...age(last.ageMs), status: "ok" };
  });

  const battery = asked.battery.flatMap((board) => {
    const well = reached.health.find(({ part }) => part === board)?.health;
    const last = lasts.find((one) => one.board === board)?.battery;
    const pct = well?.batteryPct ?? last?.pct;
    if (pct === undefined) return runsOnBattery(approved.get(board)) ? [{ ...onBoard(board), status: "unavailable" }] : [];
    const ageMs = well?.batteryPct === undefined ? (last?.ageMs ?? 0) : 0;
    if (ageMs > QUIET_AFTER_MS && comes(board)) return [{ ...onBoard(board), pct: Math.round(pct), ...then(ageMs) }];
    if (ageMs > QUIET_AFTER_MS) return [{ ...onBoard(board), status: "stale", lastHeard: agoOf(ageMs) }];
    const charging = well?.batteryPct === undefined ? last?.charging : well.charging;
    return [{ ...onBoard(board), pct: Math.round(pct), ...definedOnly({ charging }), status: "ok" }];
  });

  const called = ({ board, id, name, room }: StateNow) => ({ ...onBoard(board), sensor: id, ...definedOnly({ name, room }) });
  const { wantsState } = asked;
  const doors = asked.doors.map((one) => {
    const what = { ...called(one), is: one.is };
    const { said } = one;
    if (said === undefined) return { ...what, status: "unavailable" };
    if (said.lost) return { ...what, status: "stale", lastHeard: agoOf(said.heardMs) };
    const since = said.on ? { openSince: agoOf(said.sinceMs) } : {};
    return { ...what, state: said.on ? "open" : "closed", ...since, heard: agoOf(said.heardMs), status: "ok" };
  });
  const { alarmSensors } = asked;
  const alarms = asked.alarms.map((one) => {
    const what = { ...called(one), is: ALARM_SENSORS[one.is] };
    const { said } = one;
    if (said === undefined) return { ...what, status: "unavailable" };
    // One that sounded and then fell silent may stand in the water: it is an alarm until its sensor says otherwise.
    if (said.on) return { ...what, state: "ALARM", soundsSince: agoOf(said.sinceMs), lastHeard: agoOf(said.heardMs), status: "ok" };
    if (said.lost) return { ...what, status: "stale", lastHeard: agoOf(said.heardMs) };
    return { ...what, state: "no alarm", heard: agoOf(said.heardMs), status: "ok" };
  });

  const rooms = (can.includes("presence") ? statesOf(reached, isPresence) : [])
    .filter((one) => wantsState(one, "presence"))
    .map((one) => {
      const { said } = one;
      if (said === undefined) return { ...called(one), status: "unavailable" };
      if (said.lost) return { ...called(one), status: "stale", lastHeard: agoOf(said.heardMs) };
      return { ...called(one), somebodyThere: said.on, since: agoOf(said.sinceMs), heard: agoOf(said.heardMs), status: "ok" };
    });
  const arrivals = (can.includes("presence") && wants("presence") ? sensing(reached) : []).map((board) => {
    const last = saidBy(reached, board)
      .filter(({ kind }) => PRESENCE_KINDS.includes(kind))
      .toSorted((one, other) => one.ageMs - other.ageMs)[0];
    if (last === undefined) return { ...onBoard(board), status: "unavailable" };
    // Once it is away, or its sensor has stopped, who came or left since is not known.
    if (!last.holds || !isHere(reached, board)) return { ...onBoard(board), status: "stale", lastHeard: agoOf(last.ageMs) };
    return { ...onBoard(board), somebodyThere: last.kind === "presence.entered", heard: agoOf(last.ageMs), status: "ok" };
  });
  const presence = [...arrivals, ...rooms];

  const settings = asked.settings.map(({ setting, board, record }) => {
    const { said, wanted } = record ?? {};
    const what = { ...onBoard(board), setting: setting.id, ...("unit" in setting ? definedOnly({ unit: setting.unit }) : {}) };
    // Chosen here, and the device has not said yet that it took it.
    const waits = wanted !== undefined && wanted !== said?.value && (said?.n ?? -1) < (record?.n ?? 0) ? { wanted } : {};
    return said === undefined ? { ...what, ...waits, status: "unknown" } : { ...what, inForce: said.value, ...waits };
  });

  const hears = hearsFaults(can);
  const faulty = reached.faults === undefined ? undefined : faultsAsked(reached.faults, only);
  const faults =
    faulty === undefined || hears === undefined
      ? undefined
      : faultsForModel(faulty, { severalBoards: several, ...(hears === "times" ? { when: says.minute } : { dayOf: says.day }) });

  const found = [...readings, ...battery, ...doors, ...alarms, ...presence];
  const isKnown =
    found.length > alarms.length || faults !== undefined || settings.length > 0 || alarmSensors.some((one) => wantsState(one, "alarms"));
  if (only !== undefined && !isKnown) return undefined;
  const notes = [
    ...(found.some(({ status }) => status !== "ok" && status !== "asOf")
      ? [
          "What is stale or unavailable is not known now: say so, and when it was last heard. Give no figure for it, nor one from before, and do not say that it is closed or that there is no alarm.",
        ]
      : []),
    ...(found.some(({ status }) => status === "asOf")
      ? [
          "What has the status asOf was so at that time and may have changed since: give its figure with that time, and do not say that it is so now. The device comes and goes, and that it is away is no fault.",
        ]
      : []),
    ...(faults?.notes ?? []),
  ];
  return {
    device: device.handle,
    name: device.name,
    ...(device.area === null ? {} : { area: device.area }),
    ...(can.includes("read") ? { connected: boardsOf(reached).some((board) => isHere(reached, board)) } : {}),
    ...(can.includes("read") && boardsOf(reached).some(comes) ? { comesAndGoes: true } : {}),
    readings,
    ...(battery.length === 0 ? {} : { battery }),
    ...(doors.length === 0 ? {} : { doors }),
    ...(alarms.length === 0 ? {} : { alarms }),
    ...(presence.length === 0 ? {} : { presence }),
    ...(faults === undefined ? {} : { faults: faults.faults }),
    ...(settings.length === 0 ? {} : { settings }),
    ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
  };
}

/** How much of what it can reach a turn is told unasked. */
const REACH_MAX_ENTRIES = 6;
export const REACH_MAX_CHARS = 400;
/** How much of that the names of what one device measures take, where there are more of them than anybody asks after. */
const READS_MAX_CHARS = 160;

const isMakers = (name: string): boolean => !isRoomQuantity(name) && !["battery", ...STATES_READ].includes(name);
/** What is read of a device, as the line says it: those of any room first where all are too many, and a name that reads like an order left out. */
function readsWords(names: readonly string[]): string {
  const said = names.filter((name) => !quantityGivesOrder(name));
  const fits = said.join(", ").length <= READS_MAX_CHARS;
  const safe = fits ? said : said.toSorted((one, other) => Number(isMakers(one)) - Number(isMakers(other)));
  let shown = safe.length;
  while (shown > 1 && safe.slice(0, shown).join(", ").length > READS_MAX_CHARS) shown -= 1;
  const more = names.length - shown;
  return [...safe.slice(0, shown), ...(more === 0 ? [] : [`${String(more)} more: use reach.list`])].join(", ");
}

const calledIn = ({ handle, name }: Pick<ReachedDevice["device"], "handle" | "name">): string =>
  `${handle}${deviceKey(name) === deviceKey(handle) ? "" : ` ${JSON.stringify(name)}`}`;

/**
 * What a chat can read, as a list: `greenhouse "Big greenhouse" ["Garden"] reads temperatureC, battery; …`, and last those of
 * which it hears the faults alone. Undefined when nothing.
 */
export function reachLine(reached: readonly ReachedDevice[], faultsAlone: readonly FaultyDevice[] = []): string | undefined {
  const all = [
    ...reached.flatMap((one) => {
      const reads = readable(one);
      const { area } = one.device;
      return reads.length === 0
        ? []
        : [`${calledIn(one.device)}${area === null ? "" : ` [${JSON.stringify(area)}]`} reads ${readsWords(reads)}`];
    }),
    ...faultsAlone.map(({ device }) => `${calledIn(device)} reads faults`),
  ];
  if (all.length === 0) return undefined;
  const line = (shown: number): string => `${all.slice(0, shown).join("; ")}${shown < all.length ? "; and more: use reach.list" : ""}`;
  let shown = Math.min(all.length, REACH_MAX_ENTRIES);
  while (shown > 1 && line(shown).length > REACH_MAX_CHARS) shown -= 1;
  return line(shown);
}

/** How many of the tools of one device's own that line names. */
const ACT_NAMES_MAX = 6;
/** What a chat can have the devices do, as a list: `hall: say, show; arm: pose`. Undefined when nothing. */
export function actsLine(reached: readonly ReachedDevice[], itself: string | undefined): string | undefined {
  const all = reached.flatMap((one) => {
    const { acts, tools } = doesForChat(one, itself);
    const more = tools.length - ACT_NAMES_MAX;
    const names = [
      ...acts,
      ...tools.slice(0, ACT_NAMES_MAX).map(({ tool }) => tool.name),
      ...(more > 0 ? [`${String(more)} more: use reach.list`] : []),
    ];
    return names.length === 0 ? [] : [`${one.device.handle}: ${names.join(", ")}`];
  });
  return all.length === 0
    ? undefined
    : `${all.slice(0, REACH_MAX_ENTRIES).join("; ")}${all.length > REACH_MAX_ENTRIES ? "; and more: use reach.list" : ""}`;
}

/** The one of `reached` that `said` means: by its handle, its id or its name. */
export function findReached<One extends Pick<FaultyDevice, "device">>(reached: readonly One[], said: string): One | undefined {
  const key = deviceKey(said);
  return (
    reached.find(({ device }) => device.handle === said) ??
    reached.find(({ device: { id, handle, name } }) => [handle, id, name].some((one) => deviceKey(one) === key))
  );
}

/** The same, or a refusal that names those there are, with what `more` says of it. */
export function reachedAs(
  reached: readonly ReachedDevice[],
  said: string,
  more = "",
  besides: readonly Pick<FaultyDevice, "device">[] = [],
): ReachedDevice {
  const found = findReached(reached, said);
  if (found !== undefined) return found;
  const others = [...reached, ...besides].map(({ device }) => device.handle);
  throw new TaviError(
    "NOT_FOUND",
    `no device ${JSON.stringify(said)} can be reached from this chat${others.length === 0 ? "" : `; these can: ${others.join(", ")}`}${more}`,
  );
}

const byHandle = (
  one: { readonly device: { readonly handle: string } },
  other: { readonly device: { readonly handle: string } },
): number => (one.device.handle < other.device.handle ? -1 : 1);

/** How many chats' last reach is kept, for the calls of their steps to be judged by. */
const REMEMBERED_MAX = 256;

export function deviceReach({ registry, holders, repositories, look }: ReachDependencies): DeviceReach {
  const remembered = new Map<string, NonNullable<ReturnType<DeviceReach["listed"]>>>();
  /** A worker's calls are its chat's. */
  const chatOf = ({ chatTaskId, runId }: InvocationContext): string => chatTaskId ?? runId;
  /** Who holds what this chat may do, if anybody does, and whether that is of itself alone. */
  const holderOf = async ({
    workspaceId,
    principalId,
    forDeviceId,
    memoryReach,
  }: Asker): Promise<{ readonly holder: PermitHolder; readonly itselfAlone: boolean } | undefined> => {
    if (workspaceId !== DEFAULT_WORKSPACE_ID || memoryReach === "chat-only") return undefined;
    // A chat that a device spoke in for somebody it answers no more is no device's.
    if (forDeviceId !== undefined && principalId !== undefined && holders.of(forDeviceId) !== principalId) return undefined;
    const holder = holderOfAsker(definedOnly({ forDeviceId, principalId }));
    if (holder === undefined) return undefined;
    // What a device in a shared room may do of the others, an admin let it (`Settings → Home devices`).
    const free =
      principalId === undefined ||
      (forDeviceId !== undefined && isHousehold(principalId)) ||
      reachesDevices(await repositories.people.get(workspaceId, principalId));
    // A member's own device hears and moves itself; the home's others are reached by none of a member's chats.
    return free ? { holder, itselfAlone: false } : forDeviceId === undefined ? undefined : { holder, itselfAlone: true };
  };
  const reach: DeviceReach = {
    asker: async ({ workspaceId, principalId, memoryReach, chatTaskId, runId }) => {
      // A worker reaches what the chat it works for does.
      const chat = await repositories.tasks.get(chatTaskId ?? runId);
      const forDeviceId = chat === undefined ? undefined : deviceOfChat(chat);
      return { workspaceId, principalId, ...definedOnly({ forDeviceId, memoryReach }) };
    },
    devices: async (asker) => {
      const devices = registry.list();
      if (devices.length === 0) return [];
      const held = await holderOf(asker);
      if (held === undefined) return [];
      const { holder, itselfAlone } = held;
      const permits = await repositories.permits.list(holder);
      const reached = await Promise.all(
        devices
          .filter(({ id }) => !itselfAlone || id === asker.forDeviceId)
          .map(async ({ id }): Promise<readonly ReachedDevice[]> => {
            const can = permittedOn(holder, id, permits.find(({ device }) => device === id)?.can ?? []);
            const watched = can.includes("see") ? await look(id) : undefined;
            return watched === undefined ? [] : [{ ...watched, can }];
          }),
      );
      return reached.flat().toSorted(byHandle);
    },
    faultsAlone: async (asker) => {
      const devices = registry.list();
      if (devices.length === 0) return [];
      const { workspaceId, principalId, forDeviceId, memoryReach } = asker;
      const held = await holderOf(asker);
      const person = principalId === undefined ? undefined : await repositories.people.get(workspaceId, principalId);
      const isMembers =
        held === undefined && forDeviceId === undefined && workspaceId === DEFAULT_WORKSPACE_ID && memoryReach !== "chat-only";
      const holder: PermitHolder | undefined =
        held !== undefined
          ? held.itselfAlone
            ? undefined
            : held.holder
          : isMembers && isMember(person) && principalId !== undefined
            ? { kind: "person", id: principalId }
            : undefined;
      if (holder === undefined) return [];
      const permits = await repositories.permits.list(holder);
      const heard = await Promise.all(
        devices.map(async ({ id }): Promise<readonly FaultyDevice[]> => {
          const said = permits.find(({ device }) => device === id)?.can ?? [];
          // What a member was let do as an admin is no more; and whoever is told of the device itself reads its faults there.
          if (!said.includes("faults") || (held !== undefined && permittedOn(holder, id, said).includes("see"))) return [];
          const watched = await look(id);
          if (watched?.faults === undefined) return [];
          const { handle, name, parts, keepsSaid } = watched.device;
          return [{ device: { id, handle, name, parts, keepsSaid }, faults: watched.faults }];
        }),
      );
      return heard.flat().toSorted(byHandle);
    },
    told: async (context, isHome) => {
      if (registry.list().length === 0) return {};
      const asker = await reach.asker(context);
      const [reached, faultsAlone] = await Promise.all([reach.devices(asker), reach.faultsAlone(asker)]);
      const { forDeviceId: itself } = asker;
      const chat = chatOf(context);
      remembered.delete(chat);
      remembered.set(chat, { devices: reached, ...definedOnly({ itself }) });
      if (remembered.size > REMEMBERED_MAX) remembered.delete(remembered.keys().next().value ?? "");
      const measured = reached.filter(
        ({ can, device }) => can.includes("read") && (isHome || (context.chatTaskId === undefined && device.id === asker.forDeviceId)),
      );
      // What a device measures of a room itself is told above; what its maker named, its doors and alarms, and whether somebody is there, are not.
      const named = reached.filter(
        (one) =>
          one.device.id !== asker.forDeviceId ||
          readable(one).some((name) => STATES_READ.includes(name)) ||
          declaredBy(one).some(({ quantity }) => !isRoomQuantity(quantity)),
      );
      return definedOnly({ devices: measuredLine(measured), reach: reachLine(named, faultsAlone), acts: actsLine(reached, itself) });
    },
    listed: (context) => remembered.get(chatOf(context)),
  };
  return reach;
}

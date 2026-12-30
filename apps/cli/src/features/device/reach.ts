import {
  comesAndGoes,
  isRoomQuantity,
  DEFAULT_WORKSPACE_ID,
  deviceKey,
  deviceOfChat,
  isHousehold,
  manifestBodies,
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
import { permittedOn, reachesDevices, type PermitRepositories } from "./permits.js";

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

export interface DeviceReach {
  readonly asker: (context: InvocationContext) => Promise<Asker>;
  /** The devices that whoever asks is told of, in the order of their handles. */
  readonly devices: (asker: Asker) => Promise<readonly ReachedDevice[]>;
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
    for (const { id, quantity } of manifest === undefined ? [] : manifestBodies(manifest).flatMap(({ readings = [] }) => readings))
      ids.set(quantity, [...(ids.get(quantity) ?? []), id]);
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
export const STATES_READ: readonly string[] = ["doors", "alarms", "presence"];
const isDoor = ({ is }: StateNow): boolean => (DOORS as readonly string[]).includes(is);
const isPresence = ({ is }: StateNow): boolean => is === "presence";
const statesOf = ({ states = [] }: WatchedDevice, which: (one: StateNow) => boolean): readonly StateNow[] => states.filter(which);

/** The boards that were approved to say who came and who left. */
const sensing = (watched: WatchedDevice): readonly (string | null)[] =>
  boardsOf(watched).filter((board) => {
    const manifest = watched.approved.get(board);
    return (
      manifest !== undefined && manifestBodies(manifest).some(({ events = [] }) => events.some(({ kind }) => PRESENCE_KINDS.includes(kind)))
    );
  });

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

/** What whoever holds `can` may read of a device, by name: quantities, `battery`, `doors`, `alarms`, `presence`. */
export function readable(reached: ReachedDevice): readonly string[] {
  const { can, approved } = reached;
  return [
    ...(can.includes("read") ? new Set(declaredBy(reached).map(({ quantity }) => quantity)) : []),
    ...(can.includes("read") && boardsOf(reached).some((board) => runsOnBattery(approved.get(board))) ? ["battery"] : []),
    ...(can.includes("read") && statesOf(reached, isDoor).length > 0 ? ["doors"] : []),
    ...(can.includes("read") && statesOf(reached, isAlarmSensor).length > 0 ? ["alarms"] : []),
    ...(can.includes("presence") && sensing(reached).length + statesOf(reached, isPresence).length > 0 ? ["presence"] : []),
  ];
}

const same = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** Whether `only` names that reading, or none is named. */
export const isAsked = ({ quantity, ids }: { readonly quantity: string; readonly ids: readonly string[] }, only?: string): boolean =>
  only === undefined || [quantity, ...ids].some((name) => same(name, only));

/**
 * What a device last said, for a model: what is too old to go by has no figure, so that none is told as if it held now. Only
 * of a board that comes and goes is the last figure given all the same, with `asOf`, when that was: `when` says it of what is
 * so old, and else it is how long ago.
 */
export function readDevice(
  reached: ReachedDevice,
  only?: string,
  when: (ageMs: number) => string = agoOf,
): Record<string, unknown> | undefined {
  const { device, can, approved } = reached;
  const lasts = lastOfBoards(reached);
  const several = device.parts.length > 1;
  const onBoard = (board: string | null) => (several && board !== null ? { board } : {});
  const age = (ageMs: number) => ({ ageS: Math.round(ageMs / 1_000), heard: agoOf(ageMs) });
  const comes = (board: string | null): boolean => comesAndGoes(approved.get(board));
  const then = (ageMs: number) => ({ asOf: when(ageMs), heard: agoOf(ageMs), status: "asOf" });
  const wants = (...names: readonly string[]): boolean => only === undefined || names.some((name) => same(name, only));

  const readings = (can.includes("read") ? declaredBy(reached) : [])
    .filter((one) => isAsked(one, only))
    .map(({ board, quantity, ids, last }) => {
      const what = { ...onBoard(board), reading: ids.join(", "), quantity };
      if (last === undefined) return { ...what, status: "unavailable" };
      if (last.stale && comes(board)) return { ...what, ...figureOf(last), ...then(last.ageMs) };
      if (last.stale) return { ...what, status: "stale", lastHeard: agoOf(last.ageMs) };
      return { ...what, ...figureOf(last), ...age(last.ageMs), status: "ok" };
    });

  const battery = (can.includes("read") && wants("battery") ? boardsOf(reached) : []).flatMap((board) => {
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
  const wantsState = ({ id, is, name }: StateNow, all: string): boolean => wants(all, id, is, ...(name === undefined ? [] : [name]));
  const doors = (can.includes("read") ? statesOf(reached, isDoor) : [])
    .filter((one) => wantsState(one, "doors"))
    .map((one) => {
      const what = { ...called(one), is: one.is };
      const { said } = one;
      if (said === undefined) return { ...what, status: "unavailable" };
      if (said.lost) return { ...what, status: "stale", lastHeard: agoOf(said.heardMs) };
      const since = said.on ? { openSince: agoOf(said.sinceMs) } : {};
      return { ...what, state: said.on ? "open" : "closed", ...since, heard: agoOf(said.heardMs), status: "ok" };
    });
  const alarmSensors = can.includes("read") ? (reached.states ?? []).filter(isAlarmSensor) : [];
  // One that sounds is told whatever else was asked of its device.
  const alarms = alarmSensors
    .filter((one) => one.said?.on === true || wantsState(one, "alarms"))
    .map((one) => {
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

  const settings = (can.includes("read") ? (reached.settings ?? []).filter(isTold) : [])
    .filter(({ setting }) => wants(setting.id))
    .map(({ setting, board, record }) => {
      const { said, wanted } = record ?? {};
      const what = { ...onBoard(board), setting: setting.id, ...("unit" in setting ? definedOnly({ unit: setting.unit }) : {}) };
      // Chosen here, and the device has not said yet that it took it.
      const waits = wanted !== undefined && wanted !== said?.value && (said?.n ?? -1) < (record?.n ?? 0) ? { wanted } : {};
      return said === undefined ? { ...what, ...waits, status: "unknown" } : { ...what, inForce: said.value, ...waits };
    });

  const found = [...readings, ...battery, ...doors, ...alarms, ...presence];
  const isKnown = found.length > alarms.length || settings.length > 0 || alarmSensors.some((one) => wantsState(one, "alarms"));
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

/** What a chat can read, as a list: `greenhouse "Big greenhouse" ["Garden"] reads temperatureC, battery; …`. Undefined when nothing. */
export function reachLine(reached: readonly ReachedDevice[]): string | undefined {
  const all = reached.flatMap((one) => {
    const reads = readable(one);
    const { handle, name, area } = one.device;
    const called = deviceKey(name) === deviceKey(handle) ? "" : ` ${JSON.stringify(name)}`;
    return reads.length === 0 ? [] : [`${handle}${called}${area === null ? "" : ` [${JSON.stringify(area)}]`} reads ${readsWords(reads)}`];
  });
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
export function findReached(reached: readonly ReachedDevice[], said: string): ReachedDevice | undefined {
  const key = deviceKey(said);
  return (
    reached.find(({ device }) => device.handle === said) ??
    reached.find(({ device: { id, handle, name } }) => [handle, id, name].some((one) => deviceKey(one) === key))
  );
}

/** The same, or a refusal that names those there are, with what `more` says of it. */
export function reachedAs(reached: readonly ReachedDevice[], said: string, more = ""): ReachedDevice {
  const found = findReached(reached, said);
  if (found !== undefined) return found;
  const others = reached.map(({ device }) => device.handle);
  throw new TaviError(
    "NOT_FOUND",
    `no device ${JSON.stringify(said)} can be reached from this chat${others.length === 0 ? "" : `; these can: ${others.join(", ")}`}${more}`,
  );
}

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
            const watched = can.length === 0 ? undefined : await look(id);
            return watched === undefined ? [] : [{ ...watched, can }];
          }),
      );
      return reached.flat().toSorted((one, other) => (one.device.handle < other.device.handle ? -1 : 1));
    },
    told: async (context, isHome) => {
      if (registry.list().length === 0) return {};
      const asker = await reach.asker(context);
      const reached = await reach.devices(asker);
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
      return definedOnly({ devices: measuredLine(measured), reach: reachLine(named), acts: actsLine(reached, itself) });
    },
    listed: (context) => remembered.get(chatOf(context)),
  };
  return reach;
}

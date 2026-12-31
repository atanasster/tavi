import { join } from "node:path";

import {
  CHAT_INSTRUCTIONS_HISTORY_MAX,
  comesAndGoes,
  DEFAULT_WORKSPACE_ID,
  DEVICE_SOCKET_FILE,
  deviceKey,
  freeDeviceHandle,
  freeDeviceName,
  HOUSEHOLD_PRINCIPAL_ID,
  isHousehold,
  keyedError,
  makersDeviceName,
  personNameKey,
  type HardwareList,
  TaviError,
  type AskingUnit,
  type BoardCable,
  type DeviceFault,
  type DeviceRecord,
  type DeviceTakers,
  type HardwareDoor,
  type HardwareFaultList,
  type HardwareFaults,
  type HardwareNumbers,
  type HardwarePayload,
  type HardwarePurpose,
  type HardwareRenamed,
  type HardwareServer,
  type HardwareUnit,
  type JoinUnit,
  type NearbyUnit,
  type PersistencePort,
  type ServedDeviceInfo,
  UNIT_SHOWN,
  UNITS_WAITING_MAX,
  VoiceCoreSchema,
  gatewayOf,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { socketPathTooLong } from "../../server/device-endpoint.js";
import type { LeftReminders } from "./left-reminders.js";
import { refusalFrom, refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import type { Door } from "../door/owner.js";
import { voicesSetUp } from "../door/speech-files.js";
import type { UnitJoiner } from "../join/owner.js";
import { soundingOf, type StateNow } from "../sensor/states.js";
import { actorOf, isPage, type Caller } from "../people/caller.js";
import type { ChatViewer } from "../tasks/access.js";
import { approvedOf } from "./declared.js";
import { factsOf } from "./facts.js";
import { hasFaultLists, type DeviceFaults, type FaultListNow } from "./faults.js";
import { giveDevice } from "./holder.js";
import type { HomePart } from "./home-part.js";
import type { HomeWatches } from "./home-watches.js";
import { DEVICE_SIGNALS_SOURCE } from "./last-heard.js";
import { manifestReviews, manifestsOf, takeHandedManifest, takeHandedUnitManifest, unitReview } from "./manifests.js";
import type { DeviceRooms } from "../sensor/change-home.js";
import { namedDeviceFolder } from "./named.js";
import type { PagesOwner } from "./pages.js";
import { permitsOf, setPermit, type PermitRepositories } from "./permits.js";
import type { DeviceRegistry } from "./registry.js";
import type { DeviceRules } from "./rules.js";
import type { DeviceSettings } from "./settings.js";

export interface HardwareDependencies {
  readonly registry: DeviceRegistry;
  readonly dataDirectory: string;
  readonly platform: NodeJS.Platform;
  /** Whether device `id`'s endpoint is open; while the owner starts, once that is known. */
  readonly answers: (id: string) => Promise<boolean>;
  /** Why what lets a board in, puts a description in force or takes a device out waits for the caller's password again. */
  readonly unproven: (password: string | undefined) => Promise<IpcRefusal | undefined>;
  /** What it, or each of its boards, says now. */
  readonly reports: (device: DeviceRecord) => Promise<ServedDeviceInfo["reports"]>;
  /** The faults the devices say they have; undefined as `pair` is. */
  readonly faults?: Pick<DeviceFaults, "of" | "matters"> | undefined;
  /** How device `id`'s doors and alarms are now; undefined as `pair` is. */
  readonly states: ((id: string) => Promise<readonly StateNow[]>) | undefined;
  /** Whether boards can dial in; undefined with no owner. */
  readonly door: () => Promise<HardwareList["door"]>;
  readonly ports: {
    /** This computer's serial ports without those of `taken`, by any name. */
    readonly free: (taken: readonly string[]) => Promise<readonly string[]>;
    /** The one of `ports` that is `port`, by any name. */
    readonly same: (port: string, ports: readonly string[]) => Promise<string | undefined>;
    /** Those the owner reads itself. */
    readonly own: readonly string[];
  };
  /** Has the door listen on a port; undefined as `pair` is. */
  readonly listening: (() => Promise<Pick<Door, "listenOn" | "listensOn" | "listenNoMore" | "carried">>) | undefined;
  /** A `tavi door serve` is running. */
  readonly doorRuns: () => Promise<boolean>;
  /** Device `id` has a sidecar of its own, connected now. */
  readonly hasSidecar: (id: string) => boolean;
  /** What a new device finds this server by, which `name` changes; undefined as `pair` is. */
  readonly server: ((name?: string | null) => Promise<IpcAnswer<HardwareServer>>) | undefined;
  /** Turns the door on, and has its program run, or turns it off; undefined as `pair` is. */
  readonly turnDoor: ((on: boolean) => Promise<HardwareDoor>) | undefined;
  /** A code for a board of device `id`, or for one in the place of `replaces`; undefined with no owner, when nobody could take the board in. */
  readonly pair: ((id: string, replaces?: string) => Promise<ReturnType<Door["pair"]>>) | undefined;
  /** What one unit joins with; undefined as `pair` is. */
  readonly ticket: Door["ticket"] | undefined;
  /** Joins units that are on the home network; undefined as `pair` is. */
  readonly joiner: UnitJoiner | undefined;
  readonly repositories: PermitRepositories & Pick<PersistencePort["repositories"], "placePurposes" | "heartbeats">;
  /** What was set at a device by whoever had it before the household did. */
  readonly left?: LeftReminders;
  /** Whom the devices answer as. */
  readonly whose: {
    readonly holderOf: (device: DeviceRecord) => string;
    /** Whether people have accounts here (`tavi hub on`). */
    readonly accountsOn: () => Promise<boolean>;
    /** Whether a turn runs, or waits for somebody, in the chat a device speaks in now. */
    readonly answersNow: (id: string) => Promise<boolean>;
    /** Has the chat a device speaks in now go on as a new one would; undefined where nothing was said to it yet. */
    readonly afresh: (id: string) => Promise<boolean | undefined>;
  };
  /** The tools there are, by id; none with no owner. */
  readonly tools: () => readonly string[];
  /** What the devices set off by themselves; undefined as `pair` is. */
  readonly rules: Pick<DeviceRules, "shown" | "offers" | "add" | "remove"> | undefined;
  /** What the devices are set to; undefined as `pair` is. */
  readonly settings: Pick<DeviceSettings, "shown" | "change"> | undefined;
  /** The rooms of the home, which a device stands in one of. */
  readonly rooms: DeviceRooms;
  /** The devices among the home's sensors; undefined as `pair` is. */
  readonly home: HomePart | undefined;
  /** Its doors, alarms and presence sensors among them; undefined as `pair` is. */
  readonly watches: HomeWatches | undefined;
  /** The pages of what somebody asked a device for; undefined as `pair` is. */
  readonly pages: Pick<PagesOwner, "shown" | "change"> | undefined;
  readonly now: () => string;
  /** The person who asks: a device they let in may be asked about in their chats. */
  readonly by: string | undefined;
  /** What of others' they may see, as of chats. */
  readonly sees: Pick<ChatViewer, "ownOnly" | "admin">;
}

/** The board unit `unitId` was before it was reset: the one it was last, where it was more than one. */
function placeBefore(registry: DeviceRegistry, unitId: string): HardwareUnit["was"] {
  const places = registry
    .list()
    .flatMap(({ id, parts }) =>
      parts.flatMap(({ part, unitId: its, goneAt }) => (its === unitId && goneAt !== null ? [{ device: id, board: part, goneAt }] : [])),
    );
  const last = places.sort((one, other) => other.goneAt.localeCompare(one.goneAt))[0];
  return last === undefined ? undefined : { device: last.device, board: last.board };
}

/** What they are put in order by, the greatest first. */
const shownAs = ({ goneSince, firstSeen }: DeviceFault): string => `${goneSince ?? "9"} ${firstSeen}`;

/** A list of faults as a page and the terminal show it: those that are there first, and then the last to go. */
function faultListShown({ board, id, title, about, level, made, read }: FaultListNow): HardwareFaultList {
  return {
    ...{ board, id, title, level },
    ...definedOnly({ about, made: made === level ? undefined : made }),
    read: read.map(({ from, readAt, more, faults }) => ({
      from,
      at: readAt,
      ...(more ? { more: true as const } : {}),
      faults: faults
        .toSorted((one, other) => shownAs(other).localeCompare(shownAs(one)))
        .map(({ code, firstSeen, lastSeen, goneSince, timesBack }) => ({ code, firstSeen, lastSeen, goneSince, timesBack })),
    })),
  };
}

/** `hardware`: the devices the owner serves, for whoever runs this computer. */
export async function hardwareCommand(deps: HardwareDependencies, payload: HardwarePayload, caller: Caller): Promise<IpcAnswer<unknown>> {
  const { registry } = deps;
  // Who may approve at all is the host's to say: whoever holds a page's sign-in could then approve on a device.
  if (payload.action === "approvals" && isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.hardware.terminalOnly");
  // A port is a file of this computer's, and what is on it is trusted for being there.
  if (payload.action === "plug" && isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.hardware.plugAtTerminal");
  /**
   * Why a device, or a board of one, is not taken out before whoever asks was told of an alarm of its that sounds. A board that
   * takes the place of one under its name takes over its alarm, until it says how its own sensor is.
   */
  const stillSounds = async ({
    id,
    board,
    sounding,
  }: {
    readonly id: string;
    readonly board?: string;
    readonly sounding?: true | undefined;
  }): Promise<IpcRefusal | undefined> => {
    if (sounding === true || registry.get(id) === undefined) return undefined;
    const sounds = soundingOf((await deps.states?.(id)) ?? []).filter((one) => board === undefined || one.board === board);
    const isOfSeveral = (registry.get(id)?.parts.length ?? 0) > 1;
    const sensors = sounds
      .map(({ board: on, id: sensor, name, room }) =>
        [name ?? (isOfSeveral && on !== null ? `${on}/${sensor}` : sensor), ...(room === undefined ? [] : [room])].join(", "),
      )
      .join("; ");
    if (sounds.length === 0) return undefined;
    const { error } = refuseKeyed("CONFLICT", "error.hardware.alarmSounds", { id, sensors });
    // By this a page tells it from any other refusal, and asks once more with their names.
    return { ok: false, error: { ...error, details: { sounding: sensors } } };
  };
  /** Whether the heartbeat of who asks tells them of the devices: nothing else says that one is missed. */
  const isTold = async (): Promise<boolean> => {
    const config = deps.by === undefined ? undefined : (await deps.repositories.heartbeats.get(DEFAULT_WORKSPACE_ID, deps.by))?.config;
    return config?.enabled === true && !config.disabledSources.includes(DEVICE_SIGNALS_SOURCE);
  };
  /** Whether what is in force says that `device` comes and goes, and since when it is away as far as an owner that serves it knows. */
  const comesNow = async (
    device: DeviceRecord,
    { answers, connected, reports }: Pick<ServedDeviceInfo, "answers" | "connected" | "reports">,
  ): Promise<ServedDeviceInfo["comes"]> => {
    const approved = await approvedOf(registry, device);
    if (![...approved.values()].some(comesAndGoes)) return undefined;
    const here = [
      ...device.parts.flatMap(({ part, seenAt }) => (seenAt !== null && comesAndGoes(approved.get(part)) ? [seenAt] : [])),
      ...reports.flatMap(({ board, readings }) => (comesAndGoes(approved.get(board)) ? readings.map(({ at }) => at) : [])),
    ].toSorted();
    return definedOnly({
      awaySince: answers && !connected ? here.at(-1) : undefined,
      untold: (await isTold()) ? undefined : (true as const),
    });
  };
  const shown = async (device: DeviceRecord): Promise<ServedDeviceInfo> => {
    const reports = await deps.reports(device);
    const now = {
      answers: await deps.answers(device.id),
      // Only a board that is connected tells how it is.
      connected: device.parts.length === 0 ? deps.hasSidecar(device.id) : reports.some(({ health }) => health !== undefined),
    };
    return {
      ...device,
      manifests: await manifestsOf(registry, device),
      reports,
      folder: namedDeviceFolder(deps.dataDirectory, device.id),
      ...now,
      ...definedOnly({ comes: await comesNow(device, { ...now, reports }) }),
      ...((await hasFaults(device)) ? { hasFaults: true as const } : {}),
    };
  };
  const hasFaults = async (device: DeviceRecord): Promise<boolean> => hasFaultLists(await approvedOf(registry, device));
  const { ownOnly, admin } = deps.sees;
  const isMember = ownOnly && admin !== true;
  const holderOfId = (id: string): string | undefined => {
    const device = registry.get(id);
    return device === undefined ? undefined : deps.whose.holderOf(device);
  };
  /**
   * Whom device `id` belongs to, for whoever may say what only its holder says: of the household's an admin, of a person's
   * own that person alone. Else why not.
   */
  const heldBy = (id: string): { readonly ok: true; readonly holder: string } | IpcRefusal => {
    const holder = holderOfId(id);
    // Somebody else's is not there for a member, as in their sidebar.
    if (holder === undefined || (isMember && holder !== deps.by && !isHousehold(holder)))
      return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
    if (holder === deps.by) return { ok: true, holder };
    if (!isHousehold(holder)) return refuseKeyed("NOT_AUTHORIZED", "error.hardware.onlyItsHolder");
    return isMember ? refuseKeyed("NOT_AUTHORIZED", "error.hardware.adminsSet") : { ok: true, holder };
  };
  /** Who a device could be given to beside the household: with no accounts, the main admin alone. */
  const takers = async (): Promise<DeviceTakers> => {
    const accountsOn = await deps.whose.accountsOn();
    const people = await deps.repositories.people.list(DEFAULT_WORKSPACE_ID);
    return {
      accountsOn,
      people: people
        .filter(({ primary, state }) => primary || (accountsOn && state === "active"))
        .map(({ principalId: id, name }) => ({ id, name })),
    };
  };
  /** One that comes while people have accounts is the household's by that: nobody's in particular is what it was before they had. */
  const sharedFromTheStart = async (device: DeviceRecord): Promise<DeviceRecord> =>
    (await deps.whose.accountsOn()) ? await registry.belongs(device.id, HOUSEHOLD_PRINCIPAL_ID) : device;
  /** Whom a person means: `household`, or one of those by their id or name. One nobody has is refused when it is given. */
  const meant = async (who: string): Promise<string> => {
    const { people } = await takers();
    if (isHousehold(who) || people.some(({ id }) => id === who)) return who;
    const key = personNameKey(who);
    const named = people.find(({ name }) => personNameKey(name) === key);
    if (named === undefined) throw keyedError("NOT_FOUND", "error.hardware.nobodyToGive");
    return named.id;
  };
  const changed = async (device: Promise<DeviceRecord>): Promise<IpcAnswer<unknown>> => ({
    ok: true,
    result: { device: await shown(await device) },
  });
  /** Why device `id` takes no boards: one watch each, and a board's would take the reminders and cards from its sidecar. */
  const takesNoBoards = (id: string): IpcRefusal | undefined => {
    const device = registry.get(id);
    if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
    return device.parts.length === 0 && deps.hasSidecar(id) ? refuseKeyed("CONFLICT", "error.hardware.hasSidecar", { id }) : undefined;
  };
  // Said now, and not by an owner that then serves without it.
  const tooLong = (id: string): TaviError | undefined =>
    deps.platform === "win32"
      ? undefined
      : socketPathTooLong(join(namedDeviceFolder(deps.dataDirectory, id), DEVICE_SOCKET_FILE), "The device folder", "id, or --data-dir");
  /** The id a device is given, or one made of its name. */
  const idOf = (given: string | undefined, name: string): string => {
    const taken = registry.list().map((device) => deviceKey(device.id));
    const id = given ?? freeDeviceHandle(name, taken);
    const refused = tooLong(id);
    if (refused === undefined) return id;
    // Whoever gave the name alone cannot give a shorter id.
    const short = given === undefined ? freeDeviceHandle("", taken) : undefined;
    if (short === undefined || tooLong(short) !== undefined) throw refused;
    return short;
  };
  /** The ports no board is on, of a device's or one that waits. */
  const freePorts = async (): Promise<readonly string[]> => {
    const boards = [...registry.list().flatMap(({ parts }) => parts), ...(await registry.units())];
    const taken = boards.flatMap(({ cable }) => (cable === null ? [] : [cable.port]));
    const carried = (await deps.listening?.())?.carried() ?? [];
    return [...(await deps.ports.free([...deps.ports.own, ...taken])), ...carried.filter((port) => !taken.includes(port))];
  };
  /** Why nothing can be behind the board that this port names, if nothing can: it is not there, or is on a cable itself. */
  const notCarried = (port: string): IpcAnswer<never> | undefined => {
    const gateway = gatewayOf(port);
    if (gateway === undefined) return undefined;
    const { deviceId: id, part: board } = gateway;
    return registry.get(id)?.parts.some(({ part, cable }) => part === board && cable === null) === true
      ? undefined
      : refuseKeyed("NOT_FOUND", "error.hardware.noBoard", { id, board });
  };
  const listen = async (cable: BoardCable): Promise<IpcAnswer<unknown>> => {
    const lost = notCarried(cable.port);
    if (lost !== undefined) return lost;
    if (deps.platform === "win32" && gatewayOf(cable.port) === undefined) return refuseKeyed("UNSUPPORTED", "error.hardware.noCables");
    if (deps.listening === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
    const { port } = cable;
    const { same, own } = deps.ports;
    if ((await same(port, own)) !== undefined) return refuseKeyed("CONFLICT", "error.hardware.portOwn", { port });
    const given = new Map(
      registry
        .list()
        .flatMap(({ id, parts }) => parts.flatMap((one) => (one.cable === null ? [] : [[one.cable.port, `${id}/${one.part}`]]))),
    );
    const holder = given.get((await same(port, [...given.keys()])) ?? "");
    if (holder !== undefined) return refuseKeyed("CONFLICT", "error.hardware.portTaken", { port, board: holder });
    // A port is a file of this computer's: a page names one of those it was shown, and no other.
    if (isPage(caller) && !(await freePorts()).includes(port)) return refuseKeyed("NOT_FOUND", "error.hardware.noPort", { port });
    const door = await deps.listening();
    const units = await registry.units();
    const waiting = units.flatMap((unit) => (unit.cable === null ? [] : [unit.cable.port]));
    // One port is read once: by the name that it is known by already.
    const known = await same(port, [...waiting, ...door.listensOn()]);
    if (units.length >= UNITS_WAITING_MAX && (known === undefined || !waiting.includes(known)))
      return refuseKeyed("CONFLICT", "error.hardware.tooManyUnits", { most: String(UNITS_WAITING_MAX) });
    return door.listenOn({ ...cable, port: known ?? port });
  };
  const accept = async (asked: Extract<HardwarePayload, { readonly action: "accept" }>): Promise<IpcAnswer<unknown>> => {
    const { into, replaces, digest } = asked;
    const shownId = asked.unit.slice(0, UNIT_SHOWN);
    const unit = (await registry.units()).find(({ id }) => id === asked.unit);
    if (unit === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.noUnit", { unit: shownId });
    const review = await unitReview(registry, unit);
    // One this release cannot read is approved by nobody, and holds the board up no more than one it has yet to send.
    const readable = review?.declares === undefined ? undefined : review;
    if (asked.cameAt !== unit.cameAt || digest !== readable?.digest)
      return refuseKeyed("CONFLICT", "error.hardware.unitNotSeen", { unit: shownId });
    if (readable?.texts.some(({ marked }) => marked) === true && asked.marked !== true)
      return refuseKeyed("CONFLICT", "error.hardware.unitMarked", { unit: shownId });
    const taken = into === undefined ? undefined : takesNoBoards(into);
    if (taken !== undefined) return taken;
    const board = asked.board ?? replaces ?? unit.client;
    const refused =
      (into === undefined || replaces === undefined || board === replaces
        ? undefined
        : await stillSounds({ id: into, board: replaces, sounding: asked.sounding })) ?? (await deps.unproven(asked.password));
    if (refused !== undefined) return refused;
    const belongs = asked.belongs === undefined || into !== undefined ? undefined : await meant(asked.belongs);
    const place = { cameAt: unit.cameAt, board, replaces, approves: digest };
    /** What was said of keeping as it was let in: with an older caller nothing was, and it stays as it is. */
    const keptAs = async (device: DeviceRecord): Promise<DeviceRecord> =>
      asked.keepsSaid === undefined ? device : await registry.away(device.id, { keepsSaid: asked.keepsSaid });
    if (into !== undefined)
      return { ok: true, result: { device: await shown(await keptAs(await registry.accept(unit.id, { ...place, into }))), board } };
    const name =
      asked.name ??
      freeDeviceName(
        makersDeviceName(readable, unit.client),
        registry.list().map((device) => device.name),
      );
    if (asked.area !== undefined) await deps.rooms.check(asked.area);
    const accepted = await registry.accept(unit.id, {
      ...place,
      into: { id: idOf(asked.id, name), name, about: asked.about, by: deps.by },
    });
    // Once it is in: a room that is new is not to stay behind where it was refused.
    const device = await keptAs(asked.area === undefined ? accepted : await stands(accepted.id, asked.area));
    const given = belongs === undefined ? await sharedFromTheStart(device) : await registry.belongs(device.id, belongs);
    return { ok: true, result: { device: await shown(given), board } };
  };
  /** Has a device stand in the room that is meant, which somebody may rename at that moment. */
  const stands = async (id: string, said: string): Promise<DeviceRecord> => {
    const device = await registry.place(id, await deps.rooms.meant(said));
    const { area } = device;
    return area === null || (await deps.rooms.names()).includes(area) ? device : await registry.place(id, await deps.rooms.meant(said));
  };
  /** The devices a person approved the description for that a unit says it has. */
  const sameAs = ({ manifest }: JoinUnit): readonly string[] =>
    registry
      .list()
      .filter(({ manifests }) => manifests.some(({ approved }) => approved !== null && approved.digest === manifest?.digest))
      .map(({ id }) => id);
  /** Whether a unit came here since: it was brought in another way than by its request, and asks no more though it was heard a moment ago. */
  const comings = async (): Promise<(unit: string, sinceMs: number) => boolean> => {
    const came = [
      ...(await registry.units()).map(({ id, cameAt }) => ({ id, at: cameAt })),
      ...registry.list().flatMap(({ parts }) => parts.map(({ unitId, addedAt }) => ({ id: unitId, at: addedAt }))),
    ];
    return (unit, sinceMs) => came.some(({ id, at }) => id === unit && Date.parse(at) >= sinceMs);
  };
  const joinUnit = async ({
    at,
    unit,
    code,
    number,
    password,
  }: Extract<HardwarePayload, { readonly action: "join" }>): Promise<IpcAnswer<unknown>> => {
    const { joiner, ticket } = deps;
    if (joiner === undefined || ticket === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
    const refused = await deps.unproven(password);
    if (refused !== undefined) return refused;
    // Before a code is tried: there would be nothing to hand over, or nobody there when the unit comes with it.
    const door = await deps.door();
    if (door === "off" || door === "unheard") return refuseKeyed("CONFLICT", `error.door.${door}`);
    let none: IpcRefusal | undefined;
    try {
      const result = await joiner.join({ at, unit, code, number }, async () => {
        const made = await ticket();
        if (made.ok) return made.result.ticket;
        none = made;
        throw new TaviError("UNAVAILABLE", "there is no ticket to hand over");
      });
      return { ok: true, result };
    } catch (error) {
      if (none !== undefined) return none;
      throw error;
    }
  };
  /** What a device says is wrong with it, once what was asked to be changed is. */
  const faultsOf = async ({
    id,
    board,
    list,
    level,
    keeps,
  }: Extract<HardwarePayload, { readonly action: "faults" }>): Promise<IpcAnswer<unknown>> => {
    const found = registry.get(id);
    if (found === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
    if (deps.faults === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.faultsNeedOwner");
    const approved = await approvedOf(registry, found);
    if (!hasFaultLists(approved)) return refuseKeyed("CONFLICT", "error.hardware.noFaults", { id });
    if (level !== undefined) {
      const all = (await deps.faults.of(found, approved))?.lists ?? [];
      const meant = all.filter((one) => one.id === list && (board === undefined || one.board === board));
      const [one] = meant;
      if (one === undefined || meant.length > 1)
        return refuseKeyed("NOT_FOUND", "error.hardware.whichFaults", {
          id,
          lists: all.map((other) => (other.board === null ? other.id : `${other.board}/${other.id}`)).join(", "),
        });
      await deps.faults.matters(id, { board: one.board, list: one.id }, level);
    }
    const device = keeps === undefined ? found : await registry.away(id, { keepsFaults: keeps });
    const now = await deps.faults.of(device, approved);
    if (now?.unread === true) return refuseKeyed("UNAVAILABLE", "error.hardware.faultsUnread", { id });
    return { ok: true, result: { device: await shown(device), lists: (now?.lists ?? []).map(faultListShown) } satisfies HardwareFaults };
  };
  try {
    switch (payload.action) {
      case "list":
        return {
          ok: true,
          result: {
            devices: await Promise.all(registry.list().map(shown)),
            ...definedOnly({ door: await deps.door() }),
            takers: await takers(),
            rooms: await deps.rooms.names(),
          },
        };
      case "show": {
        const device = registry.get(payload.id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id: payload.id });
        return {
          ok: true,
          result: {
            device: await shown(device),
            reviews: await manifestReviews(registry, device),
            voices: voicesSetUp(deps.dataDirectory),
            tools: deps
              .tools()
              .filter((id) => VoiceCoreSchema.safeParse([id]).success)
              .sort(),
            permits: await permitsOf(deps.repositories, registry.list(), { id: device.id, hasFaults: await hasFaults(device) }),
            whose: { ...(await takers()), answersAs: deps.whose.holderOf(device) },
            left: deps.by === undefined ? [] : ((await deps.left?.left(device.id, deps.by)) ?? []),
          },
        };
      }
      case "facts": {
        const { id } = payload;
        const device = registry.get(id);
        const holder = device === undefined ? undefined : deps.whose.holderOf(device);
        // Somebody else's is not there for a member, as in their sidebar.
        if (device === undefined || (isMember && holder !== deps.by && !isHousehold(holder)))
          return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        const { watches } = deps;
        const sources = {
          registry,
          shown,
          watches: watches === undefined ? undefined : async () => (await watches(device, { action: "watches", id })).watches,
        };
        return { ok: true, result: await factsOf(sources, device, isMember && isHousehold(holder)) };
      }
      case "permit": {
        const { id, who, can } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        const of = { id, hasFaults: await hasFaults(device) };
        const permits = await setPermit(deps.repositories, registry.list(), { device: of, who, can }, deps.now());
        return { ok: true, result: { device: await shown(device), permits } };
      }
      case "settings":
      case "set": {
        const { id } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        if (deps.settings === undefined) return refuseKeyed("UNAVAILABLE", "error.settings.needOwner");
        if (payload.action === "set") await deps.settings.change(device, payload);
        return { ok: true, result: { device: await shown(device), ...(await deps.settings.shown(device)) } };
      }
      case "home":
      case "room":
      case "remember":
      case "screen":
      case "comfortable":
      case "measure":
      case "correct": {
        const { id } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        if (deps.home === undefined || deps.settings === undefined) return refuseKeyed("UNAVAILABLE", "error.home.needOwner");
        if (payload.action === "measure") {
          const value = await deps.home.measure(device, payload);
          return { ok: true, result: { device: await shown(device), value } };
        }
        if (payload.action === "correct") {
          const corrected = await deps.home.correct(device, payload);
          return { ok: true, result: { device: await shown(device), ...(await deps.settings.shown(device)), ...corrected } };
        }
        return { ok: true, result: { device: await shown(device), ...(await deps.home.home(device, payload)) } };
      }
      case "watches":
      case "place": {
        const { id } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        if (deps.watches === undefined) return refuseKeyed("UNAVAILABLE", "error.home.needOwner");
        return { ok: true, result: { device: await shown(device), ...(await deps.watches(device, payload)) } };
      }
      case "pages":
      case "page":
      case "remove-page": {
        const { id } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        if (deps.pages === undefined) return refuseKeyed("UNAVAILABLE", "error.pages.needOwner");
        if (payload.action !== "pages") {
          const { page } = payload;
          const to = payload.action === "page" ? { name: payload.name } : ("remove" as const);
          if (!deps.pages.change(id, page, to)) return refuseKeyed("NOT_FOUND", "error.pages.unknown", { id, page });
        }
        return { ok: true, result: { device: await shown(device), ...deps.pages.shown(id) } };
      }
      case "rules":
      case "add-rule":
      case "remove-rule": {
        const { id } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        if (deps.rules === undefined) return refuseKeyed("UNAVAILABLE", "error.rules.needOwner");
        if (payload.action === "add-rule") await deps.rules.add(device, payload.rule, deps.by);
        if (payload.action === "remove-rule" && !(await deps.rules.remove(id, payload.rule)))
          return refuseKeyed("NOT_FOUND", "error.rules.unknown", { id, rule: payload.rule });
        return {
          ok: true,
          result: {
            device: await shown(device),
            rules: await deps.rules.shown(id, deps.by),
            offers: await deps.rules.offers(device, deps.by),
          },
        };
      }
      case "add": {
        const { id, name } = payload;
        if (id === undefined && name === undefined) return refuseKeyed("INVALID_INPUT", "error.hardware.badName");
        return await changed(registry.add(idOf(id, name ?? ""), name, deps.by).then(sharedFromTheStart));
      }
      case "rename": {
        const { id, name } = payload;
        if (!isMember) return await changed(registry.rename(id, name));
        const held = heldBy(id);
        if (!held.ok) return held;
        try {
          const renamed = await registry.rename(id, name);
          return { ok: true, result: { id, name: renamed.name } satisfies HardwareRenamed };
        } catch (error) {
          // Which device has it may be somebody else's, which a member hears nothing of.
          if (TaviError.from(error).code === "CONFLICT") return refuseKeyed("CONFLICT", "error.hardware.nameUsed");
          throw error;
        }
      }
      case "purpose": {
        const { id, text, expectedRevision, expectedHolder, history } = payload;
        const held = heldBy(id);
        if (!held.ok) return held;
        if (expectedHolder !== undefined && expectedHolder !== held.holder) return refuseKeyed("CONFLICT", "error.hardware.changedHands");
        const place = { kind: "device", id, principalId: held.holder } as const;
        const { placePurposes } = deps.repositories;
        const current =
          text === undefined || expectedRevision === undefined
            ? await placePurposes.current(place)
            : await placePurposes.record({
                ...place,
                text: text.trim() === "" ? "" : text,
                author: actorOf(caller),
                expectedRevision,
                now: deps.now(),
              });
        const revisions = history === true ? [...(await placePurposes.history(place, CHAT_INSTRUCTIONS_HISTORY_MAX))] : undefined;
        const result: HardwarePurpose = {
          id,
          holder: held.holder,
          revision: current?.revision ?? 0,
          current: current ?? null,
          ...definedOnly({ revisions }),
        };
        return { ok: true, result };
      }
      case "fresh": {
        const { id } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        // A device that is somebody's own speaks in a chat of theirs.
        const holder = deps.whose.holderOf(device);
        if (!isHousehold(holder) && holder !== deps.by) return refuseKeyed("NOT_AUTHORIZED", "error.task.onlyItsPerson");
        const begun = await deps.whose.afresh(id);
        if (begun === undefined) return refuseKeyed("CONFLICT", "error.hardware.notSpokenTo", { name: device.name });
        if (!begun) return refuseKeyed("CONFLICT", "error.chat.notAfresh");
        return { ok: true, result: { device: await shown(device) } };
      }
      case "area": {
        const { id, area } = payload;
        // Before a room is added for it.
        if (registry.get(id) === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        return await changed(area === null ? registry.place(id, null) : stands(id, area));
      }
      case "about":
        return await changed(registry.tell(payload.id, payload.about));
      case "belongs": {
        const { id, to, keepPurpose = false } = payload;
        const { answersNow } = deps.whose;
        // Whoever may not read what one person wrote for it cannot hand it on either.
        const held = keepPurpose ? heldBy(id) : undefined;
        if (held?.ok === false) return held;
        const from = holderOfId(id);
        // `meant` found them here, or it was refused.
        const given = await giveDevice({ registry, isHere: () => true, answersNow }, id, to === null ? null : await meant(to));
        const holder = deps.whose.holderOf(given);
        // What is in force is its holder's alone, so nothing of the last one's is read even before this is written.
        if (from !== undefined && from !== holder)
          await deps.repositories.placePurposes.handOver({ kind: "device", id }, { from, to: holder, keep: keepPurpose });
        return await changed(Promise.resolve(given));
      }
      case "give-reminders": {
        const { id, reminders } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        if (deps.left === undefined || deps.by === undefined) return refuseKeyed("UNAVAILABLE", "error.settings.needOwner");
        // Given to a person since its page was read: nothing is the household's to say there.
        if (!isHousehold(deps.whose.holderOf(device))) return refuseKeyed("CONFLICT", "error.hardware.notShared", { name: device.name });
        await deps.left.give(id, deps.by, reminders);
        return await changed(Promise.resolve(device));
      }
      case "speech": {
        const { id, language, voice, tools } = payload;
        // Those of a device with a sidecar of its own are in it: nobody here knows them.
        if (typeof voice === "string" && (registry.get(id)?.parts.length ?? 0) > 0) {
          const names = voicesSetUp(deps.dataDirectory).map(({ name }) => name);
          if (!names.includes(voice))
            return names.length === 0
              ? refuseKeyed("INVALID_INPUT", "error.hardware.noVoices", { voice })
              : refuseKeyed("INVALID_INPUT", "error.hardware.noVoice", { voice, voices: names.join(", ") });
        }
        return await changed(registry.speaks(id, { language, voice, tools }));
      }
      case "shows":
        return await changed(registry.show(payload.id, { always: payload.shows, asked: payload.asked }));
      case "button": {
        const { id, button, say, lang = null, on = "hold" } = payload;
        return await changed(say === null ? registry.askNothing(id, button) : registry.ask(id, { button, say, lang, on }));
      }
      case "away": {
        const { id, missedAfterDays, keepsSaid } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        const isComing = [...(await approvedOf(registry, device)).values()].some(comesAndGoes);
        if (!isComing && missedAfterDays !== undefined) return refuseKeyed("CONFLICT", "error.hardware.staysHere", { id });
        if (!isComing && !(await hasFaults(device))) return refuseKeyed("CONFLICT", "error.hardware.keepsNothing", { id });
        return await changed(registry.away(id, definedOnly({ missedAfterDays, keepsSaid })));
      }
      case "faults":
        return await faultsOf(payload);
      case "approvals":
        return await changed(registry.setApprovals(payload.id, payload.on));
      case "remove":
        return (await stillSounds(payload)) ?? (await deps.unproven(payload.password)) ?? (await changed(registry.remove(payload.id)));
      case "forget":
        return (
          (await stillSounds(payload)) ??
          (await deps.unproven(payload.password)) ??
          (await changed(registry.removeBoard(payload.id, payload.board)))
        );
      case "plug": {
        if (deps.platform === "win32" && gatewayOf(payload.cable.port) === undefined)
          return refuseKeyed("UNSUPPORTED", "error.hardware.noCables");
        const taken = takesNoBoards(payload.id);
        if (taken !== undefined) return taken;
        const lost = notCarried(payload.cable.port);
        if (lost !== undefined) return lost;
        const { device, part } = await registry.plug(payload.id, payload.cable, payload.board);
        return { ok: true, result: { device: await shown(device), board: part, running: await deps.doorRuns() } };
      }
      case "ports":
        return { ok: true, result: { ports: await freePorts() } };
      case "listen":
        return await listen(payload.cable);
      case "describe-unit":
        await takeHandedUnitManifest(registry, payload.unit, payload.text);
        return { ok: true, result: { unit: payload.unit } };
      case "describe":
        return await changed(takeHandedManifest(registry, payload.id, payload.board, payload.text));
      case "approve": {
        const { id, board = null, digest } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        const review = (await manifestReviews(registry, device)).find((one) => one.board === board && one.digest === digest);
        if (review === undefined || review.state === "approved") return refuseKeyed("CONFLICT", "error.hardware.anotherWaits", { id });
        const which = board === null ? id : `${id}/${board}`;
        if (review.declares === undefined) return refuseKeyed("CONFLICT", "error.hardware.unreadable", { id: which });
        if (review.texts.some(({ marked }) => marked) && payload.marked !== true)
          return refuseKeyed("CONFLICT", "error.hardware.marked", { id, which });
        const refused = await deps.unproven(payload.password);
        if (refused !== undefined) return refused;
        // Before it is in force: nothing is kept of one whose person said so with their approval.
        if (payload.keepsSaid !== undefined) await registry.away(id, { keepsSaid: payload.keepsSaid });
        return await changed(registry.approve(id, board, digest));
      }
      case "pair": {
        const device = registry.get(payload.id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id: payload.id });
        if (deps.pair === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        const taken = takesNoBoards(device.id);
        if (taken !== undefined) return taken;
        const { replaces } = payload;
        if (replaces !== undefined && !device.parts.some(({ part }) => part === replaces))
          return refuseKeyed("NOT_FOUND", "error.hardware.noBoard", { id: device.id, board: replaces });
        // What it calls itself is known only once it comes with the code.
        const refused =
          (replaces === undefined ? undefined : await stillSounds({ id: device.id, board: replaces, sounding: payload.sounding })) ??
          (await deps.unproven(payload.password));
        if (refused !== undefined) return refused;
        const code = await deps.pair(device.id, replaces);
        if (!code.ok) return code;
        return { ok: true, result: { device: await shown(device), ...code.result } };
      }
      case "nearby": {
        if (deps.joiner === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        const units = (await deps.joiner.nearby(payload.at)).map((unit): NearbyUnit => ({ ...unit, sameAs: sameAs(unit.says) }));
        return { ok: true, result: { units } };
      }
      case "server":
        return deps.server === undefined ? refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner") : await deps.server(payload.name);
      case "door": {
        if (deps.turnDoor === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        return (await deps.unproven(payload.password)) ?? { ok: true, result: await deps.turnDoor(payload.on) };
      }
      case "asking":
      case "turn-away": {
        const { joiner } = deps;
        if (payload.action === "turn-away") {
          if (joiner === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
          joiner.turnAway(payload);
        }
        const cameSince = await comings();
        // With no owner nobody can ask.
        const units = (joiner?.asking() ?? [])
          .filter(({ says, sinceMs }) => !cameSince(says.unit, sinceMs))
          .map(({ at, says, sinceMs }): AskingUnit => ({ at, says, sameAs: sameAs(says), since: new Date(sinceMs).toISOString() }));
        return { ok: true, result: { units } };
      }
      case "numbers": {
        const { joiner } = deps;
        if (joiner === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        if (payload.none === true) joiner.noneOfThem(payload);
        return { ok: true, result: { numbers: joiner.numbers(payload) } satisfies HardwareNumbers };
      }
      case "join":
        return await joinUnit(payload);
      case "ticket":
        if (deps.ticket === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        return (await deps.unproven(payload.password)) ?? (await deps.ticket(payload.board));
      case "units": {
        const units = (await registry.units()).map(
          async (unit): Promise<HardwareUnit> => ({
            ...unit,
            ...definedOnly({ review: await unitReview(registry, unit), was: placeBefore(registry, unit.id) }),
          }),
        );
        return { ok: true, result: { units: await Promise.all(units) } };
      }
      case "accept":
        return await accept(payload);
      case "decline": {
        // First, so that nothing comes back there as it goes.
        const port = (await registry.units()).find(({ id }) => id === payload.unit)?.cable?.port;
        if (port !== undefined) (await deps.listening?.())?.listenNoMore(port);
        await registry.decline(payload.unit);
        return { ok: true, result: { unit: payload.unit } };
      }
    }
  } catch (error) {
    if (error instanceof TaviError) return refusalFrom(error);
    throw error;
  }
}

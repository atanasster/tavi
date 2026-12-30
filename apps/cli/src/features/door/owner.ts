import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  DEFAULT_DOOR_PORT,
  HubListenSchema,
  hostAndPort,
  HubPortSchema,
  LinkNameSchema,
  type BoardCable,
  type DeviceHealth,
  type DevicePart,
  type DoorAdmission,
  type DoorAsked,
  type DoorRevealed,
  type DoorCable,
  type DoorName,
  type DoorPayload,
  type DoorRenewal,
  type DoorState,
  type DoorStatus,
  type HardwareListening,
  type HardwarePairing,
  type HardwareServer,
  type HardwareTicket,
  type HubListen,
  SERVER_NAME_MAX_BYTES,
  ServerNameSchema,
  UNIT_SHOWN,
  controllerName,
  gatewayOf,
  serverNameOf,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { isLoopbackHostname, serialLock } from "@tavi/node-kit";
import type { IpcConnection } from "@tavi/runtime";

import { createFollowers, type Follower } from "../../shared/followers.js";
import { jsonOf } from "../../shared/json-of.js";
import { createPairingCodes } from "../../shared/pairing-codes.js";
import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { serverIdOf } from "../../shared/server-id.js";
import { HOST_ADDRESSES, homeAddresses, isPrivateAddress, type HostAddresses } from "../hub/addresses.js";
import { HOUSEHOLD_ROOT_REF, type WritableCredentialStore } from "../credentials/store.js";
import { isPage, type Caller } from "../people/caller.js";
import { takeUnitManifest } from "../device/manifests.js";
import type { DeviceRegistry } from "../device/registry.js";
import { makeRoot, rootDer, rootDigest, signDoor, type HouseholdRoot } from "./certificates.js";
import { createTickets } from "./tickets.js";
import type { UnitJoiner } from "../join/owner.js";

/**
 * Whether boards may dial in, and where: the owner's settings, in its database, which outlast both processes. The owner
 * opens no socket. `tavi door serve` watches it, asks for the state and a certificate, and says where it listens.
 */

const ON_SETTING = "door.on";
/** A JSON array of addresses; absent or `auto`, whatever this computer has on a home network. */
const LISTEN_SETTING = "door.listen";
const PORT_SETTING = "door.port";
/** What a person has new devices list it as; absent or empty, a name made of that id. */
const NAME_SETTING = "door.name";

/** The root as it is kept, with the one that is to take its place once the boards trust both. */
interface KeptRoot extends HouseholdRoot {
  readonly next?: HouseholdRoot;
}

/** How often this computer's own addresses are looked at again: a laptop changes networks, a router its leases. */
const LOOK_EVERY_MS = 30_000;
/** This many of them left out: the computer slept. */
const LOOKS_MISSED = 4;

export interface DoorOptions {
  readonly settings: {
    readonly get: (key: string) => Promise<string | undefined>;
    readonly set: (key: string, value: string) => Promise<void>;
  };
  /** Where the household's root is kept (`createDoorSecretStore`): every board that joined trusts it alone. */
  readonly secrets: Pick<WritableCredentialStore, "getSecret" | "setSecret">;
  /** Whose boards dial in. Absent for a command run with no owner, when none does. */
  readonly devices?: Pick<
    DeviceRegistry,
    | "list"
    | "get"
    | "admit"
    | "recognise"
    | "arrivedOn"
    | "comesOnCable"
    | "onChange"
    | "awaits"
    | "waitingUnit"
    | "wasHere"
    | "describeUnit"
    | "onSettled"
    | "units"
    | "controllerChecked"
    | "trusts"
    | "trusting"
    | "saidGone"
    | "released"
    | "left"
  >;
  /** Calls back a unit that asks to be added, and lists it for whoever may let it in, or says why not. Absent as `devices` is. */
  readonly asks?: UnitJoiner["asks"];
  /** Makes the number of such a unit, once it said its value. */
  readonly reveals?: (said: Parameters<UnitJoiner["reveals"]>[0]) => Promise<boolean>;
  /** The folder device `id`'s endpoint is in, where the door speaks for its boards. */
  readonly folderOf: (id: string) => string;
  readonly now: () => Date;
  readonly newId: (prefix: string) => string;
  readonly onError: (message: string, error: unknown) => void;
  readonly host?: HostAddresses;
  readonly lookEveryMs?: number;
}

/** Whose request it is: only a process on this computer that holds the owner's own token gets this far with `connection`. */
export interface DoorAsker {
  readonly caller: Caller;
  /** Absent for a command run with no owner. */
  readonly connection?: IpcConnection;
  readonly requestId?: string;
}

export interface Door {
  readonly command: (payload: DoorPayload, from: DoorAsker) => Promise<IpcAnswer<unknown>>;
  /** Turned on or off as it was last set up, for a page whose person was asked who they are. */
  readonly turn: (on: boolean) => Promise<void>;
  /** Where a `tavi door serve` listens for boards now, and the port that it is to listen on. */
  readonly listening: () => { readonly open: readonly string[]; readonly port: number };
  /** Whether a `tavi door serve` is there, to listen or to read a port. */
  readonly running: () => boolean;
  /** Whether a board can dial in: `unheard` while no `tavi door serve` answers. */
  readonly state: () => "on" | "off" | "unheard";
  /** What a new device finds this server by, listed as `name` from now on where one is given. */
  readonly server: (name?: string | null) => Promise<IpcAnswer<Omit<HardwareServer, "hidden">>>;
  /** A code for one board of device `id`, and where it dials; refused while the door is off. */
  readonly pair: (id: string, replaces?: string) => IpcAnswer<Omit<HardwarePairing, "device">>;
  /** What one unit, which is to call itself `client`, joins the household with; refused while the door is off. */
  readonly ticket: (client?: string) => Promise<IpcAnswer<HardwareTicket>>;
  /** Listens on a port that is no board's yet, for the one there to say who it is and wait for a person; refused while no `tavi door serve` is running. */
  readonly listenOn: (cable: BoardCable) => IpcAnswer<HardwareListening>;
  /** The ports it listens on so. */
  readonly listensOn: () => readonly string[];
  /** The ports of boards that others carry the lines of, and that are nobody's yet. */
  readonly carried: () => readonly string[];
  /** Listens there no more. */
  readonly listenNoMore: (port: string) => void;
  /** How each board of device `id` is, of those that are connected. */
  readonly healthOf: (id: string) => readonly BoardHealth[];
  /** Since when a door has listened for boards without a break, in ms; undefined while none does. */
  readonly heardSince: () => number | undefined;
  /** When board `part` of device `id` last said how it is since the owner started, in ms, however long ago. */
  readonly heardAt: (id: string, part: string) => number | undefined;
  readonly close: () => void;
}

/** How a board is, and when it said so. */
export interface BoardHealth {
  readonly part: string;
  readonly health: DeviceHealth & { readonly at: string };
}

/** A board says how it is each minute: one not heard from for longer is not connected. */
const HEALTH_HOLDS_MS = 150_000;

/** How long a port that nobody said a board is on is listened to. */
const LISTENS_MS = 10 * 60 * 1_000;
/** For how long a board that another carries is there after it last said who it is, which it does every few seconds. */
const CARRIED_MS = 60_000;

interface Settings {
  readonly on: boolean;
  readonly listen: HubListen;
  readonly port: number;
}

/** Whether the door may listen there: a home network's address, or this computer's own, for a board simulated on it. */
const mayListenAt = (address: string): boolean => isPrivateAddress(address) || isLoopbackHostname(address);

export async function openDoor(options: DoorOptions): Promise<Door> {
  const host = options.host ?? HOST_ADDRESSES;
  const alone = serialLock();
  /** Apart from the settings: while those change, whoever changes them waits for a door that asks for this. */
  const aloneWithRoot = serialLock();
  const doors = createFollowers();
  const served = new WeakMap<IpcConnection, Follower>();
  /** The doors there are, the longest there first: that one reads the ports, since of two each would get a part of what comes. */
  const reading: Follower[] = [];
  const { devices } = options;
  /** By the device a board is let into. */
  const pairing = createPairingCodes(() => options.now().getTime());
  const tickets = createTickets(() => options.now().getTime());
  /** By device and board, as each last said. */
  const health = new Map<string, Map<string, { readonly atMs: number; readonly said: DeviceHealth }>>();
  /** When each board, `device/board`, last said how it is, also of those that say it no more. */
  const saidAt = new Map<string, number>();
  /** The board whose place a device's code gives, when it gives one. */
  const replacing = new Map<string, string | undefined>();
  /** What boards carry the lines of that is nobody's yet, by its port, and when it last said who it is. */
  const carried = new Map<string, number>();
  /** The ports a person had it listen on, until a board says there who it is. */
  const listening = new Map<string, { readonly cable: BoardCable; readonly end: NodeJS.Timeout }>();
  const listened = (port: string): void => {
    clearTimeout(listening.get(port)?.end);
    listening.delete(port);
  };
  let settings = await readSettings(options.settings.get);
  let named = ServerNameSchema.safeParse(await options.settings.get(NAME_SETTING)).data;

  /** This computer's addresses could not be listed at the last look, and that was said. */
  let unlisted = false;
  const addressesOf = ({ on, listen }: Settings): readonly string[] => {
    if (!on) return [];
    if (listen !== "auto") return listen;
    try {
      const found = homeAddresses(host);
      unlisted = false;
      return found;
    } catch (error) {
      if (!unlisted) options.onError("could not list this computer's network addresses", error);
      unlisted = true;
      return [];
    }
  };
  let addresses = addressesOf(settings);
  let heardSince: number | undefined;
  const lookEveryMs = options.lookEveryMs ?? LOOK_EVERY_MS;
  let lookedAt = options.now().getTime();
  /** Looks at the clock: after a sleep, when nobody looked for long, boards are listened to from now on. */
  const awake = (): void => {
    const now = options.now().getTime();
    if (heardSince !== undefined && now - lookedAt > LOOKS_MISSED * lookEveryMs) heardSince = now;
    lookedAt = now;
  };
  const looking = setInterval(() => {
    awake();
    const now = addressesOf(settings);
    if (isDeepStrictEqual(now, addresses)) return;
    addresses = now;
    doors.changed();
  }, lookEveryMs);
  looking.unref();

  const status = (): IpcAnswer<DoorStatus> => {
    const open = doors.open();
    return {
      ok: true,
      result: {
        ...settings,
        addresses: [...addresses],
        open: addresses.filter((address) => open.has(address)),
        running: doors.any(),
      },
    };
  };
  const save = async (next: Settings): Promise<IpcAnswer<DoorStatus>> => {
    await options.settings.set(LISTEN_SETTING, JSON.stringify(next.listen));
    await options.settings.set(PORT_SETTING, String(next.port));
    // Last: until it is written the rest changes nothing.
    await options.settings.set(ON_SETTING, next.on ? "yes" : "no");
    settings = next;
    addresses = addressesOf(next);
    doors.changed();
    await doors.settled();
    return status();
  };

  const keepRoot = async (kept: KeptRoot): Promise<KeptRoot> => {
    await options.secrets.setSecret(HOUSEHOLD_ROOT_REF, JSON.stringify(kept));
    return kept;
  };
  /** The household's root, made the first time it is needed. One that is there and cannot be read is never replaced: every board trusts it. */
  const root = async (): Promise<KeptRoot> => {
    const kept = await options.secrets.getSecret(HOUSEHOLD_ROOT_REF);
    return kept === null ? await keepRoot(makeRoot(options.now())) : (JSON.parse(kept) as KeptRoot);
  };

  const serverId = async (): Promise<string> => await serverIdOf(options.settings);

  const nameNow = async (): Promise<DoorName> => ({ name: named ?? serverNameOf(await serverId()), given: named !== undefined });
  /** Has new devices list this server as `next`, or says what they do. */
  const name = async (next: string | null | undefined): Promise<IpcAnswer<DoorName>> => {
    const read = typeof next === "string" ? ServerNameSchema.safeParse(next.trim()) : undefined;
    if (read?.success === false) return refuseKeyed("INVALID_INPUT", "error.door.badName", { bytes: String(SERVER_NAME_MAX_BYTES) });
    if (next !== undefined) {
      await options.settings.set(NAME_SETTING, read?.data ?? "");
      named = read?.data;
      doors.changed();
      await doors.settled();
    }
    return { ok: true, result: await aloneWithRoot(nameNow) };
  };
  /** Tells a unit that asks to be added who this is, once it was called back. */
  const asked = async (unit: Omit<Extract<DoorPayload, { readonly action: "asks" }>, "action">): Promise<IpcAnswer<DoorAsked>> => {
    if (options.asks === undefined) return refuseKeyed("UNAVAILABLE", "error.door.off");
    const told = await options.asks(unit);
    return await aloneWithRoot(async () => ({
      ok: true,
      result: { server: await serverId(), name: (await nameNow()).name, ...told },
    }));
  };

  /** Its number holds the two to the certificate it was shown, and to this server. */
  const revealed = async ({
    certificate,
    ...said
  }: Omit<Extract<DoorPayload, { readonly action: "reveal" }>, "action">): Promise<IpcAnswer<DoorRevealed>> => {
    const { reveals } = options;
    if (reveals === undefined) return refuseKeyed("UNAVAILABLE", "error.door.off");
    const numbered = await reveals({ ...said, server: await aloneWithRoot(serverId), certificate: Buffer.from(certificate, "base64") });
    return { ok: true, result: { numbered } };
  };

  const reachable = (): ReturnType<Door["state"]> => (!settings.on ? "off" : doors.any() ? "on" : "unheard");
  /** Makes the next root, or puts it in the place of the one there is. */
  const renew = async (
    boards: NonNullable<DoorOptions["devices"]>,
    { finish, force }: Extract<DoorPayload, { readonly action: "renew" }>,
  ): Promise<IpcAnswer<DoorRenewal>> => {
    const kept = await root();
    if (kept.next === undefined && finish === true) return refuseKeyed("CONFLICT", "error.door.noNewRoot");
    const next = kept.next ?? makeRoot(options.now());
    const trusting = (await boards.trusting(rootDigest(next))).map(({ deviceId, part }) => `${deviceId}/${part}`);
    const saidGone = (await boards.saidGone()).map(({ deviceId, part }) => `${deviceId}/${part}`);
    const missing = [
      // One on a cable trusts nobody: it is on this computer. One that said it was reset trusts nobody any more; of one that
      // is gone since another joined as its unit, the real one may only be away.
      ...boards
        .list()
        .flatMap(({ id, parts }) =>
          parts
            .filter(({ part, cable, goneAt }) => cable === null && (goneAt === null || !saidGone.includes(`${id}/${part}`)))
            .map(({ part }) => `${id}/${part}`),
        ),
      ...(await boards.units()).filter(({ cable }) => cable === null).map(({ id }) => id),
    ].filter((name) => !trusting.includes(name));
    if (finish !== true) {
      if (kept.next === undefined) await keepRoot({ ...kept, next });
      return { ok: true, result: { finished: false, trusting, missing, state: reachable() } };
    }
    if (missing.length > 0 && force !== true)
      return refuseKeyed("CONFLICT", "error.door.rootUntrusted", {
        boards: missing.map((name) => (name.includes("/") ? name : name.slice(0, UNIT_SHOWN))).join(", "),
      });
    await keepRoot(next);
    // Each was given with the root before this one.
    tickets.clear();
    return { ok: true, result: { finished: true, trusting, missing, state: reachable() } };
  };
  /** What units know this server by could not be read at the last look, and that was said. */
  let unread = false;
  /** What units know this server by; nothing when it cannot be read just now. */
  const known = async (): Promise<NonNullable<DoorState["reach"]>["known"]> => {
    try {
      const names = await aloneWithRoot(async () => {
        const kept = await root();
        const next = kept.next === undefined ? undefined : rootDer(kept.next).toString("base64");
        return { server: await serverId(), name: (await nameNow()).name, root: rootDigest(kept), ...definedOnly({ next }) };
      });
      unread = false;
      return names;
    } catch (error) {
      if (!unread) options.onError("could not read what the door shows to boards", error);
      unread = true;
      return undefined;
    }
  };

  devices?.onSettled(async () => {
    doors.changed();
    // One that was turned away is let go before whoever did that is told.
    await doors.settled();
  });
  /** Which boards those are: one that another took the place of, or that was reset, is not the one it was. */
  const boardsIn = (parts: readonly DevicePart[]): string[] =>
    parts.map(({ part, addedAt, goneAt }) => `${part} ${addedAt} ${goneAt ?? ""}`);
  /** The boards each device had at its last change. */
  const boardsOf = new Map((devices?.list() ?? []).map(({ id, parts }) => [id, boardsIn(parts)]));
  devices?.onChange(async ({ kind, device }) => {
    const parts = kind === "removed" ? [] : device.parts.map(({ part }) => part);
    const boards = kind === "removed" ? [] : boardsIn(device.parts);
    const gone = (boardsOf.get(device.id) ?? []).filter((board) => !boards.includes(board));
    boardsOf.set(device.id, boards);
    if (kind === "added") return;
    const heard = health.get(device.id);
    for (const part of heard?.keys() ?? []) if (!parts.includes(part)) heard?.delete(part);
    for (const board of saidAt.keys())
      if (board.startsWith(`${device.id}/`) && !parts.includes(board.slice(device.id.length + 1))) saidAt.delete(board);
    doors.changed();
    if (kind === "removed") {
      boardsOf.delete(device.id);
      pairing.forget(device.id);
      health.delete(device.id);
    }
    // They are let go before whoever took them out is told that they are.
    if (gone.length > 0) await doors.settled();
  });
  /** The device a board with this code is let into, by the token of this digest. */
  const pairBoard = async ({
    code,
    client,
    tokenSha256,
    unitId,
  }: Extract<DoorPayload, { readonly action: "pair" }>): Promise<DoorAdmission> => {
    const taken = pairing.take(code);
    if (taken === undefined || devices === undefined) return {};
    const deviceId = taken.name;
    const replaces = replacing.get(deviceId);
    try {
      await devices.admit(deviceId, client, tokenSha256, { replaces, unitId });
    } catch (error) {
      // The board dials again: with its code still good it is let in once what was in the way is gone.
      if (devices.get(deviceId) !== undefined) pairing.restore(taken);
      throw error;
    }
    return { admitted: { deviceId, part: client, folder: options.folderOf(deviceId), ...definedOnly({ replaces }) } };
  };

  /** Lets a unit with a good ticket wait for a person. */
  const joinUnit = async ({
    client,
    board,
    unit,
    ticket,
    tokenSha256,
  }: Extract<DoorPayload, { readonly action: "join" }>): Promise<DoorAdmission> => {
    const taken = tickets.take(ticket);
    if (taken === undefined || devices === undefined) return {};
    try {
      await devices.awaits({ client, board, unit, tokenSha256 });
    } catch (error) {
      // It dials again: its ticket is still good once what was in the way is gone.
      taken.restore();
      throw error;
    }
    return { waits: { unitId: unit.id } };
  };
  const recognise = async (tokenSha256: string, client: string): Promise<DoorAdmission> => {
    // First: one accepted between the two looks is found by the second, and never told that nobody knows it.
    const unit = await devices?.waitingUnit(tokenSha256);
    if (unit !== undefined) return { waits: { unitId: unit.id } };
    if ((await devices?.released(tokenSha256)) === true) return { released: true };
    const admitted = await devices?.recognise(tokenSha256);
    // It may have been let go between the two looks, and is told so once: one told `token` alone never asks again.
    if (admitted === undefined) return (await devices?.released(tokenSha256)) === true ? { released: true } : {};
    const { deviceId, part } = admitted;
    // A unit's board is called what a person said, whatever its image calls itself.
    const isUnit = devices?.get(deviceId)?.parts.some((one) => one.part === part && one.unitId !== null) === true;
    return part === client || isUnit ? { admitted: { ...admitted, folder: options.folderOf(deviceId) } } : {};
  };

  /** The board on this port: one of a device's, or one that waits for a person, as anything does that is new on a port it listens on. */
  const plugged = async ({ port, client, board }: Extract<DoorPayload, { readonly action: "plugged" }>): Promise<DoorAdmission> => {
    const known = async (): Promise<DoorAdmission | undefined> => {
      const part = await devices?.arrivedOn(port);
      if (part === undefined) return undefined;
      listened(port);
      return { admitted: { ...part, folder: options.folderOf(part.deviceId) } };
    };
    const admitted = await known();
    if (admitted !== undefined) return admitted;
    const unit = await devices?.comesOnCable(port, { client, board }, () => listening.get(port)?.cable);
    if (unit === undefined) {
      // Its port may have been given to a device while it was asked about.
      const given = await known();
      if (given === undefined && gatewayOf(port) !== undefined) {
        forgetCarried();
        carried.set(port, options.now().getTime());
      }
      return given ?? {};
    }
    listened(port);
    return { waits: { unitId: unit.id } };
  };
  /** Lets go of the boards behind another that have been silent, or whose other is gone. */
  const forgetCarried = (): void => {
    const since = options.now().getTime() - CARRIED_MS;
    for (const [port, atMs] of carried) {
      const { deviceId = "", part } = gatewayOf(port) ?? {};
      const there = devices?.get(deviceId)?.parts.some((board) => board.part === part) === true;
      if (atMs < since || !there) carried.delete(port);
    }
  };
  /** Every port that is to be read: of the boards there are, of those that wait, and of any there may be. */
  const cables = async (): Promise<DoorCable[]> => {
    const waiting = ((await devices?.units()) ?? []).flatMap(({ cable }) => (cable === null ? [] : [cable]));
    const given = (devices?.list() ?? []).flatMap(({ id, parts }) =>
      parts.flatMap(({ part, cable }) => (cable === null ? [] : [{ ...cable, board: `${id}/${part}` }])),
    );
    // A port that is looked at again is read as that was asked, whatever waits there.
    const all: DoorCable[] = [...waiting, ...[...listening.values()].map(({ cable }) => cable), ...given];
    // What a board carries comes with that board: there is nothing to open.
    return [...new Map(all.filter(({ port }) => gatewayOf(port) === undefined).map((cable) => [cable.port, cable])).values()];
  };

  const watch = (connection: IpcConnection, requestId: string): IpcAnswer<unknown> => {
    const subscriptionId = options.newId("door-watch");
    let stop = (): void => {};
    connection.createSubscription({ subscriptionId, requestId, onDropped: () => stop() });
    const door = doors.attach(() => {
      // A watch that was given up is noticed at the next thing to tell it.
      if (!connection.sendDoorChanged(subscriptionId)) stop();
    });
    served.set(connection, door);
    reading.push(door);
    heardSince ??= options.now().getTime();
    stop = () => {
      door.gone();
      const at = reading.indexOf(door);
      if (at >= 0) reading.splice(at, 1);
      // The next one reads them now.
      if (at === 0 && reading.length > 0) doors.changed();
      // Nobody is left to say that a board has gone. A door that comes back says how each is within a minute or so.
      if (!doors.any()) {
        health.clear();
        heardSince = undefined;
      }
    };
    connection.onClose(() => stop());
    return { ok: true, result: { subscriptionId } };
  };
  const state = async (asker: IpcConnection | undefined, names: Awaited<ReturnType<typeof known>>): Promise<DoorState> => ({
    revision: doors.revision(),
    ...(settings.on ? { reach: { port: settings.port, addresses: [...addresses], ...definedOnly({ known: names }) } } : {}),
    cables: asker !== undefined && reading.length > 0 && served.get(asker) !== reading[0] ? [] : await cables(),
    devices: (devices?.list() ?? []).filter(({ parts }) => parts.length > 0).map(({ id }) => id),
    controllers: (devices?.list() ?? []).flatMap(({ id, parts }) =>
      parts.flatMap(({ part, controllers = [] }) => controllers.map((controller) => controllerName(id, part, controller))),
    ),
  });

  return {
    command: async (payload, { caller, connection, requestId }) => {
      if (isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.door.terminalOnly");
      switch (payload.action) {
        case "status":
          return status();
        case "on": {
          const listen = payload.listen ?? settings.listen;
          const open = listen === "auto" ? undefined : listen.find((address) => !mayListenAt(address));
          if (open !== undefined) return refuseKeyed("INVALID_INPUT", "error.door.notPrivate", { address: open });
          return await alone(async () => await save({ on: true, listen, port: payload.port ?? settings.port }));
        }
        case "off":
          return await alone(async () => await save({ ...settings, on: false }));
        case "name":
          return await alone(async () => await name(payload.name));
        case "asks": {
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          const { action: _, ...unit } = payload;
          return await asked(unit);
        }
        case "reveal": {
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          const { action: _, ...said } = payload;
          return await revealed(said);
        }
        case "watch":
          if (connection === undefined || requestId === undefined) return refuseKeyed("UNAVAILABLE", "error.door.off");
          return watch(connection, requestId);
        case "state":
          return { ok: true, result: await state(connection, settings.on ? await known() : undefined) };
        case "health": {
          const { deviceId, part, health: said } = payload;
          if (devices?.get(deviceId)?.parts.some((board) => board.part === part) !== true)
            return refuseKeyed("NOT_FOUND", "error.hardware.noBoard", { id: deviceId, board: part });
          if (said === null) {
            // It was here until now, which is when it was last connected.
            if (health.get(deviceId)?.delete(part) === true) await devices.wasHere(deviceId, part);
            return { ok: true, result: {} };
          }
          const boards = health.get(deviceId) ?? new Map<string, { readonly atMs: number; readonly said: DeviceHealth }>();
          const atMs = options.now().getTime();
          health.set(deviceId, boards.set(part, { atMs, said }));
          saidAt.set(`${deviceId}/${part}`, atMs);
          return { ok: true, result: {} };
        }
        case "serving":
          if (connection !== undefined) served.get(connection)?.served(payload.revision, payload.addresses);
          return { ok: true, result: {} };
        case "certificate": {
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          return await aloneWithRoot(async () => {
            const signed = signDoor(await root(), Buffer.from(payload.publicKey, "base64"), options.now());
            return signed === undefined ? refuseKeyed("INVALID_INPUT", "error.door.badKey") : { ok: true, result: signed };
          });
        }
        case "root":
          return await aloneWithRoot(async () => ({ ok: true, result: { root: (await root()).certificate } }));
        case "renew": {
          if (devices === undefined) return refuseKeyed("UNAVAILABLE", "error.door.renewNeedsOwner");
          const renewed = await aloneWithRoot(async () => await renew(devices, payload));
          if (!renewed.ok) return renewed;
          doors.changed();
          await doors.settled();
          return renewed;
        }
        case "controller":
          if (devices === undefined) return refuseKeyed("UNAVAILABLE", "error.door.off");
          try {
            const said = await devices.controllerChecked(payload.deviceId, payload.part, payload.id, payload.passed);
            await doors.settled();
            return { ok: true, result: said };
          } catch (error) {
            return refusalFrom(error);
          }
        case "trusts":
          await devices?.trusts(payload.tokenSha256, payload.root);
          return { ok: true, result: {} };
        case "left":
          await devices?.left(payload.tokenSha256);
          return { ok: true, result: {} };
        case "pair":
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          try {
            return { ok: true, result: await pairBoard(payload) };
          } catch (error) {
            return refusalFrom(error);
          }
        case "join":
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          try {
            return { ok: true, result: await joinUnit(payload) };
          } catch (error) {
            return refusalFrom(error);
          }
        case "unit-manifest":
          if (devices === undefined) return { ok: true, result: { want: false } };
          try {
            return { ok: true, result: { want: !(await takeUnitManifest(devices, payload.unitId, payload.digest, payload.text)) } };
          } catch (error) {
            return refusalFrom(error);
          }
        case "credential":
          return { ok: true, result: await recognise(payload.tokenSha256, payload.client) };
        case "plugged":
          try {
            return { ok: true, result: await plugged(payload) };
          } catch (error) {
            return refusalFrom(error);
          }
      }
    },
    turn: async (on) => void (await alone(async () => (settings.on === on ? undefined : await save({ ...settings, on })))),
    listening: () => {
      const open = doors.open();
      return { open: addresses.filter((address) => open.has(address)), port: settings.port };
    },
    running: () => doors.any(),
    heardSince: () => {
      awake();
      return heardSince;
    },
    heardAt: (id, part) => saidAt.get(`${id}/${part}`),
    state: reachable,
    healthOf: (id) => {
      const now = options.now().getTime();
      const parts = devices?.get(id)?.parts ?? [];
      return parts.flatMap(({ part }): BoardHealth[] => {
        const last = health.get(id)?.get(part);
        return last === undefined || now - last.atMs > HEALTH_HOLDS_MS
          ? []
          : [{ part, health: { ...last.said, at: new Date(last.atMs).toISOString() } }];
      });
    },
    server: async (next) => {
      const said = await alone(async () => await name(next));
      return said.ok ? { ok: true, result: { ...said.result, door: reachable(), port: settings.port, addresses: [...addresses] } } : said;
    },
    pair: (id, replaces) => {
      if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
      const { code, expiresAt } = pairing.begin(id);
      replacing.set(id, replaces);
      return {
        ok: true,
        result: { code, expiresAt: new Date(expiresAt).toISOString(), port: settings.port, addresses, running: doors.any() },
      };
    },
    ticket: async (client = `board-${randomBytes(3).toString("hex")}`) => {
      if (!LinkNameSchema.safeParse(client).success) return refuseKeyed("INVALID_INPUT", "error.hardware.badBoard");
      if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
      return await aloneWithRoot(async (): Promise<IpcAnswer<HardwareTicket>> => {
        const [household, server] = [await root(), await serverId()];
        const { ticket: token, expiresAt } = tickets.make();
        const [address] = addresses;
        return {
          ok: true,
          result: {
            ticket: {
              type: "ticket",
              server,
              root: rootDer(household).toString("base64"),
              client,
              token,
              ...(address === undefined ? {} : { hint: hostAndPort(address, settings.port) }),
            },
            expiresAt: new Date(expiresAt).toISOString(),
            running: doors.any(),
          },
        };
      });
    },
    listenOn: (cable) => {
      if (!doors.any()) return refuseKeyed("CONFLICT", "error.door.unheard");
      const { port } = cable;
      listened(port);
      const end = setTimeout(() => {
        listened(port);
        doors.changed();
      }, LISTENS_MS);
      end.unref();
      listening.set(port, { cable, end });
      doors.changed();
      return { ok: true, result: { port, until: new Date(options.now().getTime() + LISTENS_MS).toISOString() } };
    },
    listensOn: () => [...listening.keys()],
    carried: () => {
      forgetCarried();
      return [...carried.keys()].sort();
    },
    listenNoMore: listened,
    close: () => {
      clearInterval(looking);
      for (const port of [...listening.keys()]) listened(port);
      doors.close();
    },
  };
}

/** The settings as stored; one that cannot be read is its default, and a door that nobody can say is on is off. */
async function readSettings(get: DoorOptions["settings"]["get"]): Promise<Settings> {
  const [on, listen, port] = await Promise.all([ON_SETTING, LISTEN_SETTING, PORT_SETTING].map(async (key) => await get(key)));
  const parsedListen = HubListenSchema.safeParse(jsonOf(listen));
  return {
    on: on === "yes",
    listen: parsedListen.success ? parsedListen.data : "auto",
    port: HubPortSchema.safeParse(Number(port)).data ?? DEFAULT_DOOR_PORT,
  };
}

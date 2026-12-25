import { isDeepStrictEqual } from "node:util";

import {
  DEFAULT_DOOR_PORT,
  HubListenSchema,
  HubPortSchema,
  type DeviceHealth,
  type DoorAdmission,
  type DoorPayload,
  type DoorState,
  type DoorStatus,
  type HardwarePairing,
  type HubListen,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { isLoopbackHostname, serialLock } from "@tavi/node-kit";
import type { IpcConnection } from "@tavi/runtime";

import { createFollowers, type Follower } from "../../shared/followers.js";
import { jsonOf } from "../../shared/json-of.js";
import { createPairingCodes } from "../../shared/pairing-codes.js";
import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { HOST_ADDRESSES, homeAddresses, isPrivateAddress, type HostAddresses } from "../hub/addresses.js";
import { HOUSEHOLD_ROOT_REF, type WritableCredentialStore } from "../credentials/store.js";
import { isPage, type Caller } from "../people/caller.js";
import type { DeviceRegistry } from "../device/registry.js";
import { makeRoot, signDoor, type HouseholdRoot } from "./certificates.js";

/**
 * Whether boards may dial in, and where: the owner's settings, in its database, which outlast both processes. The owner
 * opens no socket. `tavi door serve` watches it, asks for the state and a certificate, and says where it listens.
 */

const ON_SETTING = "door.on";
/** A JSON array of addresses; absent or `auto`, whatever this computer has on a home network. */
const LISTEN_SETTING = "door.listen";
const PORT_SETTING = "door.port";

/** How often this computer's own addresses are looked at again: a laptop changes networks, a router its leases. */
const LOOK_EVERY_MS = 30_000;

export interface DoorOptions {
  readonly settings: {
    readonly get: (key: string) => Promise<string | undefined>;
    readonly set: (key: string, value: string) => Promise<void>;
  };
  /** Where the household's root is kept (`createDoorSecretStore`): every board that joined trusts it alone. */
  readonly secrets: Pick<WritableCredentialStore, "getSecret" | "setSecret">;
  /** Whose boards dial in. Absent for a command run with no owner, when none does. */
  readonly devices?: Pick<DeviceRegistry, "list" | "get" | "admit" | "recognise" | "arrived" | "onChange">;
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
  /** Whether a `tavi door serve` is there, to listen or to read a port. */
  readonly running: () => boolean;
  /** Whether a board can dial in: `unheard` while no `tavi door serve` answers. */
  readonly state: () => "on" | "off" | "unheard";
  /** A code for one board of device `id`, and where it dials; refused while the door is off. */
  readonly pair: (id: string, replaces?: string) => IpcAnswer<Omit<HardwarePairing, "device">>;
  /** How each board of device `id` is, of those that are connected. */
  readonly healthOf: (id: string) => readonly BoardHealth[];
  readonly close: () => void;
}

/** How a board is, and when it said so. */
export interface BoardHealth {
  readonly part: string;
  readonly health: DeviceHealth & { readonly at: string };
}

/** A board says how it is each minute: one not heard from for longer is not connected. */
const HEALTH_HOLDS_MS = 150_000;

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
  const doors = createFollowers();
  const served = new WeakMap<IpcConnection, Follower>();
  /** The doors there are, the longest there first: that one reads the ports, since of two each would get a part of what comes. */
  const reading: Follower[] = [];
  const { devices } = options;
  /** By the device a board is let into. */
  const pairing = createPairingCodes(() => options.now().getTime());
  /** By device and board, as each last said. */
  const health = new Map<string, Map<string, { readonly atMs: number; readonly said: DeviceHealth }>>();
  /** The board whose place a device's code gives, when it gives one. */
  const replacing = new Map<string, string | undefined>();
  let settings = await readSettings(options.settings.get);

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
  const looking = setInterval(() => {
    const now = addressesOf(settings);
    if (isDeepStrictEqual(now, addresses)) return;
    addresses = now;
    doors.changed();
  }, options.lookEveryMs ?? LOOK_EVERY_MS);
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

  /** The household's root, made the first time it is needed. One that is there and cannot be read is never replaced: every board trusts it. */
  const root = async (): Promise<HouseholdRoot> => {
    const kept = await options.secrets.getSecret(HOUSEHOLD_ROOT_REF);
    if (kept !== null) return JSON.parse(kept) as HouseholdRoot;
    const made = makeRoot(options.now());
    await options.secrets.setSecret(HOUSEHOLD_ROOT_REF, JSON.stringify(made));
    return made;
  };

  devices?.onChange(async ({ kind, device }) => {
    if (kind === "added") return;
    const boards = health.get(device.id);
    for (const part of boards?.keys() ?? []) if (!device.parts.some((board) => board.part === part)) boards?.delete(part);
    doors.changed();
    if (kind !== "removed") return;
    pairing.forget(device.id);
    health.delete(device.id);
    // Its boards are let go before whoever took it out is told that it is.
    await doors.settled();
  });
  /** The device a board with this code is let into, by the token of this digest. */
  const pairBoard = async (code: string, client: string, tokenSha256: string): Promise<DoorAdmission> => {
    const taken = pairing.take(code);
    if (taken === undefined || devices === undefined) return {};
    const deviceId = taken.name;
    const replaces = replacing.get(deviceId);
    try {
      await devices.admit(deviceId, client, tokenSha256, replaces);
    } catch (error) {
      // The board dials again: with its code still good it is let in once what was in the way is gone.
      if (devices.get(deviceId) !== undefined) pairing.restore(taken);
      throw error;
    }
    return { admitted: { deviceId, part: client, folder: options.folderOf(deviceId), ...definedOnly({ replaces }) } };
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
    stop = () => {
      door.gone();
      const at = reading.indexOf(door);
      if (at >= 0) reading.splice(at, 1);
      // The next one reads them now.
      if (at === 0 && reading.length > 0) doors.changed();
      // Nobody is left to say that a board has gone. A door that comes back says how each is within a minute or so.
      if (!doors.any()) health.clear();
    };
    connection.onClose(() => stop());
    return { ok: true, result: { subscriptionId } };
  };
  const state = (asker: IpcConnection | undefined): DoorState => ({
    revision: doors.revision(),
    ...(settings.on ? { reach: { port: settings.port, addresses: [...addresses] } } : {}),
    cables:
      asker !== undefined && reading.length > 0 && served.get(asker) !== reading[0]
        ? []
        : (devices?.list() ?? []).flatMap(({ id, parts }) =>
            parts.flatMap(({ part, cable }) => (cable === null ? [] : [{ ...cable, deviceId: id, part }])),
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
        case "watch":
          if (connection === undefined || requestId === undefined) return refuseKeyed("UNAVAILABLE", "error.door.off");
          return watch(connection, requestId);
        case "state":
          return { ok: true, result: state(connection) };
        case "health": {
          const { deviceId, part, health: said } = payload;
          if (devices?.get(deviceId)?.parts.some((board) => board.part === part) !== true)
            return refuseKeyed("NOT_FOUND", "error.hardware.noBoard", { id: deviceId, board: part });
          if (said === null) {
            health.get(deviceId)?.delete(part);
            return { ok: true, result: {} };
          }
          const boards = health.get(deviceId) ?? new Map<string, { readonly atMs: number; readonly said: DeviceHealth }>();
          health.set(deviceId, boards.set(part, { atMs: options.now().getTime(), said }));
          return { ok: true, result: {} };
        }
        case "serving":
          if (connection !== undefined) served.get(connection)?.served(payload.revision, payload.addresses);
          return { ok: true, result: {} };
        case "certificate": {
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          return await alone(async () => {
            const signed = signDoor(await root(), Buffer.from(payload.publicKey, "base64"), options.now());
            return signed === undefined ? refuseKeyed("INVALID_INPUT", "error.door.badKey") : { ok: true, result: signed };
          });
        }
        case "root":
          return await alone(async () => ({ ok: true, result: { root: (await root()).certificate } }));
        case "pair":
          if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
          try {
            return { ok: true, result: await pairBoard(payload.code, payload.client, payload.tokenSha256) };
          } catch (error) {
            return refusalFrom(error);
          }
        case "credential": {
          const admitted = await devices?.recognise(payload.tokenSha256);
          return {
            ok: true,
            result: admitted?.part === payload.client ? { admitted: { ...admitted, folder: options.folderOf(admitted.deviceId) } } : {},
          };
        }
        case "plugged": {
          const { deviceId, part } = payload;
          const known = await devices?.arrived(deviceId, part);
          return { ok: true, result: known === true ? { admitted: { deviceId, part, folder: options.folderOf(deviceId) } } : {} };
        }
      }
    },
    running: () => doors.any(),
    state: () => (!settings.on ? "off" : doors.any() ? "on" : "unheard"),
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
    pair: (id, replaces) => {
      if (!settings.on) return refuseKeyed("CONFLICT", "error.door.off");
      const { code, expiresAt } = pairing.begin(id);
      replacing.set(id, replaces);
      return {
        ok: true,
        result: { code, expiresAt: new Date(expiresAt).toISOString(), port: settings.port, addresses, running: doors.any() },
      };
    },
    close: () => {
      clearInterval(looking);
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

import { isDeepStrictEqual } from "node:util";

import {
  DEFAULT_DOOR_PORT,
  HubListenSchema,
  HubPortSchema,
  type DoorPayload,
  type DoorState,
  type DoorStatus,
  type HubListen,
} from "@tavi/contracts";
import { isLoopbackHostname, serialLock } from "@tavi/node-kit";
import type { IpcConnection } from "@tavi/runtime";

import { createFollowers, type Follower } from "../../shared/followers.js";
import { jsonOf } from "../../shared/json-of.js";
import { refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { HOST_ADDRESSES, homeAddresses, isPrivateAddress, type HostAddresses } from "../hub/addresses.js";
import { HOUSEHOLD_ROOT_REF, type WritableCredentialStore } from "../credentials/store.js";
import { isPage, type Caller } from "../people/caller.js";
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
  readonly close: () => void;
}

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

  const watch = (connection: IpcConnection, requestId: string): IpcAnswer<unknown> => {
    const subscriptionId = options.newId("door-watch");
    let stop = (): void => {};
    connection.createSubscription({ subscriptionId, requestId, onDropped: () => stop() });
    const door = doors.attach(() => {
      // A watch that was given up is noticed at the next thing to tell it.
      if (!connection.sendDoorChanged(subscriptionId)) stop();
    });
    served.set(connection, door);
    stop = () => door.gone();
    connection.onClose(() => stop());
    return { ok: true, result: { subscriptionId } };
  };
  const state = (): DoorState => ({
    revision: doors.revision(),
    ...(settings.on ? { reach: { port: settings.port, addresses: [...addresses] } } : {}),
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
          return { ok: true, result: state() };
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
      }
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

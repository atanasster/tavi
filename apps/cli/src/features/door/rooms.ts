import {
  DEVICE_MAX_CAMERAS,
  linkCapabilityName,
  type LinkCapability,
  type LinkCapabilityKind,
  type LinkRefused,
  type LinkSlot,
} from "@tavi/contracts";
import type { IpcClient } from "@tavi/runtime";

import type { LinkConnection, LinkReader } from "./connection.js";
import { openDeviceSession, type DeviceOffers, type DeviceSession } from "./session.js";

/** How long a device's session outlasts its last board: one that restarts, or loses the network, finds it as it was. */
const HELD_MS = 30_000;

/** The capabilities a device's boards may not share a name for: each is spoken of by its id alone. */
const NAMED: ReadonlySet<LinkCapabilityKind> = new Set(["camera", "sensor", "input", "audio.in", "audio.out"]);

/** A device, as the door serves it: its id, and the folder its endpoint is in. */
interface RoomDevice {
  readonly deviceId: string;
  readonly folder: string;
}

interface RoomBoard {
  readonly connection: LinkConnection;
  readonly slots: readonly LinkSlot[];
}

export interface RoomsOptions {
  /** Connects to the endpoint in a device's folder, as its sidecar. */
  readonly connect: (folder: string) => Promise<IpcClient>;
  readonly log: (line: string) => void;
  readonly heldMs?: number | undefined;
  readonly retryMs?: number | undefined;
}

interface Joined {
  /** What its device does not take of it. */
  readonly refused: readonly LinkRefused[];
  /** Hears what the board says from its `welcome` on, and that it is gone. */
  readonly reader: LinkReader;
}

/** The devices that have a board here. Whatever it is made of, each is one device to the owner: one session, for all its boards. */
export interface Rooms {
  readonly join: (device: RoomDevice, board: RoomBoard) => Joined;
  readonly close: () => void;
}

interface Room {
  readonly boards: Set<RoomBoard>;
  readonly session: DeviceSession;
  offers: DeviceOffers;
  leaving: NodeJS.Timeout | undefined;
}

export function openRooms({ connect, log, heldMs = HELD_MS, retryMs }: RoomsOptions): Rooms {
  const rooms = new Map<string, Room>();
  let closed = false;

  const roomOf = ({ deviceId, folder }: RoomDevice): Room => {
    const known = rooms.get(deviceId);
    if (known !== undefined) {
      known.session.retryNow();
      return known;
    }
    const boards = new Set<RoomBoard>();
    const offersNow = (): DeviceOffers => ({ kinds: [], cards: has(boards, "card") });
    const room: Room = {
      boards,
      offers: offersNow(),
      leaving: undefined,
      session: openDeviceSession({
        connect: async () => await connect(folder).catch(awayError),
        offers: () => (room.offers = offersNow()),
        onEvent: () => {},
        log: (line) => log(`door: ${deviceId}: ${line}`),
        retryMs,
      }),
    };
    rooms.set(deviceId, room);
    return room;
  };
  const leave = (deviceId: string, room: Room): void => {
    clearTimeout(room.leaving);
    room.leaving = undefined;
    if (closed || room.boards.size > 0) return;
    room.leaving = setTimeout(() => {
      room.session.close();
      if (rooms.get(deviceId) === room) rooms.delete(deviceId);
    }, heldMs);
    room.leaving.unref();
  };
  /** Says what the device can do again, when a board that came or went made it another. */
  const offer = (room: Room): void => {
    if (room.boards.size > 0 && room.offers.cards !== has(room.boards, "card")) room.session.offersChanged();
  };

  return {
    join: (device, board) => {
      const room = roomOf(device);
      const refused = refusals([...room.boards], board.slots);
      const mine: RoomBoard = { ...board, slots: board.slots.filter((slot) => !refused.some((one) => one.slot === slot.slot)) };
      room.boards.add(mine);
      leave(device.deviceId, room);
      offer(room);
      return {
        refused: refused.map(({ id, reason }) => ({ id, reason })),
        reader: {
          message: () => {},
          frame: () => {},
          refused: (error) => board.connection.send({ type: "error", error, fatal: false }),
          closed: () => {
            room.boards.delete(mine);
            offer(room);
            leave(device.deviceId, room);
          },
        },
      };
    },
    close: () => {
      closed = true;
      for (const { leaving, session } of rooms.values()) {
        clearTimeout(leaving);
        session.close();
      }
      rooms.clear();
    },
  };
}

/** No endpoint there: the owner is not running, or the device was taken out. */
function awayError(error: unknown): never {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("the owner does not serve this device now", { cause: error });
  throw error;
}

const has = (boards: ReadonlySet<RoomBoard>, kind: LinkCapabilityKind): boolean =>
  [...boards].some(({ slots }) => slots.some(({ capability }) => capability.cap === kind));

/** What a device does not take of a board: a name another of its boards uses, a camera too many, a wake word of the board's own. */
function refusals(others: readonly RoomBoard[], slots: readonly LinkSlot[]): readonly (LinkRefused & { readonly slot: number })[] {
  const theirs: readonly LinkCapability[] = others.flatMap((other) => other.slots.map(({ capability }) => capability));
  const taken = new Set(theirs.filter(({ cap }) => NAMED.has(cap)).map(linkCapabilityName));
  let cameras = theirs.filter(({ cap }) => cap === "camera").length;
  return slots.flatMap(({ slot, capability }): (LinkRefused & { readonly slot: number })[] => {
    const id = linkCapabilityName(capability);
    // No word a board listens for by itself is good enough yet: it is pushed to talk.
    if (capability.cap === "wake") return [{ slot, id, reason: "later" }];
    if (NAMED.has(capability.cap) && taken.has(id)) return [{ slot, id, reason: "room" }];
    if (capability.cap !== "camera") return [];
    cameras += 1;
    return cameras > DEVICE_MAX_CAMERAS ? [{ slot, id, reason: "room" }] : [];
  });
}

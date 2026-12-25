import { isDeepStrictEqual } from "node:util";

import {
  DEVICE_MAX_CAMERAS,
  linkCapabilityName,
  type DeviceNamed,
  type DeviceSettingsResult,
  type LinkCapability,
  type LinkCapabilityKind,
  type LinkRefused,
  type LinkSlot,
} from "@tavi/contracts";
import type { IpcClient } from "@tavi/runtime";

import type { LinkConnection, LinkReader } from "./connection.js";
import { manifestPieces, type ManifestPieces } from "./manifest-pieces.js";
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
  /** Which part of its device it is. */
  readonly part: string;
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
  /** It was told that it is let in: from now on it may be sent things. */
  readonly welcomed: () => void;
}

/** The devices that have a board here. Whatever it is made of, each is one device to the owner: one session, for all its boards. */
export interface Rooms {
  readonly join: (device: RoomDevice, board: RoomBoard) => Joined;
  readonly close: () => void;
}

/** A board of a device, and how far it has been told what there is to tell. */
interface Member extends RoomBoard {
  /** Its manifest, when it has one. A board that has none knows nothing of names either: its firmware is older. */
  readonly pieces: ManifestPieces | undefined;
  welcomed: boolean;
  named: DeviceNamed | undefined;
}

interface Room {
  readonly boards: Set<Member>;
  readonly session: DeviceSession;
  offers: DeviceOffers;
  leaving: NodeJS.Timeout | undefined;
  /** What the owner last said of the device. */
  known: DeviceSettingsResult["device"];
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
    const boards = new Set<Member>();
    const offersNow = (): DeviceOffers => offersOf(boards);
    const room: Room = {
      boards,
      offers: offersNow(),
      leaving: undefined,
      known: undefined,
      session: openDeviceSession({
        connect: async () => await connect(folder).catch(awayError),
        offers: () => (room.offers = offersNow()),
        onSettings: ({ device }) => {
          room.known = device;
          tell(room);
        },
        onEvent: (event) => {
          if (event.kind !== "device.named" || room.known === undefined) return;
          const { handle, name, area } = event;
          room.known = { ...room.known, handle, name, area };
          tell(room);
        },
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
    if (room.boards.size > 0 && !isDeepStrictEqual(room.offers, offersOf(room.boards))) room.session.offersChanged();
  };

  /** Tells each board what the household calls its device, and asks for a manifest the owner has not seen. */
  const tell = ({ boards, known }: Room): void => {
    if (known === undefined) return;
    const { handle, name, area } = known;
    for (const board of boards) {
      const { connection, part, pieces } = board;
      if (!board.welcomed || pieces === undefined) continue;
      if (!isDeepStrictEqual(board.named, { handle, name, area })) {
        board.named = { handle, name, area };
        connection.send({ type: "named", handle, name, ...(area === null ? {} : { area }) });
      }
      const digest = claimOf(board)?.digest;
      if (digest === undefined || pieces.waited()) continue;
      if (!known.manifests.some((one) => one.part === part && one.digest === digest && one.state === "want")) continue;
      pieces.ask();
      connection.send({ type: "want", digest });
    }
  };
  /** Gives the owner a manifest that has all come. */
  const describe = async (room: Room, part: string, text: string): Promise<void> => {
    const kept = await room.session.ask({ action: "manifest", part, text });
    if (kept === undefined || room.known === undefined) return;
    room.known = {
      ...room.known,
      manifests: room.known.manifests.map((one) => (one.part === part ? { ...one, state: kept.state } : one)),
    };
  };

  return {
    join: (device, board) => {
      const room = roomOf(device);
      const refused = refusals([...room.boards], board.slots);
      const slots = board.slots.filter((slot) => !refused.some((one) => one.slot === slot.slot));
      const claim = claimOf({ slots });
      const pieces = claim === undefined ? undefined : manifestPieces(claim);
      const mine: Member = { ...board, slots, pieces, welcomed: false, named: undefined };
      const refuse = (): void => void board.connection.send({ type: "error", error: "malformed", fatal: false });
      room.boards.add(mine);
      leave(device.deviceId, room);
      offer(room);
      return {
        refused: refused.map(({ id, reason }) => ({ id, reason })),
        reader: {
          message: (message) => {
            if (message.type !== "manifest") return;
            const taken = pieces?.take(message) ?? "wrong";
            if (taken === "wrong") refuse();
            else if (taken !== "more") void describe(room, board.part, taken.text);
          },
          frame: () => {},
          refused: (error) => board.connection.send({ type: "error", error, fatal: false }),
          closed: () => {
            room.boards.delete(mine);
            offer(room);
            leave(device.deviceId, room);
          },
        },
        welcomed: () => {
          mine.welcomed = true;
          tell(room);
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

const claimOf = ({ slots }: Pick<RoomBoard, "slots">) =>
  slots.map(({ capability }) => capability).find((capability) => capability.cap === "manifest");

/** What the device can do, by what its boards have between them. */
function offersOf(boards: ReadonlySet<RoomBoard>): DeviceOffers {
  const manifests = [...boards]
    .flatMap((board) => {
      const claim = claimOf(board);
      return claim === undefined ? [] : [{ part: board.part, digest: claim.digest, bytes: claim.bytes }];
    })
    .sort((left, right) => (left.part < right.part ? -1 : 1));
  return { kinds: [], cards: has(boards, "card"), manifests };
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

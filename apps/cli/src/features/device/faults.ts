import {
  FAULT_LIMITS,
  type DeviceFault,
  type DeviceFaultList,
  type DeviceFaultsKept,
  type DeviceFaultsRepositoryPort,
  type DeviceDescription,
  type DeviceRecord,
  type FaultLevel,
  type FaultPiece,
  type ManifestFaultList,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { serialLock, type SerialLock } from "@tavi/node-kit";
import { manifestFlags } from "@tavi/runtime";

import { approvedOf, faultListForModel } from "./declared.js";
import { REAL_DEVICE_TIME, type DeviceTime, type DeviceTimer } from "./device-time.js";
import { faultPieces, hasNews, hasRoomFor, isSameButRead, standingOf, withList, withoutPast, type WholeFaultList } from "./fault-lists.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * The faults that the devices served by name say they have, by the lists a person approved: which are there, which were and
 * are gone, and when a list was read. They are kept through a restart, unless a person has nothing kept of what a device
 * said: then they are held while the owner runs, and nobody knows after that whether one is new.
 */

/** A list as one part of the device last read it. */
export interface ReadFaults {
  readonly from: string | null;
  readonly readAt: string;
  readonly more: boolean;
  /** Those that are there, and those that are gone. */
  readonly faults: readonly DeviceFault[];
}
/** One of the lists that a device is approved to have, with what it held; nothing is `read` of one that was not read yet. */
export interface FaultListNow {
  readonly board: string | null;
  readonly id: string;
  readonly title: string;
  readonly about?: string;
  /** How much a new code in it matters: as a person says, or else its maker. */
  readonly level: FaultLevel;
  readonly made: FaultLevel;
  /** What a model is told of it. */
  readonly safe: ReturnType<typeof faultListForModel>;
  readonly read: readonly ReadFaults[];
}
export interface DeviceFaultsNow {
  readonly nowMs: number;
  readonly lists: readonly FaultListNow[];
  /** What is kept could not be read, so nothing of it is known. */
  readonly unread?: true;
  /** Nothing is kept of it and its lists came only just now, or not yet: what is not among them may be there all the same. */
  readonly settling?: true;
}

export interface DeviceFaults {
  /** Takes a piece of a list; false where nothing is made of it now, and it is to be sent again later. */
  readonly taken: (id: string, board: string | null, piece: FaultPiece) => Promise<boolean>;
  /** What is known of a device's faults; undefined for one that has no such lists. */
  readonly of: (device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceDescription>) => Promise<DeviceFaultsNow | undefined>;
  /** Has a list matter as a person says, or as its maker does with null. */
  readonly matters: (id: string, of: { readonly board: string | null; readonly list: string }, level: FaultLevel | null) => Promise<void>;
  /** Writes what is not written yet, and follows the devices no more. */
  readonly stop: () => Promise<void>;
}

export interface DeviceFaultsDependencies {
  readonly registry: Pick<DeviceRegistry, "get" | "list" | "manifests" | "onChange">;
  readonly kept: DeviceFaultsRepositoryPort;
  /** The owner's clock: that a day passed while it was off counts. */
  readonly now: () => string;
  /** A code came into a list of the level `critical`. */
  readonly critical: (id: string) => void;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
  readonly time?: Pick<DeviceTime, "setTimeout" | "clearTimeout">;
}

/** The same list read again is written this often at most: what is lost with the power is when it was read last. */
const WRITE_EVERY_MS = 60_000;
/** What a person said to forget after a time is forgotten of a device that is away too. */
const SWEEP_EVERY_MS = 12 * 3_600_000;
/** After this long without what is kept, what a device did not say again is taken for gone. */
const SETTLES_MS = 3_600_000;
const NOTHING: DeviceFaultsKept = { lists: [], faults: [] };

interface State {
  readonly kept: DeviceFaultsKept;
  /** What the store has of it; undefined while a person has nothing kept. */
  readonly stored: DeviceFaultsKept | undefined;
  readonly storedMs: number;
  /** Whether it goes back to the first list the device ever sent, as far as it was kept. */
  readonly whole: boolean;
  /** When its first list came, where it does not. */
  readonly sinceMs?: number;
}

export const boardsOfDevice = ({ parts }: Pick<DeviceRecord, "parts">): readonly (string | null)[] =>
  parts.length === 0 ? [null] : parts.map(({ part }) => part);

/** Whether a list is of a board that is still there, and came from that one and not from the one before it. */
const isOfBoard =
  ({ parts }: DeviceRecord) =>
  ({ board, boardSince }: DeviceFaultList): boolean =>
    board === null ? parts.length === 0 : parts.some(({ part, addedAt }) => part === board && addedAt === boardSince);

const listsIn = (manifest: DeviceDescription | undefined): readonly ManifestFaultList[] => manifest?.faults ?? [];

/** Whether a device says which faults it has, by what is in force of it. */
export const hasFaultLists = (approved: ReadonlyMap<string | null, DeviceDescription>): boolean =>
  [...approved.values()].some((manifest) => listsIn(manifest).length > 0);

export function deviceFaults({ registry, kept, now, critical, warn, time = REAL_DEVICE_TIME }: DeviceFaultsDependencies): DeviceFaults {
  const states = new Map<string, State>();
  const pieces = new Map<string, { readonly addedAt: string; readonly take: ReturnType<typeof faultPieces> }>();
  /** One after another for each device: what comes is set beside what the one before it left. */
  const locks = new Map<string, SerialLock>();
  const inTurn = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const lock = locks.get(id) ?? serialLock();
    locks.set(id, lock);
    return await lock(work);
  };
  let isStopped = false;

  const levelsOf = async (device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceDescription>) => {
    const said = await kept.levels(device.id);
    return ({ board, list }: { readonly board: string | null; readonly list: string }): FaultLevel | undefined =>
      said.find((one) => one.board === board && one.list === list)?.level ??
      listsIn(approved.get(board)).find(({ id }) => id === list)?.level;
  };

  /** What is known of `device` now, by what is in force: read of the store once, and again once a person has it kept anew. */
  const stateOf = async (device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceDescription>): Promise<State> => {
    let state = states.get(device.id);
    if (state === undefined) {
      const stored = device.keepsSaid ? await kept.read(device.id) : undefined;
      state = { kept: stored ?? NOTHING, stored, storedMs: Date.parse(now()), whole: device.keepsSaid };
    } else if (!device.keepsSaid && state.stored !== undefined) {
      // What was written is deleted, so nobody is told it from here either, nor is it written again.
      state = { ...state, kept: withoutPast(state.kept), stored: undefined };
    }
    const isIts = isOfBoard(device);
    const standing = standingOf(state.kept, {
      now: now(),
      keeps: device.keepsFaults,
      isStanding: (list) => {
        // What a board said is kept as long as nobody can read what it is.
        const manifest = approved.get(list.board);
        return isIts(list) && (manifest === undefined || listsIn(manifest).some(({ id }) => id === list.list));
      },
    });
    state = { ...state, kept: standing };
    states.set(device.id, state);
    return state;
  };

  /** Writes what is held of `device`, where the store has something else. A list that was read again alone waits. */
  const write = async (device: DeviceRecord, state: State, atOnce = false): Promise<void> => {
    if (!device.keepsSaid || state.stored === state.kept) return;
    const nowMs = Date.parse(now());
    const isSame = state.stored !== undefined && isSameButRead(state.stored, state.kept);
    if (isSame && !atOnce && Math.abs(nowMs - state.storedMs) < WRITE_EVERY_MS) return;
    await kept.put(device.id, state.kept);
    states.set(device.id, { ...state, stored: state.kept, storedMs: nowMs, whole: true });
  };

  const hear = async (id: string, board: string | null, whole: WholeFaultList): Promise<boolean> => {
    const device = registry.get(id);
    if (device === undefined || !boardsOfDevice(device).includes(board)) return false;
    const approved = await approvedOf(registry, device);
    // One of its next description, which waits: a person has to say yes to that first.
    if (!listsIn(approved.get(board)).some((one) => one.id === whole.list)) return false;
    const before = await stateOf(device, approved);
    const place = { board, list: whole.list, from: whole.from };
    if (!hasRoomFor(before.kept, place)) {
      warn(`a list of faults is passed over: at most ${String(FAULT_LIMITS.from)} parts of a device have one of the same name`, {
        device: id,
        list: whole.list,
      });
      return true;
    }
    const levelOf = await levelsOf(device, approved);
    const heardAt = now();
    const boardSince = device.parts.find(({ part }) => part === board)?.addedAt ?? null;
    const after = withList(before.kept, { ...whole, board, boardSince, now: heardAt, levelOf, knowsFirst: before.whole });
    if (after === before.kept) return true;
    const state = { ...before, kept: after, ...(before.whole || before.sinceMs !== undefined ? {} : { sinceMs: Date.parse(heardAt) }) };
    // Written before it is held: what could not be is sent again, and is then as new as it is now.
    await write(device, state);
    if (states.get(id) === before) states.set(id, state);
    if (levelOf(place) === "critical" && hasNews(before.kept, after, place)) critical(id);
    return true;
  };

  /** Has the store say what is held, of a device that a person has it kept of, or keep it no longer. */
  const settle = async (id: string, atOnce = false): Promise<void> =>
    await inTurn(id, async () => {
      const device = registry.get(id);
      // Read where nothing is held yet, to forget what is gone for too long.
      if (device === undefined || (!states.has(id) && !device.keepsSaid)) return;
      const approved = await approvedOf(registry, device);
      if (!states.has(id) && !hasFaultLists(approved)) return;
      await write(device, await stateOf(device, approved), atOnce);
    }).catch((error: unknown) =>
      warn("a device's faults could not be kept; it is tried again", { device: id, error: errorMessage(error) }),
    );
  const settleAll = async (atOnce = false): Promise<void> =>
    void (await Promise.all(registry.list().map(async ({ id }) => await settle(id, atOnce))));

  let timer: DeviceTimer | undefined;
  const sweepLater = (): void => {
    timer = time.setTimeout(() => {
      void settleAll();
      if (!isStopped) sweepLater();
    }, SWEEP_EVERY_MS);
    timer.unref?.();
  };
  sweepLater();

  const stopFollowing = registry.onChange(async ({ kind, device: { id } }) => {
    if (kind === "removed")
      void inTurn(id, async () => {
        // One that was added again under its id meanwhile is another.
        states.delete(id);
        for (const key of pieces.keys()) if (key.startsWith(`${id}/`)) pieces.delete(key);
      });
    // Waited for: kept no longer and then again, it would be the second alone that is seen here.
    else await settle(id, true);
  });

  return {
    taken: async (id, board, piece) => {
      const device = registry.get(id);
      if (device === undefined || !boardsOfDevice(device).includes(board)) return false;
      const key = `${id}/${board ?? ""}`;
      // What another board of that name began to say goes with it.
      const addedAt = device.parts.find(({ part }) => part === board)?.addedAt ?? device.addedAt;
      const known = pieces.get(key);
      const { take } = known?.addedAt === addedAt ? known : { take: faultPieces() };
      pieces.set(key, { addedAt, take });
      const whole = take(piece);
      if (typeof whole === "string") return whole === "more";
      try {
        return await inTurn(id, async () => await hear(id, board, whole));
      } catch (error) {
        warn("a device's faults could not be kept; it sends them again", { device: id, error: errorMessage(error) });
        return false;
      }
    },
    of: async (device, approved) => {
      if (!hasFaultLists(approved)) return undefined;
      const nowMs = Date.parse(now());
      const listsWith = (
        levelOf: (place: { readonly board: string | null; readonly list: string }) => FaultLevel | undefined,
        { lists, faults }: DeviceFaultsKept,
      ): readonly FaultListNow[] =>
        boardsOfDevice(device).flatMap((board) => {
          const manifest = approved.get(board);
          const flags = new Set(listsIn(manifest).length === 0 || manifest === undefined ? [] : manifestFlags(manifest));
          return listsIn(manifest).map(
            ({ at, id, title, about, level }): FaultListNow => ({
              ...{ board, id, title, made: level, level: levelOf({ board, list: id }) ?? level },
              ...definedOnly({ about }),
              safe: faultListForModel({ at, id, title, ...definedOnly({ about }) }, flags),
              read: lists
                .filter((one) => one.board === board && one.list === id)
                .toSorted((one, other) => ((one.from ?? "") < (other.from ?? "") ? -1 : 1))
                .map(({ from, readAt, more }) => ({
                  ...{ from, readAt, more },
                  faults: faults
                    .filter((fault) => fault.board === board && fault.list === id && fault.from === from)
                    .toSorted((one, other) => (one.code < other.code ? -1 : 1)),
                })),
            }),
          );
        });
      try {
        return await inTurn(device.id, async () => {
          const levelOf = await levelsOf(device, approved);
          const { kept: held, whole, sinceMs } = await stateOf(device, approved);
          const isSettling = !whole && (sinceMs === undefined || nowMs - sinceMs < SETTLES_MS);
          return { nowMs, lists: listsWith(levelOf, held), ...(isSettling ? { settling: true as const } : {}) };
        });
      } catch (error) {
        warn("a device's faults could not be read", { device: device.id, error: errorMessage(error) });
        return { nowMs, lists: listsWith(() => undefined, NOTHING), unread: true };
      }
    },
    matters: async (id, of, level) => await kept.setLevel(id, of, level),
    stop: async () => {
      stopFollowing();
      isStopped = true;
      time.clearTimeout(timer);
      await settleAll(true);
    },
  };
}

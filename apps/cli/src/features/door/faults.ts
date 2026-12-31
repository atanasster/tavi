import type { DevicePayload } from "@tavi/contracts";
import type { SerialLock } from "@tavi/node-kit";

import { FAULT_LISTS_MAX, faultListKey, piecesOf, type WholeFaultList } from "../device/fault-lists.js";
import { allowance } from "./allowance.js";

/**
 * The lists of faults of one board, at the door: the last of each is given to the owner once it has all come, as old as it is
 * by then. One that the owner did not take is given again: it may be away, or nobody approved what the board says it is yet.
 */

type Piece = Omit<Extract<DevicePayload, { readonly action: "faults" }>, "action" | "part">;

/** How soon one the owner did not take is tried again. */
const REFUSED_AGAIN_MS = 30_000;
/** A board gives all of its lists as it comes, and then one as it reads it. */
const LIST_EVERY_MS = 5_000;

export interface BoardFaults {
  /** A list that has all come, `halfTripMs` after it was sent. */
  readonly holds: (list: WholeFaultList, halfTripMs: number) => void;
  /** The owner may take now what it refused, or begins anew. */
  readonly retry: (begins?: boolean) => void;
  /** The board is gone: it sends its lists again as it comes back. */
  readonly close: () => void;
}

interface Held {
  readonly list: WholeFaultList;
  readonly readMs: number;
  /** One the owner refused waits for its time, and not for the next list to come. */
  is: "new" | "told" | "refused";
}

/**
 * `inTurn` is of the device: the owner puts a list together by which board it is of, and one that comes back at once would
 * have its pieces among those that are still told of its last connection.
 */
export function boardFaults(tell: (piece: Piece) => Promise<boolean>, nowMs: () => number, inTurn: SerialLock): BoardFaults {
  const held = new Map<string, Held>();
  const may = allowance(FAULT_LISTS_MAX, LIST_EVERY_MS, nowMs);
  let later: { readonly timer: NodeJS.Timeout; readonly dueMs: number } | undefined;
  let isTelling = false;
  let isAgain = false;
  let isClosed = false;

  const tellOne = async (one: Held): Promise<boolean> => {
    const ageS = Math.max(0, Math.floor((nowMs() - one.readMs) / 1_000));
    // In turn: the owner puts them together as they follow each other.
    for (const piece of piecesOf({ ...one.list, ageS })) if (!(await tell(piece))) return false;
    return true;
  };
  const wait = (ms: number): void => {
    const dueMs = nowMs() + ms;
    // One that is refused is not put off by each that comes meanwhile.
    if (isClosed || (later !== undefined && later.dueMs <= dueMs)) return;
    clearTimeout(later?.timer);
    const timer = setTimeout(() => {
      later = undefined;
      tellAgain();
    }, ms).unref();
    later = { timer, dueMs };
  };
  const tellAll = async (): Promise<void> => {
    if (isTelling) {
      isAgain = true;
      return;
    }
    isTelling = true;
    let waitsMs: number | undefined;
    for (const [key, one] of [...held]) {
      if (one.is !== "new" || held.get(key) !== one) continue;
      if (!may()) {
        waitsMs = LIST_EVERY_MS;
        break;
      }
      one.is = "told";
      if (!(await inTurn(async () => await tellOne(one)))) one.is = "refused";
      // Last from now on: one that comes all the time would else be told each time, and no other.
      const last = held.get(key) ?? one;
      held.delete(key);
      held.set(key, last);
    }
    isTelling = false;
    if (isAgain) {
      isAgain = false;
      return await tellAll();
    }
    if (waitsMs !== undefined) wait(waitsMs);
    else if ([...held.values()].some(({ is }) => is === "refused")) wait(REFUSED_AGAIN_MS);
  };
  const tellAgain = (all = false): void => {
    let isAny = false;
    for (const one of held.values()) {
      if (all || one.is === "refused") one.is = "new";
      isAny ||= one.is === "new";
    }
    if (isAny) void tellAll();
  };
  return {
    holds: (list, halfTripMs) => {
      const key = faultListKey(list);
      if (!held.has(key) && held.size >= FAULT_LISTS_MAX) return;
      held.set(key, { list, readMs: nowMs() - list.ageS * 1_000 - halfTripMs, is: "new" });
      void tellAll();
    },
    retry: tellAgain,
    close: () => {
      isClosed = true;
      clearTimeout(later?.timer);
    },
  };
}

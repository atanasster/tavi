import { isDeepStrictEqual } from "node:util";

import type { CallRefusal, ClientEvent, DevicePayload, LinkClientMessage, LinkServerMessage, SettingApplied } from "@tavi/contracts";

import { keepNewest, type WholeCatalog } from "../device/catalogs.js";
import { allowance } from "./allowance.js";

/**
 * The calls that chats make of one board's own tools, at the door: each is given a short id of the board's own and the
 * next count, since a cable's line is short and a board passes over a call that comes twice; what the board answers goes
 * back to the owner under the id it gave. A call is not said again: one whose board went away has no end that is known.
 * And the lists those tools draw on, and what is in force of its settings, which the owner is told as they change.
 */

type Called = Extract<ClientEvent, { readonly kind: "device.call" }>;
type Answer = Extract<LinkClientMessage, { readonly type: "accept" | "progress" | "result" }>;
type Told = Extract<DevicePayload, { readonly action: "accept" | "progress" | "result" }>;

/** The most calls that may be under way on a board: a board runs one or two, and says of the others that it is busy. */
const OPEN_MAX = 8;
/** How far a call is, is passed on this often at most. */
const PROGRESS_EVERY_MS = 1_000;
/** The owner is told of so many changes of a board's lists at once, and then of one in this time. */
const LISTS_BURST = 8;
const LIST_EVERY_MS = 5_000;
/** The same of what is in force of its settings: all of them as it connects, and then as a knob is turned. */
const SETTINGS_BURST = 24;
const SETTING_EVERY_MS = 500;
/** The most settings of one board that are listened to: more than a manifest may declare. */
const SETTINGS_MAX = 24;

export interface BoardCalls {
  /** Has the board run it, or tells the owner why not. */
  readonly call: (called: Called) => void;
  /** Whether it was one of this board's: the board is told to stop it. */
  readonly cancel: (id: string) => boolean;
  /** False for an answer to nothing this board was asked. */
  readonly answer: (message: Answer) => boolean;
  /** The owner is gone, and with it whoever could stop them: the board is told to. */
  readonly stop: () => void;
  /** The board is gone, or begins anew. */
  readonly close: () => void;
}
interface Open {
  /** The owner's id. */
  readonly id: string;
  /** Whether the board said that it took it. */
  readonly taken?: boolean;
  /** When the owner was last told how far it is. */
  readonly toldAt?: number;
}

export function boardCalls(send: (message: LinkServerMessage) => boolean, tell: (told: Told) => void, nowMs: () => number): BoardCalls {
  /** By the ids the board was given. */
  const open = new Map<string, Open>();
  /** How many it was given: it may still answer one that was taken back as it ended. */
  let count = 0;
  const refuse = (id: string, refused: CallRefusal): void => tell({ action: "accept", id, refused });
  return {
    call: ({ id, tool, input, ttlMs }) => {
      if (open.size >= OPEN_MAX) return refuse(id, "busy");
      count += 1;
      const mine = `c${String(count)}`;
      open.set(mine, { id });
      if (send({ type: "call", id: mine, n: count, tool, input, ttlMs })) return;
      // Longer than a line of the board's, or its connection is ending.
      open.delete(mine);
      refuse(id, "limit");
    },
    cancel: (id) => {
      const mine = [...open].find(([, one]) => one.id === id)?.[0];
      if (mine === undefined) return false;
      open.delete(mine);
      send({ type: "cancel", id: mine });
      return true;
    },
    answer: ({ type, id: mine, ...rest }) => {
      const one = open.get(mine);
      // One that was taken back, or that nobody waits for any more.
      if (one === undefined) return /^c[1-9][0-9]{0,9}$/u.test(mine) && Number(mine.slice(1)) <= count;
      if (type === "result" || (type === "accept" && "refused" in rest && rest.refused !== undefined)) open.delete(mine);
      else if (type === "accept") {
        if (one.taken === true) return true;
        open.set(mine, { ...one, taken: true });
      } else {
        const now = nowMs();
        if (one.toldAt !== undefined && now - one.toldAt < PROGRESS_EVERY_MS) return true;
        // That it is under way says that it was taken.
        open.set(mine, { ...one, taken: true, toldAt: now });
      }
      tell({ action: type, id: one.id, ...rest } as Told);
      return true;
    },
    stop: () => {
      for (const id of open.keys()) send({ type: "cancel", id });
      open.clear();
    },
    close: () => {
      for (const { id } of open.values()) tell({ action: "result", id, outcome: "failed", reason: "link" });
      open.clear();
    },
  };
}

/** What a board said last of each of several things. */
interface NewestOf<One> {
  /** The owner is told of it, unless it is what it was told. */
  readonly holds: (one: One) => void;
  /** The owner begins anew, and knows none of them. */
  readonly again: () => void;
  readonly close: () => void;
}
interface Kept<One> {
  readonly what: One;
  told: boolean;
}

/** The lists of a board, each once it has all come. */
export type BoardLists = NewestOf<WholeCatalog>;
export const boardLists = (tell: (list: WholeCatalog) => void, nowMs: () => number): BoardLists =>
  newestOf(tell, allowance(LISTS_BURST, LIST_EVERY_MS, nowMs), LIST_EVERY_MS, keepNewest);

/** What a board says is in force of its settings, passed on as its lists are: the last of each. */
export type BoardSettings = NewestOf<SettingApplied>;
export const boardSettings = (tell: (said: SettingApplied) => void, nowMs: () => number): BoardSettings =>
  newestOf(tell, allowance(SETTINGS_BURST, SETTING_EVERY_MS, nowMs), SETTING_EVERY_MS, (kept, id, one) => {
    // A board has no more of them than its manifest may declare: what it says beyond that is of none.
    if (kept.has(id) || kept.size < SETTINGS_MAX) kept.set(id, one);
  });

function newestOf<One extends { readonly id: string }>(
  tell: (one: One) => void,
  may: () => boolean,
  everyMs: number,
  keep: (kept: Map<string, Kept<One>>, id: string, one: Kept<One>) => void,
): NewestOf<One> {
  const kept = new Map<string, Kept<One>>();
  let later: NodeJS.Timeout | undefined;
  const tellAll = (): void => {
    for (const one of kept.values()) {
      if (one.told) continue;
      if (!may()) {
        // What it holds by then is what is told.
        later ??= setTimeout(() => {
          later = undefined;
          tellAll();
        }, everyMs).unref();
        return;
      }
      one.told = true;
      tell(one.what);
    }
  };
  return {
    holds: (what) => {
      if (isDeepStrictEqual(kept.get(what.id)?.what, what)) return;
      keep(kept, what.id, { what, told: false });
      tellAll();
    },
    again: () => {
      for (const one of kept.values()) one.told = false;
      tellAll();
    },
    close: () => clearTimeout(later),
  };
}

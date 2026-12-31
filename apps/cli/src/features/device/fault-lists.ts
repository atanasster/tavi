import { randomUUID } from "node:crypto";

import {
  FAULT_LIMITS,
  type DeviceFault,
  type DeviceFaultList,
  type DeviceFaultsKept,
  type FaultKeep,
  type FaultLevel,
  type FaultPiece,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * What the lists of faults that a device sends come to: put together from their pieces, and set beside what was kept of
 * that device. A list is of one part of the device, and says nothing of another's: only a newer whole one of the same part
 * makes a fault of it gone.
 */

export interface WholeFaultList {
  readonly list: string;
  /** Null of a device that names no parts. */
  readonly from: string | null;
  readonly ageS: number;
  readonly codes: readonly string[];
  readonly more: boolean;
}

/** One list among a device's or a board's: the same name of another part is another. */
export const faultListKey = ({ list, from }: { readonly list: string; readonly from?: string | null | undefined }): string =>
  `${list}/${from ?? ""}`;

/** The most lists that one board is listened to on: each that it may declare, of each part it may have. */
export const FAULT_LISTS_MAX = 4 * FAULT_LIMITS.from;

/** Puts the pieces of a board's lists together: `more` is to come, or it is `wrong` where one does not follow the last. */
export function faultPieces(): (piece: FaultPiece) => WholeFaultList | "more" | "wrong" {
  const coming = new Map<string, { readonly codes: readonly string[]; readonly next: number; readonly more: boolean }>();
  return ({ list, from = null, ageS, n, last, codes, more = false }) => {
    const key = faultListKey({ list, from });
    const before = n === 0 ? { codes: [], next: 0, more: false } : coming.get(key);
    coming.delete(key);
    if (before === undefined || before.next !== n) return "wrong";
    const all = [...new Set([...before.codes, ...codes])];
    if (all.length > FAULT_LIMITS.codes) return "wrong";
    if (last) return { list, from, ageS, codes: all, more: before.more || more };
    const [oldest] = coming.keys();
    if (coming.size >= FAULT_LISTS_MAX && oldest !== undefined) coming.delete(oldest);
    coming.set(key, { codes: all, next: n + 1, more: before.more || more });
    return "more";
  };
}

/** The same list in pieces, each of which fits a message. */
export function piecesOf({ list, from, ageS, codes, more }: WholeFaultList): readonly FaultPiece[] {
  const count = Math.max(1, Math.ceil(codes.length / FAULT_LIMITS.piece));
  return Array.from({ length: count }, (_, n) => ({
    ...{ list, ageS, n, last: n === count - 1, codes: codes.slice(n * FAULT_LIMITS.piece, (n + 1) * FAULT_LIMITS.piece) },
    ...definedOnly({ from: from ?? undefined, more: more || undefined }),
  }));
}

const DAY_MS = 86_400_000;
/** How long the first lists of a device are told as one: a car's many computers are asked one after another. */
const FIRST_LISTS_MS = 600_000;
/** How long what is new of one device goes on being told as one, where it is much. */
const TOGETHER_MS = DAY_MS;
const KEEP_MS = { month: 30 * DAY_MS, year: 365 * DAY_MS } as const satisfies Record<FaultKeep, number>;

type Place = Pick<DeviceFaultList, "board" | "list" | "from">;
const isAt =
  ({ board, list, from }: Place) =>
  (other: Place): boolean =>
    other.board === board && other.list === list && other.from === from;

export interface HeardFaults extends WholeFaultList {
  readonly board: string | null;
  /** When that board was let in; null for a device that is one thing. */
  readonly boardSince: string | null;
  /** When it came, by the owner's clock. */
  readonly now: string;
  /** How much a new code in a list matters, by what is in force: what is told is not counted with what nobody is told of. */
  readonly levelOf: (place: Place) => FaultLevel | undefined;
  /** Whether what is kept goes back to the first list the device sent. Where it does not, nobody knows whether a code is new. */
  readonly knowsFirst: boolean;
}

/** How often one fault that came back is news again within a day: told once more each time, it would be told all day. */
const BACK_TOLD_MAX = 2;
/** What a fault is to whoever hears of it: another part of the device that has it too makes no other fault. */
const faultOf = ({ list, code }: Pick<DeviceFault, "list" | "code">): string => `${list}/${code}`;
const isThere = ({ goneSince }: DeviceFault): boolean => goneSince === null;

/** `kept` once this list was heard: the very same where it is older than the one that is held. */
export function withList(kept: DeviceFaultsKept, heard: HeardFaults): DeviceFaultsKept {
  const { board, boardSince, list, from, now, codes, more, levelOf } = heard;
  const nowMs = Date.parse(now);
  const readAt = new Date(nowMs - heard.ageS * 1_000).toISOString();
  const place = { board, list, from };
  const held = kept.lists.find(isAt(place));
  // One from a time that is still to come was noted while the clock was ahead, and is older than nothing.
  if (held !== undefined && readAt < held.readAt && held.readAt <= now) return kept;

  const isWithin = (since: string, ms: number): boolean => Math.abs(nowMs - Date.parse(since)) < ms;
  const isTold = (one: Place): boolean => levelOf(one) !== "info";
  const isToldAlike = (one: Place): boolean => isTold(one) === isTold(place);

  // Another part's list that comes long after the first is no beginning: the device was read before.
  const isFirst = kept.lists.every((one) => one.list !== list || isWithin(one.firstAt, FIRST_LISTS_MS));
  const kind = held !== undefined ? "new" : !heard.knowsFirst ? "unknown" : isFirst ? "first" : "new";
  /** What came lately of this device is told with these. */
  const open = kept.faults
    .filter(
      (fault) =>
        fault.came.kind === kind &&
        isToldAlike(fault) &&
        (kind === "unknown" || isWithin(fault.came.since, kind === "first" ? FIRST_LISTS_MS : TOGETHER_MS)),
    )
    .toSorted((one, other) => (one.came.since < other.came.since ? 1 : -1))[0]?.came;
  const came = open ?? { id: randomUUID().slice(0, 8), since: now, count: 1, kind };
  const isWithThese = (fault: DeviceFault): boolean => fault.came.id === came.id;

  const mine = new Map(kept.faults.filter(isAt(place)).map((fault) => [fault.code, fault]));
  /** What is told of one that was not in this list. While another part has it, its coming back here is no news of its own. */
  const newsOf = (code: string): Pick<DeviceFault, "came" | "news" | "back"> => {
    const alike = kept.faults.filter((fault) => fault.list === list && fault.code === code && isToldAlike(fault));
    const back = 1 + Math.max(-1, ...alike.filter((fault) => !isThere(fault) && isWithThese(fault)).map((fault) => fault.back));
    const last = Math.max(0, ...alike.map(({ news }) => news));
    const isNews = alike.length > 0 && heard.knowsFirst && back <= BACK_TOLD_MAX;
    return { came, back, news: alike.find(isThere)?.news ?? last + (isNews ? 1 : 0) };
  };
  const others = kept.faults
    .filter((fault) => !isAt(place)(fault) || !codes.includes(fault.code))
    .map((fault): DeviceFault => (isAt(place)(fault) && isThere(fault) && !more ? { ...fault, goneSince: readAt } : fault));
  const there = codes.map((code): DeviceFault => {
    const before = mine.get(code);
    if (before !== undefined && isThere(before)) return { ...before, lastSeen: readAt };
    const times = { firstSeen: before?.firstSeen ?? readAt, lastSeen: readAt, goneSince: null };
    return { ...place, code, ...times, timesBack: before === undefined ? 0 : before.timesBack + 1, ...newsOf(code) };
  });
  const faults = [...others, ...there];
  // One that another part has for longer is not new, so it is not counted with those that are.
  const known = new Set(faults.filter((fault) => isThere(fault) && !isWithThese(fault) && isToldAlike(fault)).map(faultOf));
  const together = new Set(faults.filter((fault) => isWithThese(fault) && !known.has(faultOf(fault))).map(faultOf));
  const counted = { ...came, count: Math.max(came.count, together.size) };
  return {
    lists: [...kept.lists.filter((one) => !isAt(place)(one)), { ...place, readAt, boardSince, firstAt: held?.firstAt ?? now, more }],
    faults: faults.map((fault) => (isWithThese(fault) ? { ...fault, came: counted } : fault)),
  };
}

/** Whether `after` has a code in this list that was not there `before` and is told: one that came back too often is not. */
export function hasNews(before: DeviceFaultsKept, after: DeviceFaultsKept, place: Place): boolean {
  const were = new Set(before.faults.filter((fault) => isAt(place)(fault) && isThere(fault)).map(({ code }) => code));
  return after.faults.some((fault) => isAt(place)(fault) && isThere(fault) && !were.has(fault.code) && fault.back <= BACK_TOLD_MAX);
}

/** Whether the next coming back of a fault that is gone is not told: what was told of it then still stands. */
export const isToldOut = ({ goneSince, back, came }: DeviceFault, nowMs: number): boolean =>
  goneSince !== null && back >= BACK_TOLD_MAX && Math.abs(nowMs - Date.parse(came.since)) < TOGETHER_MS;

/** No time that anything was: what it stands for is not known. */
const NO_TIME = new Date(0).toISOString();
/**
 * `kept` with nothing of what was, for a person who has it kept no longer: what is gone, since when the others were there, and
 * how often they came back. What was told of them stays told.
 */
export function withoutPast({ lists, faults }: DeviceFaultsKept): DeviceFaultsKept {
  return {
    lists: lists.map((list) => ({ ...list, firstAt: NO_TIME })),
    faults: faults
      .filter(({ goneSince }) => goneSince === null)
      .map((fault) => ({ ...fault, firstSeen: fault.lastSeen, timesBack: 0, came: { ...fault.came, since: NO_TIME } })),
  };
}

/** Whether there is room for this list: a device has no end of parts of its own. */
export const hasRoomFor = (kept: DeviceFaultsKept, place: Place): boolean =>
  kept.lists.some(isAt(place)) ||
  kept.lists.filter(({ board, list }) => board === place.board && list === place.list).length < FAULT_LIMITS.from;

/** `kept` without what `isStanding` says is no more, what is gone for longer than its person has it kept, and the longest gone past the most there may be. The very same where nothing goes. */
export function standingOf(
  kept: DeviceFaultsKept,
  { now, keeps, isStanding }: { readonly now: string; readonly keeps: FaultKeep; readonly isStanding: (list: DeviceFaultList) => boolean },
): DeviceFaultsKept {
  const lists = kept.lists.filter(isStanding);
  const since = new Date(Date.parse(now) - KEEP_MS[keeps]).toISOString();
  const gone = kept.faults
    .flatMap(({ goneSince }) => (goneSince === null || goneSince <= since ? [] : [goneSince]))
    .toSorted((one, other) => (one > other ? -1 : 1));
  const oldest = gone[FAULT_LIMITS.gone - 1] ?? "";
  const faults = kept.faults.filter(
    (fault) => lists.some(isAt(fault)) && (fault.goneSince === null || (fault.goneSince > since && fault.goneSince >= oldest)),
  );
  return lists.length === kept.lists.length && faults.length === kept.faults.length ? kept : { lists, faults };
}

/** Whether only the times differ at which the same was read again: that is not worth writing each time. */
export function isSameButRead(one: DeviceFaultsKept, other: DeviceFaultsKept): boolean {
  const lists = ({ lists: all }: DeviceFaultsKept) =>
    all
      .map(({ board, list, from, boardSince, more }) => JSON.stringify([board, list, from, boardSince, more]))
      .sort()
      .join();
  const faults = ({ faults: all }: DeviceFaultsKept) =>
    all
      .map(({ board, list, from, code, goneSince, came, news, back }) =>
        JSON.stringify([board, list, from, code, goneSince, came.id, came.count, news, back]),
      )
      .sort()
      .join();
  return lists(one) === lists(other) && faults(one) === faults(other);
}

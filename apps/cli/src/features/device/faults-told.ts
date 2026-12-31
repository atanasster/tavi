import { hearsOfFaults, localDateTime, type DeviceFault, type DeviceRecord, type HeartbeatSignal } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { quantityGivesOrder } from "@tavi/runtime";

import { isToldOut } from "./fault-lists.js";
import type { DeviceFaultsNow, FaultListNow, ReadFaults } from "./faults.js";

/**
 * What is told of the faults of the devices: to a chat that asks, and to the heartbeat. Who may read a device is told when each
 * list was read. Who may hear of its faults and of nothing else is told the code, its list and the day: the hour, or which part
 * of a car was read, would say when somebody else came home.
 */

const MINUTE_MS = 60_000;
const isThere = ({ goneSince }: DeviceFault): boolean => goneSince === null;
/** Whether it has any by its last list, though it may have named none. */
const hasAny = ({ faults, more }: ReadFaults): boolean => more || faults.some(isThere);
const statusOf = (read: readonly ReadFaults[]): "present" | "presentNotNamed" | "none" =>
  read.some(({ faults }) => faults.some(isThere)) ? "present" : read.some(hasAny) ? "presentNotNamed" : "none";

/** `2026-03-01`, in that zone. */
export function localDay(at: Date, timeZone: string): string {
  const { year, month, day } = localDateTime(at, timeZone);
  return [String(year), ...[month, day].map((part) => String(part).padStart(2, "0"))].join("-");
}

/** The codes a model may be given: one that reads like an order is no code, and only counted. */
function codesFor(faults: readonly DeviceFault[]): { readonly codes: readonly string[]; readonly codesNotShown?: number } {
  const all = [...new Set(faults.filter(isThere).map(({ code }) => code))];
  const codes = all.filter((code) => !quantityGivesOrder(code));
  return { codes, ...(codes.length === all.length ? {} : { codesNotShown: all.length - codes.length }) };
}

/** How many of those that are gone are given to a model, the last to go first. */
const GONE_MAX = 8;
const NOT_KNOWN = {
  notReadYet: "The device has not sent this list yet: whether it has a fault is not known. Do not say that all is well.",
  unavailable: "This list could not be read just now: whether it has a fault is not known. Do not say that all is well.",
  presentNotNamed: "The device has faults here that it did not name. Do not say that all is well.",
  present:
    "What a code means is not something the device said: when you explain one, say that it is general knowledge. Do not judge from it whether the thing is safe to use.",
  asOf: "Say when a list was read: what it has may have changed since.",
} as const;

/**
 * What is told of the lists of one name by the day alone, whichever boards and parts of the device have them: that there are
 * several, and that they were read on other days, is told to nobody who may not read it.
 */
function byDay(lists: readonly [FaultListNow, ...FaultListNow[]], dayOf: (at: string) => string): Readonly<Record<string, unknown>> {
  const read = lists.flatMap((one) => one.read);
  const what = definedOnly({ list: lists[0].safe.list, title: lists[0].safe.title });
  const having = read.filter(hasAny);
  // None has any only once each was read.
  if (having.length === 0 && lists.some((one) => one.read.length === 0)) return { ...what, status: "notReadYet" };
  const status = statusOf(having);
  // The oldest of them: that one was not looked at since.
  const [asOf = ""] = (having.length > 0 ? having : read).map(({ readAt }) => readAt).toSorted();
  return {
    ...{ ...what, status },
    ...(status === "present" ? codesFor(having.flatMap(({ faults }) => faults)) : {}),
    asOf: dayOf(asOf),
    ...(having.some(({ more }) => more) ? { more: true } : {}),
  };
}

/**
 * What a model is told of a device's faults, each list with its own answer: it has these, it has some that it did not name, it
 * had none, or it was not read yet. `when` says a time to who may read the device; without it only the day is told, by `dayOf`.
 */
export function faultsForModel(
  { lists, unread }: DeviceFaultsNow,
  {
    severalBoards,
    ...told
  }: { readonly severalBoards: boolean } & (
    | { readonly when: (at: string) => string }
    | { readonly when?: undefined; readonly dayOf: (at: string) => string }
  ),
): { readonly faults: readonly Readonly<Record<string, unknown>>[]; readonly notes: readonly string[] } {
  const timed =
    (when: (at: string) => string) =>
    ({ board, safe, read }: FaultListNow): Readonly<Record<string, unknown>>[] => {
      const what = { ...safe, ...(severalBoards && board !== null ? { board } : {}) };
      if (unread || read.length === 0) return [{ ...what, status: unread ? "unavailable" : "notReadYet" }];
      return read.map((one) => {
        const { from, readAt, more, faults: all } = one;
        const there = codesFor(all);
        const status = statusOf([one]);
        const gone = all
          .filter((fault) => !isThere(fault) && !quantityGivesOrder(fault.code))
          .toSorted((one, other) => (other.goneSince ?? "").localeCompare(one.goneSince ?? ""))
          .slice(0, GONE_MAX);
        const since = Object.fromEntries(
          all.filter((fault) => isThere(fault) && there.codes.includes(fault.code)).map(({ code, firstSeen }) => [code, when(firstSeen)]),
        );
        return {
          ...what,
          ...(from === null || quantityGivesOrder(from) ? {} : { from }),
          status,
          ...(status === "present" ? { ...there, firstSeen: since } : {}),
          asOf: when(readAt),
          ...(more ? { more: true } : {}),
          ...(gone.length === 0 ? {} : { gone: gone.map(({ code, goneSince }) => ({ code, goneBy: when(goneSince ?? "") })) }),
        };
      });
    };
  const faults =
    told.when !== undefined
      ? lists.flatMap(timed(told.when))
      : lists.flatMap((first, index) => {
          if (lists.findIndex(({ id }) => id === first.id) !== index) return [];
          if (unread) return [{ ...definedOnly({ list: first.safe.list, title: first.safe.title }), status: "unavailable" }];
          return [byDay([first, ...lists.slice(index + 1).filter(({ id }) => id === first.id)], told.dayOf)];
        });
  const has = (status: string): boolean => faults.some((one) => one["status"] === status);
  return {
    faults,
    notes: [
      ...(has("notReadYet") ? [NOT_KNOWN.notReadYet] : []),
      ...(has("unavailable") ? [NOT_KNOWN.unavailable] : []),
      ...(has("presentNotNamed") ? [NOT_KNOWN.presentNotNamed] : []),
      ...(has("present") ? [NOT_KNOWN.present] : []),
      ...(has("present") || has("presentNotNamed") || has("none") ? [NOT_KNOWN.asOf] : []),
    ],
  };
}

/** A device whose faults somebody is told of, and whether they may read it. */
export interface FaultsHeard {
  readonly device: Pick<DeviceRecord, "id" | "name" | "parts">;
  readonly faults: DeviceFaultsNow;
  readonly mayRead: boolean;
}

/** More new ones of a device than this are told as one, and so are those it had before its newest so many. */
const TOGETHER_FROM = 8;

type Told = Omit<HeartbeatSignal, "at" | "source" | "data"> & { readonly data: Readonly<Record<string, unknown>> };
const critical = { matters: "critical" };
type FaultThere = { readonly list: FaultListNow; readonly readAt: string; readonly fault: DeviceFault };

/** The first of those that are alike by `keyOf`, beside all of them. */
function groups<T>(all: readonly T[], keyOf: (one: T) => string): readonly (readonly [T, ...T[]])[] {
  const found = new Map<string, [T, ...T[]]>();
  for (const one of all) {
    const before = found.get(keyOf(one));
    if (before === undefined) found.set(keyOf(one), [one]);
    else before.push(one);
  }
  return [...found.values()];
}

/** What is told of the faults of one device, the newest first. */
function signalsOf({ device, faults: { nowMs, lists, unread, settling }, mayRead }: FaultsHeard, timeZone: string) {
  const mine = `device:fault:${device.id}:`;
  const incomplete: string[] = unread === true || settling === true ? [mine] : [];
  if (unread === true) return { signals: [], incomplete };
  const named = { device: device.name };
  // By its list and its code alone, to one who may not know that the device has several parts.
  const keyOf = ({ board, list, from, code }: DeviceFault): string =>
    `${mine}${sha256Hex(JSON.stringify(mayRead ? [board, list, from, code] : [list, code])).slice(0, 12)}`;
  const startOf = ({ came }: DeviceFault): string => `${mine}start:${came.id}`;
  const manyOf = ({ came }: DeviceFault): string => `${mine}many:${came.id}`;
  // The same with each start of the owner, since nothing says then what was told.
  const unknown = `${mine}unknown`;
  const several = `${mine}several`;

  const all = lists.flatMap((list) =>
    list.read.flatMap(({ readAt, faults }) => faults.map((fault): FaultThere => ({ list, readAt, fault }))),
  );
  const there = all.filter(({ fault }) => isThere(fault));
  /** Each that is told of, beside those of other parts that are the same to whoever is told; it came with the first of them. */
  const heard = groups(
    there.filter(({ list }) => list.level !== "info").toSorted((one, other) => one.fault.came.since.localeCompare(other.fault.came.since)),
    ({ fault }) => keyOf(fault),
  );
  const single = (those: (typeof heard)[number]): Told => {
    const [{ list, fault }] = those;
    const readAt = those.map((one) => one.readAt).toSorted()[0] ?? "";
    return {
      key: keyOf(fault),
      hash: String(fault.news),
      title:
        fault.came.kind === "unknown"
          ? "A device has a fault, and whether it is new is not known, since nothing is kept of what it had"
          : mayRead && fault.timesBack > 0
            ? "A device has a fault again that was gone"
            : "A device has a new fault",
      data: {
        ...named,
        list: list.safe.title ?? list.id,
        code: quantityGivesOrder(fault.code) ? "one that is not shown, since it reads like an instruction" : fault.code,
        ...(mayRead
          ? {
              ...(fault.board === null || device.parts.length < 2 ? {} : { board: fault.board }),
              ...(fault.from === null || quantityGivesOrder(fault.from) ? {} : { from: fault.from }),
              readAt: new Date(Math.floor(Date.parse(readAt) / MINUTE_MS) * MINUTE_MS).toISOString(),
            }
          : { day: localDay(new Date(readAt), timeZone) }),
        ...(those.some((one) => one.list.level === "critical") ? critical : {}),
      },
    };
  };
  /** How many different ones are in these: the parts that have the same are no more. */
  const countOf = (those: typeof heard): number => new Set(those.map(([{ fault }]) => JSON.stringify([fault.list, fault.code]))).size;
  const told = groups(heard, ([{ fault }]) => fault.came.id)
    .toSorted(([[one]], [[other]]) => {
      const isUnknown = ({ fault }: FaultThere): number => Number(fault.came.kind === "unknown");
      return isUnknown(one) - isUnknown(other) || other.fault.came.since.localeCompare(one.fault.came.since);
    })
    .flatMap((those): { readonly signal: Told; readonly of: typeof heard }[] => {
      const [[{ fault }]] = those;
      const { kind, count } = fault.came;
      const isCritical = those.flat().some(({ list }) => list.level === "critical");
      const as = (key: string, hash: string, title: string) => [
        { signal: { key, hash, title, data: { ...named, faults: countOf(those), ...(isCritical ? critical : {}) } }, of: those },
      ];
      if (kind === "first") return as(startOf(fault), "start", "A device was read for the first time, and had faults already");
      if (count <= TOGETHER_FROM) return those.map((one) => ({ signal: single(one), of: [one] }));
      if (kind === "new") return as(manyOf(fault), String(count), "A device has many new faults at once");
      return as(unknown, "unknown", "A device has several faults, and which are new is not known, since nothing is kept of what it had");
    });
  const alone = told.slice(0, TOGETHER_FROM);
  const others = told.slice(TOGETHER_FROM).flatMap(({ of }) => of);
  const signals = [
    ...alone.map(({ signal }) => signal),
    ...(others.length === 0
      ? []
      : [{ key: several, hash: "several", title: "A device has several faults", data: { ...named, faults: countOf(others) } }]),
  ];
  // What was told is not gone once it is told with others, or once its person wants to hear no more of its list. Nor is one
  // that comes and goes: it would be new to the heartbeat each time.
  const known = all
    .filter(({ fault }) => isThere(fault) || isToldOut(fault, nowMs))
    .flatMap(({ fault }) => [
      ...(isThere(fault) ? [several] : []),
      ...(fault.came.kind === "first"
        ? [startOf(fault)]
        : [keyOf(fault), ...(fault.came.kind === "unknown" ? [unknown] : fault.came.count > TOGETHER_FROM ? [manyOf(fault)] : [])]),
    ]);
  const keys = new Set(signals.map(({ key }) => key));
  return { signals, incomplete: [...incomplete, ...[...new Set(known)].filter((key) => !keys.has(key))] };
}

/**
 * What the heartbeat should hear of the devices' faults. A new one of a list that matters is one signal while it is there, and
 * another once it was gone and came back, a few times a day at most; those that were there as the device was first read are one,
 * with their number, and so are many that came at once, which is told again as they grow. Of a list that nobody is to be told
 * of, there is none. While what is kept could not be read, and while nothing is kept and the device did not say it again yet,
 * what was told still stands. The devices take turns, with what is critical before all else: a heartbeat hears only so much,
 * and one device with many faults is not to hide the first of another.
 */
export function faultSignals(
  heard: readonly FaultsHeard[],
  timeZone: string,
): { readonly signals: readonly Told[]; readonly incomplete: readonly string[] } {
  const each = heard.map((one) => signalsOf(one, timeZone));
  const turnOf = ({ data }: Told, index: number): number => (data["matters"] === critical.matters ? index : TOGETHER_FROM + 1 + index);
  return {
    signals: each
      .flatMap(({ signals }) => signals.map((signal, index) => ({ signal, turn: turnOf(signal, index) })))
      .toSorted((one, other) => one.turn - other.turn)
      .map(({ signal }) => signal),
    incomplete: each.flatMap(({ incomplete }) => incomplete),
  };
}

/** Whether what one may do with a device has them told of its faults with their times, by the day, or not at all. */
export const hearsFaults = (can: Parameters<typeof hearsOfFaults>[0]): "times" | "days" | undefined =>
  can.includes("read") ? "times" : hearsOfFaults(can) ? "days" : undefined;

import { hostAndPort, JOIN_TICKET_MS, type JoinUnit, type LinkNotAsked } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { UnitPlace } from "./nearby.js";
import { createNumbers, type Revealed, type UnitNumber } from "./numbers.js";

/** The most that ask at once, and of them from one address: anybody on the network can ask, and as anyone. */
const ASKERS_MAX = 4;
const ASKERS_PER_ADDRESS = 2;
/** One not heard from for this long asks no more: it says so again every 30 seconds while its code is shown. */
const ASKER_HOLDS_MS = 75_000;
/** One that did not answer is not called again sooner than this. */
const FAILED_HOLDS_MS = 5_000;
/** How long one that a person turned away stays so: as long as its code is good. */
const TURNED_AWAY_MS = JOIN_TICKET_MS;
/** A person turns them away one by one: the oldest is forgotten for one more. */
const TURNED_AWAY_MAX = 32;

/** A unit whose person picked this server on its screen. What it says of itself nothing has proved. */
export interface Asker {
  readonly at: string;
  readonly says: JoinUnit;
  readonly sinceMs: number;
}

export interface AskersOptions {
  /** Whether a unit may be called back there. */
  readonly mayCall: (place: UnitPlace) => boolean;
  /** Asks whoever is there, which says it is `unit`, who it is; throws when nobody says. Once for each that is new to the list. */
  readonly call: (place: UnitPlace, unit: string) => Promise<JoinUnit>;
  readonly now: () => number;
}

/** What a unit that asks is told: why it is not listed, or the value that its number is made with, until it said its own. */
export interface AskedUnit {
  readonly refused?: LinkNotAsked;
  readonly nonce?: string;
}

/** The units that ask to be added, for as long as they do. */
export interface Askers {
  /** One asks, from this address, and is listed or not. `commit` is what holds it to a value of its own, for a number in place of a code. */
  readonly ask: (unit: string, place: UnitPlace, commit?: string) => Promise<AskedUnit>;
  /** It says its value: whether that is the one it was held to, and its number is made. */
  readonly reveal: (place: UnitPlace, said: Revealed) => boolean;
  /** The number of one that is listed, once it is made and while it is good. */
  readonly numberOf: (unit: string, place: UnitPlace) => UnitNumber["made"];
  /**
   * A person picked another number than is on it, or found none of them there: it is listed no more until it asks with
   * another. With `made`, that one alone: the unit may show the next already.
   */
  readonly endNumber: (unit: string, place: UnitPlace, made?: UnitNumber["made"]) => void;
  /** A person said no to it, or to its number, since. */
  readonly isDeclined: (unit: string, place: UnitPlace) => boolean;
  /** Those listed, the one that has asked longest first. */
  readonly list: () => readonly Asker[];
  /** A person says that it is not theirs. */
  readonly turnAway: (unit: string, place: UnitPlace) => void;
  /** It was brought in, or its code is worth nothing now: it is listed no more, and was not turned away. */
  readonly forget: (unit: string, place: UnitPlace) => void;
}

interface Kept {
  readonly place: UnitPlace;
  readonly sinceMs: number;
  heardMs: number;
  /** It was called back: whether it is the one that asked. */
  readonly called: Promise<boolean>;
  /** What it said it is, once it answered; or when it was given up. */
  says: JoinUnit | undefined;
  failedMs: number | undefined;
  number: UnitNumber | undefined;
  /** A person ended its number. It is told so as long as it asks with that one. */
  ended: boolean;
}

const keyOf = (unit: string, { address, port }: UnitPlace): string => `${hostAndPort(address, port)} ${unit}`;

/**
 * Keeps the units that ask. Each is called back at the address it asked from and nowhere else, so that asking has this
 * computer reach nothing that whoever asks could not reach itself; and one that does not answer there keeps its place a
 * few seconds, so that asking again and again has it call no more often.
 */
export function createAskers({ mayCall, call, now }: AskersOptions): Askers {
  const askers = new Map<string, Kept>();
  const turnedAway = new Map<string, number>();
  const numbers = createNumbers(now);
  const expire = (): void => {
    const at = now();
    for (const [key, { heardMs, failedMs }] of askers)
      if (at - heardMs >= ASKER_HOLDS_MS || (failedMs !== undefined && at - failedMs >= FAILED_HOLDS_MS)) askers.delete(key);
    for (const [key, untilMs] of turnedAway) if (untilMs <= at) turnedAway.delete(key);
  };
  const opened = (unit: string, place: UnitPlace): Kept => {
    // Another than the one that asked, or one that needs no home, is none to list. That nobody answered is told to whoever
    // asked, and is no line of the log's: anybody could fill that.
    const answer = call(place, unit).then(
      (says) => (says.unit === unit && says.state === "new" ? says : undefined),
      () => undefined,
    );
    const called = answer.then((says) => {
      kept.says = says;
      if (says === undefined) kept.failedMs = now();
      return says !== undefined;
    });
    const kept: Kept = {
      place,
      sinceMs: now(),
      heardMs: now(),
      called,
      says: undefined,
      failedMs: undefined,
      number: undefined,
      ended: false,
    };
    return kept;
  };
  /** The one listed there, or being called. */
  const listed = (unit: string, place: UnitPlace): Kept | undefined => {
    expire();
    const kept = askers.get(keyOf(unit, place));
    return kept?.ended === true ? undefined : kept;
  };
  /** The value to give it, if it is due one: the same again until it said its own, and none beside a number that is made. */
  const nonceFor = (kept: Kept, commit: string | undefined): string | undefined => {
    if (commit === undefined) kept.number = undefined;
    else if (kept.number?.commit !== commit || numbers.isOver(kept.number)) kept.number = numbers.begin(commit);
    return kept.number?.made === undefined ? kept.number?.nonce : undefined;
  };
  return {
    ask: async (unit, place, commit) => {
      if (!mayCall(place)) return { refused: "unreachable" };
      expire();
      const key = keyOf(unit, place);
      if (turnedAway.has(key)) return { refused: "declined" };
      let kept = askers.get(key);
      if (kept?.ended === true) {
        if (commit === kept.number?.commit) {
          kept.heardMs = now();
          return { refused: "declined" };
        }
        // Somebody pressed for another on the unit.
        askers.delete(key);
        kept = undefined;
      }
      if (kept === undefined) {
        const beside = [...askers.values()].filter(({ place: { address } }) => address === place.address).length;
        if (askers.size >= ASKERS_MAX || beside >= ASKERS_PER_ADDRESS) return { refused: "full" };
        kept = opened(unit, place);
        askers.set(key, kept);
      }
      kept.heardMs = now();
      const isIt = await kept.called;
      // A person may have said so meanwhile.
      if (turnedAway.has(key)) return { refused: "declined" };
      return isIt ? definedOnly({ nonce: nonceFor(kept, commit) }) : { refused: "unreachable" };
    },
    reveal: (place, said) => {
      const number = listed(said.unit, place)?.number;
      return number !== undefined && !numbers.isOver(number) && numbers.make(number, said);
    },
    numberOf: (unit, place) => {
      const number = listed(unit, place)?.number;
      return number === undefined || numbers.isOver(number) ? undefined : number.made;
    },
    endNumber: (unit, place, made) => {
      const kept = listed(unit, place);
      if (kept?.number !== undefined && (made === undefined || kept.number.made === made)) kept.ended = true;
    },
    isDeclined: (unit, place) => {
      expire();
      const key = keyOf(unit, place);
      return turnedAway.has(key) || askers.get(key)?.ended === true;
    },
    list: () => {
      expire();
      return [...askers.values()]
        .flatMap(({ place: { address, port }, says, sinceMs, ended }) =>
          says === undefined || ended ? [] : [{ at: hostAndPort(address, port), says, sinceMs }],
        )
        .sort((one, other) => one.sinceMs - other.sinceMs);
    },
    turnAway: (unit, place) => {
      const key = keyOf(unit, place);
      askers.delete(key);
      turnedAway.delete(key);
      const [oldest] = turnedAway.keys();
      if (oldest !== undefined && turnedAway.size >= TURNED_AWAY_MAX) turnedAway.delete(oldest);
      turnedAway.set(key, now() + TURNED_AWAY_MS);
    },
    forget: (unit, place) => {
      const key = keyOf(unit, place);
      askers.delete(key);
      turnedAway.delete(key);
    },
  };
}

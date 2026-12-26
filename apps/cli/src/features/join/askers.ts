import { hostAndPort, JOIN_TICKET_MS, type JoinUnit, type LinkNotAsked } from "@tavi/contracts";

import type { UnitPlace } from "./nearby.js";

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

/** The units that ask to be added, for as long as they do. */
export interface Askers {
  /** One asks, from this address: undefined once it is listed, or why it is not. */
  readonly ask: (unit: string, place: UnitPlace) => Promise<LinkNotAsked | undefined>;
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
    const kept: Kept = { place, sinceMs: now(), heardMs: now(), called, says: undefined, failedMs: undefined };
    return kept;
  };
  return {
    ask: async (unit, place) => {
      if (!mayCall(place)) return "unreachable";
      expire();
      const key = keyOf(unit, place);
      if (turnedAway.has(key)) return "declined";
      let kept = askers.get(key);
      if (kept === undefined) {
        const beside = [...askers.values()].filter(({ place: { address } }) => address === place.address).length;
        if (askers.size >= ASKERS_MAX || beside >= ASKERS_PER_ADDRESS) return "full";
        kept = opened(unit, place);
        askers.set(key, kept);
      }
      kept.heardMs = now();
      const isIt = await kept.called;
      // A person may have said so meanwhile.
      if (turnedAway.has(key)) return "declined";
      return isIt ? undefined : "unreachable";
    },
    list: () => {
      expire();
      return [...askers.values()]
        .flatMap(({ place: { address, port }, says, sinceMs }) =>
          says === undefined ? [] : [{ at: hostAndPort(address, port), says, sinceMs }],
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

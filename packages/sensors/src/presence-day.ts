import { HOME_WAS_STEP_S, HOME_WAS_STEPS } from "@tavi/contracts";

import { SOURCE_DOWN_MS, type HomeLedger } from "./home.js";

/**
 * In which quarters of an hour somebody was in a room over the last 24, for the screens that a person lets show it. It is in
 * memory only, and only of the sensors that such a screen shows: with none, nothing is noted, and what was is gone. That
 * nobody was there is said only of a quarter that was known from its beginning to its end.
 */

const STEP_MS = HOME_WAS_STEP_S * 1_000;
/** Looked at so long ago, this computer slept meanwhile; set back by more, its clock says another time. */
const ASIDE_MS = 3 * 60_000;

/** A sensor of who is there, in its room: in another room it says nothing of what was in the one before. */
export interface PresencePlace {
  readonly sensor: string;
  readonly room: string;
}

export interface PresenceDays {
  /** Notes these from now on, and forgets every other. */
  follow(places: readonly PresencePlace[]): void;
  /** Looks at how they are: as any of them changes, and at least every minute. */
  look(ledger: Pick<HomeLedger, "now">): void;
  /** The day as a screen is sent it (`HomeRoom.was`): the same from one quarter to the next while nobody comes or goes. */
  day(place: PresencePlace): string | undefined;
}

type State = "somebody" | "nobody" | "unknown";
interface Noted {
  readonly sensor: string;
  /** How it was as it was looked at last. */
  state: State;
  /** Of each quarter since 1970, what was noted in any part of it. */
  readonly quarters: Map<number, { somebody: boolean; unknown: boolean }>;
}

const keyOf = ({ sensor, room }: PresencePlace): string => JSON.stringify([sensor, room]);
const quarterOf = (at: number): number => Math.floor(at / STEP_MS);

export function createPresenceDays({ wallMs = Date.now }: { readonly wallMs?: () => number } = {}): PresenceDays {
  let noted = new Map<string, Noted>();
  let looked: number | undefined;
  let wokeAt: number | undefined;

  /** It was so from `from` until just before `until`, or at that one moment. */
  const note = ({ quarters }: Noted, state: State, from: number, until: number): void => {
    const last = quarterOf(Math.max(from, until - 1));
    for (let quarter = Math.max(quarterOf(from), last - HOME_WAS_STEPS); quarter <= last; quarter += 1) {
      const was = quarters.get(quarter) ?? { somebody: false, unknown: false };
      was.somebody ||= state === "somebody";
      was.unknown ||= state === "unknown";
      quarters.set(quarter, was);
    }
  };

  return {
    follow(places) {
      const now = wallMs();
      noted = new Map(
        places.map((place) => {
          const key = keyOf(place);
          const begun: Noted = { sensor: place.sensor, state: "unknown", quarters: new Map() };
          note(begun, "unknown", now, now);
          return [key, noted.get(key) ?? begun];
        }),
      );
    },
    look(ledger) {
      const now = wallMs();
      const since = looked ?? now;
      looked = now;
      const slept = now - since > ASIDE_MS;
      const isOtherTime = since - now > ASIDE_MS;
      if (slept) wokeAt = now;
      for (const one of noted.values()) {
        if (isOtherTime) {
          one.quarters.clear();
          one.state = "unknown";
        }
        const said = ledger.now(one.sensor, "presence");
        // What was said before it slept may be over: its home system has as long to say so as to be reached again.
        const isOld =
          wokeAt !== undefined &&
          now >= wokeAt &&
          now - wokeAt < SOURCE_DOWN_MS &&
          !((said?.heardAt ?? Number.NEGATIVE_INFINITY) >= wokeAt);
        const state: State =
          said === undefined || said.lost || isOld || said.fact.is !== "presence" ? "unknown" : said.fact.there ? "somebody" : "nobody";
        note(one, slept ? "unknown" : one.state, isOtherTime ? now : Math.min(since, now), now);
        note(one, state, now, now);
        one.state = state;
        for (const quarter of one.quarters.keys()) if (quarter <= quarterOf(now) - HOME_WAS_STEPS) one.quarters.delete(quarter);
      }
    },
    day(place) {
      const quarters = noted.get(keyOf(place))?.quarters;
      if (quarters === undefined) return undefined;
      const last = quarterOf(wallMs());
      return Array.from({ length: HOME_WAS_STEPS }, (_, step) => {
        const was = quarters.get(last - HOME_WAS_STEPS + 1 + step);
        return was?.somebody === true ? "1" : was === undefined || was.unknown ? "-" : "0";
      }).join("");
    },
  };
}

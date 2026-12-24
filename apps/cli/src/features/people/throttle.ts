import { randomBytes } from "node:crypto";

import { sha256Hex } from "@tavi/node-kit";

/**
 * How long somebody guessing at one name waits.
 *
 * Every wrong password doubles the wait before the next is looked at, from a second to five minutes, and the right one
 * clears it. Never a lock that stays: there is no email to get back in with, so locking a name would be a way to shut
 * its person out. A name nobody has waits as any other does, so a wait does not say who lives here.
 */

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 5 * 60_000;
/** A name left alone this long after its wait starts again from the first. */
const FORGOTTEN_MS = 60 * 60_000;

interface Tries {
  readonly wrong: number;
  readonly until: number;
}

export type Try =
  | { readonly waitMs: number }
  | {
      /** The password was right: nothing is held against the next. */
      readonly right: () => void;
      /** It was never checked: as if it had not been taken. */
      readonly undo: () => void;
    };

export interface Throttle {
  /**
   * Take a try for `key`, or how long to wait before one is taken. It counts as wrong from the moment it is taken, so
   * many sent together are one try and not many.
   */
  readonly take: (key: string) => Try;
  readonly clear: (key: string) => void;
}

export function createThrottle(now: () => number): Throttle {
  // Typed names are anyone's to invent, and none may push out another's wait: so each is one of 65,536 places, which
  // place is this process's secret, and there is never one more.
  const secret = randomBytes(16).toString("hex");
  const placeOf = (key: string): string => sha256Hex(`${secret}${key}`).slice(0, 4);
  const places = new Map<string, Tries>();
  return {
    take: (key) => {
      const at = now();
      const place = placeOf(key);
      const before = places.get(place);
      if (before !== undefined && before.until > at) return { waitMs: before.until - at };
      const wrong = before === undefined || at - before.until > FORGOTTEN_MS ? 1 : before.wrong + 1;
      const taken = { wrong, until: at + Math.min(FIRST_WAIT_MS * 2 ** (wrong - 1), LONGEST_WAIT_MS) };
      places.set(place, taken);
      return {
        right: () => {
          places.delete(place);
        },
        undo: () => {
          if (places.get(place) !== taken) return;
          if (before === undefined) places.delete(place);
          else places.set(place, before);
        },
      };
    },
    clear: (key) => {
      places.delete(placeOf(key));
    },
  };
}

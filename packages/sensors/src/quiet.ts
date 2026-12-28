import type { QuietHabit } from "@tavi/contracts";

/**
 * How long each sensor is used to being silent. Many speak only when something changes, so an hour with no word is a
 * steady night to one and a dead battery to another. What it was known to do twice it may do again: the longest spell of
 * all may have been an empty battery, and is not gone by. One that says how often it speaks is given two of those.
 */

/** No sensor is given up sooner. */
const LEAST_MS = 30 * 60_000;
/** Of one that was not followed long enough to know its nights. */
export const READING_SILENT_MS = 60 * 60_000;
const FOLLOWED_MS = 48 * 60 * 60_000;
/** A longer spell is no habit. */
const MOST_MS = 6 * 60 * 60_000;
/** Spells are as long as each other only nearly. */
const MARGIN = 1.1;

export interface QuietHabits {
  /** It was heard, on the monotonic clock. */
  heard(sensor: string, ms: number): void;
  /** It says that it speaks at least this often; 0, that it says so no more. */
  expects(sensor: string, everyMs: number): void;
  /** It could not have been heard: the spell it is in says nothing of it. */
  broke(sensor: string): void;
  /** With no word for so long, it is not heard any more. */
  silentAfterMs(sensor: string): number;
  of(sensor: string): QuietHabit;
  /** What was known of it before the owner started. */
  restore(sensor: string, habit: QuietHabit): void;
}

const NONE: QuietHabit = { longestMs: 0, secondMs: 0, followedMs: 0 };

export function createQuietHabits(): QuietHabits {
  const habits = new Map<string, QuietHabit>();
  const last = new Map<string, number>();
  const every = new Map<string, number>();
  const of = (sensor: string): QuietHabit => habits.get(sensor) ?? NONE;
  return {
    heard(sensor, ms) {
      const before = last.get(sensor);
      if (before !== undefined && ms <= before) return;
      last.set(sensor, ms);
      if (before === undefined || ms - before > MOST_MS) return;
      const spell = ms - before;
      const { longestMs, secondMs, followedMs } = of(sensor);
      habits.set(sensor, {
        longestMs: Math.max(longestMs, spell),
        secondMs: Math.max(secondMs, Math.min(longestMs, spell)),
        followedMs: followedMs + spell,
      });
    },
    expects: (sensor, everyMs) => void every.set(sensor, everyMs),
    broke: (sensor) => void last.delete(sensor),
    silentAfterMs(sensor) {
      const { secondMs, followedMs } = of(sensor);
      const known = followedMs < FOLLOWED_MS ? READING_SILENT_MS : Math.min(MOST_MS, Math.max(LEAST_MS, secondMs * MARGIN));
      return Math.max(known, 2 * (every.get(sensor) ?? 0));
    },
    of,
    restore(sensor, habit) {
      if (habit.followedMs > of(sensor).followedMs) habits.set(sensor, habit);
    },
  };
}

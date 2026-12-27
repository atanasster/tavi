import { HOME_READING_KINDS, type HomeHistoryKeep, type HomeReadingKind, type HomeSensors } from "./home-sensors.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * What the home's readings were: for every ten minutes the lowest, the average and the highest, kept for thirty days, and
 * of the hours for a year where a person wants that. Only of the readings they turned it on for (`sensor.home`,
 * `history`), and never of a door, an alarm or whether somebody is there. In UTC: a day of the home's is made of them as it
 * is shown.
 */

export const HOME_HISTORY_STEP_S = 600;
export const HOME_HISTORY_HOUR_S = 3_600;
export const HOME_HISTORY_DAYS = 30;
export const HOME_HISTORY_YEAR_DAYS = 365;

export type HomeHistoryStep = typeof HOME_HISTORY_STEP_S | typeof HOME_HISTORY_HOUR_S;

/** Ten minutes or an hour of one reading, in tenths of its unit. One in which nothing was heard is not there. */
export interface HomeHistoryStretch {
  /** Its beginning, in seconds since 1970. */
  readonly at: number;
  readonly low: number;
  readonly mean: number;
  readonly high: number;
  /** For how many of its seconds the reading was known, at least one: less than all of them beside a restart. */
  readonly covered: number;
}

/** Two parts of one stretch as one: its average is of the time each was known for. */
export function joinedStretch(one: HomeHistoryStretch, other: HomeHistoryStretch, step: HomeHistoryStep): HomeHistoryStretch {
  const covered = one.covered + other.covered;
  return {
    at: one.at,
    low: Math.min(one.low, other.low),
    mean: (one.mean * one.covered + other.mean * other.covered) / covered,
    high: Math.max(one.high, other.high),
    covered: Math.min(step, covered),
  };
}

/** How long a sensor is used to being silent: its two longest spells, and for how long it was followed. */
export interface QuietHabit {
  readonly longestMs: number;
  readonly secondMs: number;
  readonly followedMs: number;
}

/** One reading of one sensor. */
export interface HomeHistoryOf {
  readonly sensor: string;
  readonly is: HomeReadingKind;
}
/** What is known of one from before: until when it is written, in seconds since 1970, and its sensor's habit. */
export interface HomeHistoryKnown extends HomeHistoryOf {
  readonly until: number;
  readonly habit: QuietHabit;
}
export interface HomeHistoryBatch extends HomeHistoryKnown {
  readonly stretches: readonly HomeHistoryStretch[];
}

/** One that is kept, and for how long. */
export interface HomeHistoryKept extends HomeHistoryOf {
  readonly keep: HomeHistoryKeep;
}
/** What is kept of a home: each sensor of a kind that a person turned it on for. */
export const homeHistoryKept = (home: HomeSensors | undefined): readonly HomeHistoryKept[] => {
  const history = home?.history;
  if (home === undefined || history === undefined) return [];
  return home.sensors.flatMap(({ sensor, is }) => {
    const kind = HOME_READING_KINDS.find((one) => one === is);
    return kind === undefined || !history.kinds.includes(kind) ? [] : [{ sensor, is: kind, keep: history.keep }];
  });
};

interface HomeHistoryRepositoryPortDefinition {
  /**
   * These are kept from now on, each for as long as it says. Answers what is known of each. It deletes nothing: that is done as the
   * setting is saved, for one that cannot be read is no wish to have all of it gone.
   */
  keep(workspaceId: string, kept: readonly HomeHistoryKept[]): readonly HomeHistoryKnown[];
  /** Adds these, each to what its ten minutes hold already, and deletes what is past its time, unless the clock has just moved by days. One that is not kept any more is passed over. */
  add(workspaceId: string, batches: readonly HomeHistoryBatch[], now: number): void;
  /** Those that begin from `from` on and before `until`, the oldest first. */
  stretches(workspaceId: string, of: HomeHistoryOf, step: HomeHistoryStep, from: number, until: number): readonly HomeHistoryStretch[];
}
export type HomeHistoryRepositoryPort = AsyncRepository<HomeHistoryRepositoryPortDefinition>;

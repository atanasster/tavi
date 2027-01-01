import { z } from "zod";

import { partSensorId, placesOf, type Home, type HomeThing } from "./home.js";
import { isReadingKind, type HomeHistoryKeep, type HomeReadingKind, type HomeSensors } from "./home-sensors.js";
import type { AsyncRepository } from "./persistence-types.js";
import { isMeterTrait, METER_TRAITS, type MeterTrait } from "./things.js";

/**
 * What the home's readings were: for every ten minutes the lowest, the average and the highest, kept for thirty days, and
 * of the hours for a year where a person wants that. Only of the readings they turned it on for (`home`, `history`) and of
 * what each thing draws that they said it of (`remember`), and never of a door, an alarm or whether somebody is there. In UTC:
 * a day of the home's is made of them as it is shown.
 */

export const HOME_HISTORY_STEP_S = 600;
export const HOME_HISTORY_HOUR_S = 3_600;
export const HOME_HISTORY_DAYS = 30;
export const HOME_HISTORY_YEAR_DAYS = 365;

export type HomeHistoryStep = typeof HOME_HISTORY_STEP_S | typeof HOME_HISTORY_HOUR_S;

/** What a series is of: a reading, or what a thing draws. */
export type HomeHistoryKind = HomeReadingKind | MeterTrait;

/**
 * Ten minutes or an hour of one reading, in tenths of its unit: whole ones, but of a kind that Tavi has no word for. Of what a
 * thing draws, in milliwatts; of a counter (`energy`), the milliwatts at which it went on, so that what was used is `usedIn` it.
 * One in which nothing was heard is not there.
 */
export interface HomeHistoryStretch {
  /** Its beginning, in seconds since 1970. */
  readonly at: number;
  readonly low: number;
  readonly mean: number;
  readonly high: number;
  /** For how many of its seconds the reading was known, at least one: less than all of them beside a restart. */
  readonly covered: number;
}

/** A figure of a stretch in the unit its reading is told in: a reading's is kept in tenths, and what a thing draws in milliwatts. */
export const keptFigure = (is: HomeHistoryKind, kept: number): number => kept / (isMeterTrait(is) ? 1_000 : 10);

/** What was used in a stretch of what a thing draws, or of its counter, in milliwatt-hours. */
export const usedIn = ({ mean, covered }: Pick<HomeHistoryStretch, "mean" | "covered">): number => (mean * covered) / 3_600;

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

/** One reading of one sensor, or what one part of a thing draws (`partSensorId`). */
export interface HomeHistoryOf {
  readonly sensor: string;
  readonly is: HomeHistoryKind;
}
/** What is known of one from before: until when it is written, in seconds since 1970, and its sensor's habit. */
export interface HomeHistoryKnown extends HomeHistoryOf {
  readonly until: number;
  readonly habit: QuietHabit;
  /** Of a counter: what it said then. */
  readonly counter?: number;
}
export interface HomeHistoryBatch extends HomeHistoryKnown {
  readonly stretches: readonly HomeHistoryStretch[];
}

/** One that is kept, and for how long. */
export interface HomeHistoryKept extends HomeHistoryOf {
  readonly keep: HomeHistoryKeep;
}
/** What is kept of a home's sensors: each of a kind that a person turned it on for. */
export const readingsKept = (home: HomeSensors | undefined): readonly HomeHistoryKept[] => {
  const history = home?.history;
  if (home === undefined || history === undefined) return [];
  return home.sensors.flatMap(({ sensor, is }) =>
    isReadingKind(is) && history.kinds.includes(is) ? [{ sensor, is, keep: history.keep }] : [],
  );
};

/** What of a thing is a series where what it draws is remembered. */
export const metersOf = ({ id, has }: Pick<HomeThing, "id" | "has">): readonly { readonly sensor: string; readonly is: MeterTrait }[] =>
  has.flatMap(({ part, is }) => (isMeterTrait(is) ? [{ sensor: partSensorId(id, part), is }] : []));
/** What is kept of the things of a home: of each that a person said it of, in a room or in none. */
export const metersKept = (home: Pick<Home, "things"> | undefined): readonly HomeHistoryKept[] =>
  (home?.things ?? []).flatMap((thing) => {
    const { remember: keep } = thing;
    return keep === undefined ? [] : metersOf(thing).map((of) => ({ ...of, keep }));
  });
/** All that is kept of a home. */
export const homeHistoryKept = (home: Home | undefined): readonly HomeHistoryKept[] =>
  home === undefined ? [] : [...readingsKept(placesOf(home)), ...metersKept(home)];

const HistoryOfMeterSchema = z.strictObject({ sensor: z.string().max(400), is: z.enum(METER_TRAITS) });
/** One series that goes on as another: what the thing in whose place a new one was put had drawn. */
export const HomeHistoryMoveSchema = z.strictObject({ from: HistoryOfMeterSchema, to: HistoryOfMeterSchema });
export type HomeHistoryMove = z.infer<typeof HomeHistoryMoveSchema>;
/**
 * What was remembered of `old` as the history of `by`, which takes its place or is the same one described anew: the first part of
 * each that measures the same, and so on. A series that both have stays where it is.
 */
export const metersMoved = (old: Pick<HomeThing, "id" | "has">, by: Pick<HomeThing, "id" | "has">): readonly HomeHistoryMove[] => {
  const [before, after] = [metersOf(old), metersOf(by)];
  const others = (its: typeof before, of: typeof before) =>
    its.filter(({ sensor, is }) => !of.some((one) => one.sensor === sensor && one.is === is));
  const left = others(after, before);
  return others(before, after).flatMap((from) => {
    const at = left.findIndex(({ is }) => is === from.is);
    return at === -1 ? [] : left.splice(at, 1).map((to) => ({ from, to }));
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

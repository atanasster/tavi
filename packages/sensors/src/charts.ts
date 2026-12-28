import {
  digitsThatFit,
  HOME_CHART_DAYS,
  HOME_CHART_HOURS,
  HOME_CHART_STEPS,
  HOME_DAY_STEPS,
  HOME_HISTORY_STEP_S,
  HOME_HISTORY_YEAR_DAYS,
  instantForLocalTime,
  localDateTime,
  shiftLocalDate,
  type HomeChart,
  type HomeDay,
  inDigits,
  isOtherKind,
  type HomeHistoryStretch,
  type HomeMeasure,
  type HomeReadingKind,
} from "@tavi/contracts";

/**
 * What was remembered of a reading, as a screen draws it (`HomeChart`). Its days are those of the home, by the clock on the
 * wall: also the one of 23 hours, where nothing is in the hour that was left out, and the one of 25, where the hour that came
 * twice is one. An hour or a day in which nobody heard the sensor is `null`, and no number is made up for it.
 */

const STEP_MS = HOME_HISTORY_STEP_S * 1_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A usual week is of so many of them: each day of it as often as the others. */
const WEEKS = 4;

interface Heard {
  low: number;
  high: number;
  sum: number;
  covered: number;
}

/** Stretches put together by where they are drawn: each counts for the time that it was known for. */
class Places {
  readonly #all: (Heard | undefined)[];
  constructor(count: number) {
    this.#all = Array.from<undefined>({ length: count });
  }
  put(place: number, { low, mean, high, covered }: HomeHistoryStretch): void {
    if (place < 0 || place >= this.#all.length) return;
    const there = this.#all[place];
    if (there === undefined) {
      this.#all[place] = { low, high, sum: mean * covered, covered };
      return;
    }
    there.low = Math.min(there.low, low);
    there.high = Math.max(there.high, high);
    there.sum += mean * covered;
    there.covered += covered;
  }
  /** Each as `draws` has it; undefined where there is none. */
  drawn<Drawn>(draws: (heard: Heard) => Drawn): (Drawn | null)[] | undefined {
    if (this.#all.every((heard) => heard === undefined)) return undefined;
    return this.#all.map((heard) => (heard === undefined ? null : draws(heard)));
  }
}

/** Which reading it is, and of a kind that Tavi has no word for how fine it is. */
interface HomeDrawn {
  readonly reading: HomeReadingKind;
  readonly measure?: HomeMeasure | undefined;
}
/** Kept in tenths, and drawn by so many digits as fit all of it. */
interface Drawing {
  readonly read: (tenths: number) => number;
  /** Said with the numbers of a kind that Tavi has no word for. */
  readonly by: { readonly digits?: number };
}
function drawingOf({ reading, measure }: HomeDrawn, stretches: readonly HomeHistoryStretch[]): Drawing {
  let low = 0;
  let high = 0;
  for (const stretch of stretches) {
    low = Math.min(low, stretch.low);
    high = Math.max(high, stretch.high);
  }
  const digits = digitsThatFit(reading, measure, low / 10, high / 10);
  return { read: (tenths) => inDigits(tenths / 10, digits), by: isOtherKind(reading) ? { digits } : {} };
}
const meanOf = ({ sum, covered }: Heard): number => sum / covered;

/** The beginning of each of the home's days from `first` days ago to tomorrow's. */
function midnights(now: number, zone: string, first: number): readonly number[] {
  const today = localDateTime(new Date(now), zone);
  return Array.from({ length: first + 2 }, (_, day) =>
    instantForLocalTime({ ...shiftLocalDate(today, day - first), hour: 0, minute: 0 }, zone).getTime(),
  );
}

/** From when on `homeChartOf` wants what is remembered. */
export const homeChartFrom = (now: number): number => now - (HOME_CHART_DAYS + 1) * DAY_MS;

/** The ten minutes that the last 24 hours begin with, those of now being their last. */
const firstOf = (now: number, count: number): number => (Math.floor(now / STEP_MS) + 1 - count) * STEP_MS;

export function homeChartOf(
  stretches: readonly HomeHistoryStretch[],
  { ago, now, zone, ...of }: HomeDrawn & { readonly ago: number; readonly now: number; readonly zone: string },
): HomeChart {
  const { read, by } = drawingOf(of, stretches);
  const begins = midnights(now, zone, HOME_CHART_DAYS - 1);
  const first = begins[0] ?? now;
  const day = new Places(HOME_CHART_STEPS);
  const past = new Places(HOME_CHART_DAYS);
  const hours = new Places(HOME_CHART_HOURS);
  const recent = firstOf(now, HOME_CHART_STEPS);
  const { weekday } = localDateTime(new Date(first), zone);

  let which = 0;
  for (const stretch of stretches) {
    const at = stretch.at * 1_000;
    if (at > now) break;
    if (ago === 0) day.put(Math.floor((at - recent) / STEP_MS), stretch);
    if (at < first) continue;
    while (at >= (begins[which + 1] ?? Infinity)) which += 1;
    const since = begins[which] ?? at;
    // Where the clock was changed on that day, it is read; on any other the time since midnight is what it shows.
    let onWall = at - since;
    if ((begins[which + 1] ?? 0) - since !== DAY_MS) {
      const { hour, minute } = localDateTime(new Date(at), zone);
      onWall = hour * HOUR_MS + minute * 60_000;
    }
    past.put(which, stretch);
    if (which >= HOME_CHART_DAYS - WEEKS * 7) hours.put(((weekday + 6 + which) % 7) * 24 + Math.floor(onWall / HOUR_MS), stretch);
    if (ago > 0 && which === HOME_CHART_DAYS - 1 - ago) day.put(Math.floor(onWall / STEP_MS), stretch);
  }
  const drawn = {
    day: day.drawn((heard) => read(meanOf(heard))),
    past: past.drawn((heard): [number, number, number] => [read(heard.low), read(heard.high), read(meanOf(heard))]),
    hours: hours.drawn((heard) => read(meanOf(heard))),
  };
  const known = Object.entries(drawn).filter(([, part]) => part !== undefined);
  return known.length === 0 ? {} : { ...by, ...(Object.fromEntries(known) as HomeChart) };
}

/** From when on `homeMonthsOf` wants the hours that are kept for a year. */
export const homeMonthsFrom = (now: number): number => now - HOME_HISTORY_YEAR_DAYS * DAY_MS;

/** A month of the home's in which its sensor was heard: what it was as a chart has it, and for how many seconds that was known. */
export interface HomeMonth {
  readonly year: number;
  readonly month: number;
  readonly low: number;
  readonly high: number;
  readonly mean: number;
  readonly covered: number;
}

/** A year by its months: those in which its sensor was heard, the oldest first, and how many there are with the others. */
export interface HomeYear {
  readonly months: readonly HomeMonth[];
  readonly outOf: number;
  /** As a chart says it. */
  readonly digits?: number;
}

/**
 * The last 365 days by the home's months, of which the first and the last are parts of one. An hour is of the month that it
 * begins in: where a zone is half an hour off, the one that crosses the end of a month is not split.
 */
export function homeMonthsOf(
  hours: readonly HomeHistoryStretch[],
  { now, zone, ...of }: HomeDrawn & { readonly now: number; readonly zone: string },
): HomeYear {
  const { read, by } = drawingOf(of, hours);
  const { year, month } = localDateTime(new Date(homeMonthsFrom(now)), zone);
  // The year begins within a month, so that there is a thirteenth.
  const all = Array.from({ length: 13 }, (_, i) => ({ year: year + Math.floor((month - 1 + i) / 12), month: ((month - 1 + i) % 12) + 1 }));
  const beginOf = (one: (typeof all)[number]): number => instantForLocalTime({ ...one, day: 1, hour: 0, minute: 0 }, zone).getTime();
  // At the end of a leap year the thirteenth is still to come.
  const months = all.filter((one) => beginOf(one) <= now);
  const begins = months.map(beginOf);
  const heard = new Places(months.length);
  let which = 0;
  for (const stretch of hours) {
    const at = stretch.at * 1_000;
    if (at > now) break;
    if (at < homeMonthsFrom(now)) continue;
    while (at >= (begins[which + 1] ?? Infinity)) which += 1;
    heard.put(which, stretch);
  }
  const drawn = heard.drawn((one) => ({ low: read(one.low), high: read(one.high), mean: read(meanOf(one)), covered: one.covered })) ?? [];
  const heardIn = months.flatMap((one, i) => {
    const there = drawn[i];
    return there === null || there === undefined ? [] : [{ ...one, ...there }];
  });
  return { months: heardIn, outOf: months.length, ...by };
}

/** A part of a day, such as a night: its lowest and its highest, each with the ten minutes it was in, and its average. */
export interface HomeSpan {
  readonly low: number;
  readonly lowAt: number;
  readonly high: number;
  readonly highAt: number;
  readonly mean: number;
  /** For how many seconds of it that was known. */
  readonly covered: number;
  /** As a chart says it. */
  readonly digits?: number;
}

/** What a reading was from `from` until `until`, both in milliseconds since 1970, of the ten minutes that are wholly between them; undefined where nobody heard it then. */
export function homeSpanOf(
  stretches: readonly HomeHistoryStretch[],
  { from, until, ...of }: HomeDrawn & { readonly from: number; readonly until: number },
): HomeSpan | undefined {
  const within = stretches.filter(({ at }) => at * 1_000 >= from && at * 1_000 + STEP_MS <= until);
  const [first] = within;
  if (first === undefined) return undefined;
  const { read, by } = drawingOf(of, within);
  const lowest = within.reduce((least, one) => (one.low < least.low ? one : least), first);
  const highest = within.reduce((most, one) => (one.high > most.high ? one : most), first);
  const heard = new Places(1);
  for (const stretch of within) heard.put(0, stretch);
  const [mean] = heard.drawn((one) => read(meanOf(one))) ?? [];
  return {
    low: read(lowest.low),
    lowAt: lowest.at * 1_000,
    high: read(highest.high),
    highAt: highest.at * 1_000,
    mean: mean ?? read(first.mean),
    covered: within.reduce((sum, one) => sum + one.covered, 0),
    ...by,
  };
}

/** From when on `homeDayOf` wants it. */
export const homeDayFrom = (now: number): number => firstOf(now, HOME_CHART_STEPS);

/** The last 24 hours in short (`HomeDay`). */
export function homeDayOf(stretches: readonly HomeHistoryStretch[], of: HomeDrawn, now: number): Pick<HomeDay, "day" | "digits"> {
  const { read, by } = drawingOf(of, stretches);
  const day = new Places(HOME_DAY_STEPS);
  for (const stretch of stretches)
    day.put(Math.floor((stretch.at * 1_000 - homeDayFrom(now)) / ((STEP_MS * HOME_CHART_STEPS) / HOME_DAY_STEPS)), stretch);
  return { day: day.drawn((heard) => read(meanOf(heard))) ?? Array.from({ length: HOME_DAY_STEPS }, () => null), ...by };
}

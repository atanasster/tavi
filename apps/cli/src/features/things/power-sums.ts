import {
  HOME_HISTORY_HOUR_S,
  HOME_HISTORY_STEP_S,
  instantForLocalTime,
  localDateTime,
  shiftLocalDate,
  usedIn,
  type HomeHistoryStep,
  type HomeHistoryStretch,
  type PowerSum,
} from "@tavi/contracts";
import { definedOnly, groupedBy } from "@tavi/contracts/util";

/** What was used day by day, worked out of what is remembered of a meter. */

/** So many days are looked back over for what is usual, and so many of them make one. */
const USUAL_DAYS = 28;
const USUAL_NEEDS = 7;
/** Those that are told one by one, with today. */
const TOLD_DAYS = 7;
const DAY_MS = 86_400_000;
/** So much of a day has to be known of a meter for the day to say what is usual. */
const KNOWN_SHARE = 0.9;
/** One that counts has said so by now, however little it goes on by: one that has not is told by its watts. */
const COUNTS_WITHIN_S = 2 * HOME_HISTORY_HOUR_S;

/** The days of a home's own clock up to now, each by its beginning, today the last. */
export interface PowerDays {
  readonly now: number;
  readonly starts: readonly number[];
  /** When it was on each of them as late as it is now, by the clock on the wall. */
  readonly byNow: readonly number[];
  readonly names: readonly string[];
}
export function powerDays(now: number, zone: string): PowerDays {
  const local = localDateTime(new Date(now), zone);
  const days = Array.from({ length: USUAL_DAYS + 1 }, (_, at) => shiftLocalDate(local, at - USUAL_DAYS));
  const two = (number: number): string => String(number).padStart(2, "0");
  return {
    now,
    starts: days.map((day) => instantForLocalTime({ ...day, hour: 0, minute: 0 }, zone).getTime()),
    byNow: days.map((day, at) =>
      at === USUAL_DAYS ? now : instantForLocalTime({ ...day, hour: local.hour, minute: local.minute }, zone).getTime(),
    ),
    names: days.map(({ year, month, day }) => `${String(year)}-${two(month)}-${two(day)}`),
  };
}

/** What a meter's two series say of the time from `from` on and before `until`, in stretches of one length. */
export interface MeterStretches {
  readonly from: number;
  readonly until: number;
  /** `until` is now: the last stretch is not over yet, and holds only what was used so far. */
  readonly isOpen?: true;
  readonly step: HomeHistoryStep;
  readonly drawn: readonly HomeHistoryStretch[];
  /** None where it does not count, and what it used is worked out from its watts. */
  readonly counted: readonly HomeHistoryStretch[] | undefined;
}
/** What was used from `at` on for `ms`, in milliwatt-hours, and for how long of it that is known. */
interface Used {
  readonly at: number;
  readonly ms: number;
  readonly used: number;
  readonly known: number;
}
/** By its counter, and for the time of a stretch that this has not come to yet, by the watts. */
function usedOf({ from, until, isOpen, step, drawn, counted }: MeterStretches): readonly Used[] {
  const byCounter = new Map((counted ?? []).map((one) => [one.at, one]));
  const byWatts = new Map(drawn.map((one) => [one.at, one]));
  const ats = [...new Set([...byCounter.keys(), ...byWatts.keys()])];
  // Where a day does not begin with a stretch, one is partly of the time before.
  return ats.flatMap((begins) => {
    const [count, watts] = [byCounter.get(begins), byWatts.get(begins)];
    const left = Math.max(0, (watts?.covered ?? 0) - (count?.covered ?? 0));
    const all = (count === undefined ? 0 : usedIn(count)) + usedIn({ mean: watts?.mean ?? 0, covered: left });
    const at = Math.max(from, begins * 1_000);
    const end = (begins + step) * 1_000;
    const ms = Math.min(until, end) - at;
    const whole = (isOpen === true ? Math.min(until, end) : end) - begins * 1_000;
    const covered = Math.min(whole, ((count?.covered ?? 0) + left) * 1_000);
    return ms <= 0 ? [] : [{ at, ms, used: (all * ms) / whole, known: (covered * ms) / whole }];
  });
}
const usedBetween = (all: readonly Used[], from: number, until: number): Pick<Used, "used" | "known"> =>
  all.reduce(
    (sum, { at, ms, used, known }) => {
      const share = Math.min(1, (Math.min(until, at + ms) - Math.max(from, at)) / ms);
      return share <= 0 ? sum : { used: sum.used + used * share, known: sum.known + known * share };
    },
    { used: 0, known: 0 },
  );

/** What one meter used, in milliwatt-hours, by the days of `PowerDays`: undefined of a day that nothing is known of. */
export interface MeterDays {
  readonly days: readonly (number | undefined)[];
  /** Of the same days, only up to the time of day that it is now, and only of those that nearly all is known of. */
  readonly byNow: readonly (number | undefined)[];
  /** Since when it is remembered, within those days. */
  readonly since: number | undefined;
  readonly isWorkedOut: boolean;
}
/** `parts`: of each that measures by itself, all that is known of it. */
export function meterDays({ now, starts, byNow: tills }: PowerDays, parts: readonly (readonly MeterStretches[])[]): MeterDays {
  // One of its parts that never said anything keeps nothing back of the others.
  const known = parts.map((its) => its.flatMap(usedOf)).filter(({ length }) => length > 0);
  const all = known.flat();
  const since = all.length === 0 ? undefined : Math.min(...all.map(({ at }) => at));
  const days = starts.map((start, at) => {
    const day = usedBetween(all, start, starts[at + 1] ?? now);
    return day.known === 0 ? undefined : day.used;
  });
  const byNow = starts.map((start, at) => {
    const till = tills[at] ?? now;
    const each = known.map((its) => usedBetween(its, start, till));
    return each.length === 0 || each.some((one) => one.known < KNOWN_SHARE * (till - start))
      ? undefined
      : each.reduce((sum, { used }) => sum + used, 0);
  });
  const isWorkedOut = parts.some((its) => {
    const drawn = its.flatMap((one) => one.drawn).reduce((sum, { covered }) => sum + covered, 0);
    const counts = its.every(({ counted }) => counted !== undefined);
    return drawn > (counts ? COUNTS_WITHIN_S : 0) && its.every(({ counted = [] }) => counted.length === 0);
  });
  return { days, byNow, since, isWorkedOut };
}

/**
 * What several meters drew together, in stretches of one length. When in it each drew most is not known: the most of all of them
 * is where one drew its most and the others as they did on average, and so is the least. A time that one was not heard for adds
 * nothing of it.
 */
export function stretchesTogether(meters: readonly (readonly HomeHistoryStretch[])[]): readonly HomeHistoryStretch[] {
  const [alone, another] = meters;
  if (alone !== undefined && another === undefined) return alone;
  return [...groupedBy(meters.flat(), ({ at }) => at)]
    .toSorted(([one], [other]) => one - other)
    .map(([at, its]) => {
      const covered = Math.max(...its.map((one) => one.covered));
      const share = (one: HomeHistoryStretch): number => (one.mean * one.covered) / covered;
      const mean = its.reduce((sum, one) => sum + share(one), 0);
      const withIts = (end: "low" | "high") => its.map((one) => mean - share(one) + one[end]);
      return { at, low: Math.min(mean, ...withIts("low")), high: Math.max(mean, ...withIts("high")), mean, covered };
    });
}

const middleOf = (values: readonly number[]): number => {
  const sorted = values.toSorted((one, other) => one - other);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[half] ?? 0) : ((sorted[half - 1] ?? 0) + (sorted[half] ?? 0)) / 2;
};
/** What each day has together; undefined where one of them does not know its own. */
const together = (of: readonly (readonly (number | undefined)[])[]): readonly (number | undefined)[] =>
  (of[0] ?? []).map((_, at) => {
    const known = of.map((days) => days[at]);
    return known.includes(undefined) ? undefined : known.reduce<number>((sum, one) => sum + (one ?? 0), 0);
  });
const kWh = (milliwattHours: number): number => Math.round(milliwattHours / 1_000) / 1_000;

/** One meter, or several together: `watts` of each that says it now, and what was used of each that is remembered. */
export interface Metered {
  readonly watts: number | undefined;
  readonly used: MeterDays | undefined;
  /** It answers now: one that is remembered and has said nothing yet will. */
  readonly isThere: boolean;
}
export function sumOf(period: PowerDays, meters: readonly Metered[]): PowerSum {
  const watts = meters.flatMap(({ watts: one }) => (one === undefined ? [] : [one]));
  const used = meters.flatMap(({ used: one }) => (one === undefined ? [] : [one]));
  const heard = used.filter(({ since }) => since !== undefined);
  const isLearning =
    heard.length === 0
      ? meters.some((one) => one.used !== undefined && one.isThere)
      : !heard.some(({ since = period.now }) => period.now - since >= DAY_MS);
  const unremembered = meters.length - used.length;
  // One that is new is no reason to say nothing of a day that the others know: it was not there, or nobody asked for it.
  const days = period.starts.map((_, at) => {
    const known = heard.flatMap(({ days: its }) => (its[at] === undefined ? [] : [its[at]]));
    return known.length === 0 ? undefined : known.reduce((sum, one) => sum + one, 0);
  });
  // But what is usual is of the very same ones that today is of.
  const before = together(heard.map(({ byNow }) => byNow))
    .slice(0, -1)
    .filter((one) => one !== undefined);
  const today = days.at(-1);
  return {
    ...definedOnly({
      watts: watts.length === 0 ? undefined : Math.round(watts.reduce((sum, one) => sum + one, 0) * 10) / 10,
      today: today === undefined ? undefined : kWh(today),
      usual: before.length < USUAL_NEEDS ? undefined : kWh(middleOf(before)),
      isLearning: isLearning ? (true as const) : undefined,
      isWorkedOut: heard.some(({ isWorkedOut }) => isWorkedOut) ? (true as const) : undefined,
      unremembered: unremembered === 0 ? undefined : unremembered,
    }),
    days:
      heard.length === 0
        ? []
        : period.names.slice(-TOLD_DAYS).map((day, at) => {
            const its = days.slice(-TOLD_DAYS)[at];
            return { day, kWh: its === undefined ? null : kWh(its) };
          }),
  };
}

/** The stretches that days before today are worked out of: the hours, where those are kept too. */
export const pastStepOf = (keep: "month" | "year"): HomeHistoryStep => (keep === "year" ? HOME_HISTORY_HOUR_S : HOME_HISTORY_STEP_S);

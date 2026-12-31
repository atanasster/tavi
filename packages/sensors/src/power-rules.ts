import {
  HOME_HISTORY_STEP_S,
  localDateTime,
  plainOf,
  usedIn,
  type HeartbeatSignal,
  type HomeHistoryStretch,
  type HomeThing,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * What is not as usual in what the home draws, by fixed rules and with no model: each thing against its own last four weeks, in
 * the stretches of ten minutes that are remembered of it. A rule says too little rather than a wrong word: what a thing did at
 * any time of those weeks is not strange when it does it now. Whoever words it is told ids, names and numbers.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const STEP_MS = HOME_HISTORY_STEP_S * 1_000;
const IN_AN_HOUR = HOUR_MS / STEP_MS;
const WEEK_HOURS = 168;

/** Rules of more or less need two weeks, and rules of never four: two weeks hold only two of each hour of the week. */
const MORE_NEEDS_DAYS = 14;
const NEVER_NEEDS_DAYS = 27;
/** So much of those days has to be known. */
const KNOWN_SHARE = 0.8;
/** The last that is known of it is no older: else it is gone, or nobody listened. */
const RECENT_MS = 3 * STEP_MS;
/** Off for no longer, as a thermostat has it, it is on still. */
const SAME_RUN_MS = HOUR_MS;
/** Not heard of for longer, it is put away: what the others used is held against what the same ones used before. */
const PUT_AWAY_MS = 2 * DAY_MS;

/** Of what is known of it, the least that is no rest of it, in milliwatts. */
const LEAST_ON = 500;
const FAR_MORE = 1.5;
/** What it draws at its most is never the same to the watt. */
const MORE_THAN_EVER = 1.2;
/** What was more is so still while it is no nearer than this to what is usual. */
const MORE_STILL = 1.2;
const MORE_BY = 50_000;
/** It draws as much still: less than that, and it is over. */
const SAME_LEVEL = 0.8;
const RUNS_NEEDED = 3;
const LEFT_LEAST_MS = 2 * HOUR_MS;
/** Two uses in a row are hardly longer than this. */
const LEFT_LONGER = 2;
/** Of the days before, on so few at an hour, it is not used at that hour as a rule. */
const LEFT_RARE_SHARE = 0.1;
const NEVER_LEAST_MS = HOUR_MS;
/** Something that is used now and then has no hours of its own. */
const NEVER_NEEDS_DAYS_ON = 14;
/** Before this hour nobody is up as a rule. */
const SMALL_HOURS_END = 5;
const DAY_KNOWN_SHARE = 0.9;
const DAY_MORE_BY = 1_000_000;
const DAYS_NEEDED = 21;
/** What a day used is told from this hour on. */
const MORNING = 6;
const NIGHT_ENDS = 6;
const NIGHT_NEEDS = 20;
const NIGHTS_RISEN = 7;
const NIGHTS_NEEDED = 14;
const FLOOR_RISES = 1.2;
const FLOOR_RISES_BY = 10_000;

export const POWER_RULES = ["more", "left", "stopped", "never", "day", "floor"] as const;
export type PowerRule = (typeof POWER_RULES)[number];

const TITLES = {
  more: "Something draws far more power than it usually does at this hour",
  left: "Something has been on for much longer than it ever is",
  stopped: "Something that must stay on has stopped drawing power",
  never: "Something is on at an hour at which it never was",
  day: "The home used far more electricity yesterday than on any day of the weeks before",
  dayOfThings: "The things whose power is remembered used far more electricity yesterday than on any day of the weeks before",
  floor: "The least that the home draws at night has been higher for a week",
  floorOfThings: "The least that the things whose power is remembered draw at night has been higher for a week",
} as const;

/** One thing whose draw is remembered. */
export interface WatchedMeter {
  readonly thing: Pick<HomeThing, "id" | "kind" | "room" | "holds" | "has" | "whole">;
  /** What the household calls it, and no other thing. */
  readonly name: string;
  readonly isThere: boolean;
  /** What it drew in each ten minutes of the last four weeks, the oldest first. */
  readonly drew: readonly HomeHistoryStretch[];
}
/** The days of the home's own clock up to now, each by its beginning and its date, today the last of 29. */
export interface PowerPeriod {
  readonly now: number;
  readonly starts: readonly number[];
  readonly names: readonly string[];
}
export interface PowerWatched {
  readonly period: PowerPeriod;
  readonly zone: string;
  readonly meters: readonly WatchedMeter[];
  /** Whether a sensor says that somebody is in; undefined where nobody could know. */
  readonly isSomebodyIn: boolean | undefined;
}

export type PowerSignal = Omit<HeartbeatSignal, "at" | "data" | "source"> & {
  readonly rule: PowerRule;
  readonly data: Readonly<Record<string, unknown>>;
};
export interface PowerNoticed {
  readonly signals: readonly PowerSignal[];
  /** How the keys begin of what could not be judged now: what was said of it stands. */
  readonly unjudged: readonly string[];
}

const watts = (milliwatts: number): number => Math.round(plainOf("power", milliwatts));
const kWh = (milliwattHours: number): number => Math.round(milliwattHours / 100_000) / 10;
const hours = (ms: number): number => Math.round((ms / HOUR_MS) * 2) / 2;
const endOf = ({ at }: HomeHistoryStretch): number => at * 1_000 + STEP_MS;
/** Whichever rule says it of a thing, it is one matter. */
const keyOfThing = (id: string): string => `thing:${id}`;

/** From how much on it is at work, and not only plugged in. One that never rests is at work until it draws half of its least. */
function onFrom(drew: readonly HomeHistoryStretch[]): number {
  const means = Float64Array.from(drew, ({ mean }) => mean).sort();
  const rest = means[Math.floor(means.length / 10)] ?? 0;
  const top = means.at(-1) ?? 0;
  return Math.max(LEAST_ON, top < 2 * rest ? rest / 2 : rest + (top - rest) / 10);
}

/** A time in which it was on, or off, all through. */
interface Spell {
  readonly isOn: boolean;
  readonly from: number;
  readonly until: number;
  /** It began, or ended, where nothing is known: it may have been longer. */
  readonly isCut: boolean;
}
/** Its spells, in their order. `rest`: how long it may be off in one in which it is on. */
function spellsOf(drew: readonly HomeHistoryStretch[], on: number, rest: number): readonly Spell[] {
  const spells: Spell[] = [];
  for (const one of drew) {
    const [from, until, isOn] = [one.at * 1_000, endOf(one), one.mean >= on];
    const last = spells.at(-1);
    const isNext = last !== undefined && from - last.until < STEP_MS;
    if (isNext && last.isOn === isOn) spells[spells.length - 1] = { ...last, until };
    else if (isNext && isOn && last.until - last.from <= rest && spells.at(-2)?.isOn === true && !last.isCut) {
      const before = spells.at(-2);
      spells.length -= 2;
      spells.push({ isOn, from: before?.from ?? from, until, isCut: before?.isCut ?? false });
    } else {
      if (last !== undefined && !isNext) spells[spells.length - 1] = { ...last, isCut: true };
      spells.push({ isOn, from, until, isCut: !isNext });
    }
  }
  return spells;
}
/** How long the last of `spells` is by now, and how long such ones were before, those that are known whole. */
function lastAndBefore(spells: readonly Spell[], isOn: boolean) {
  const last = spells.at(-1);
  if (last?.isOn !== isOn) return undefined;
  const before = spells.slice(0, -1).filter((one) => one.isOn === isOn);
  // One that began before anybody listened was so long at the least.
  return {
    from: last.from,
    ms: last.until - last.from,
    longest: Math.max(0, ...before.map(({ from, until }) => until - from)),
    ...{ count: before.length, isCut: last.isCut },
  };
}

const isKnownFor = (drew: readonly HomeHistoryStretch[], until: number, days: number): boolean => {
  const from = until - days * DAY_MS;
  // That it was known for part of the first of them is enough.
  if (drew[0] === undefined || drew[0].at * 1_000 >= from + DAY_MS) return false;
  const known = drew.reduce((sum, one) => (one.at * 1_000 >= from && endOf(one) <= until ? sum + one.covered : sum), 0);
  return known * 1_000 >= KNOWN_SHARE * days * DAY_MS;
};

/** What each whole hour of time had on average, by how many hours it began after 1970, where it is all known. */
function hoursOf(drew: readonly HomeHistoryStretch[]): ReadonlyMap<number, number> {
  const sums = new Map<number, { count: number; sum: number }>();
  for (const { at, mean } of drew) {
    const hour = Math.floor((at * 1_000) / HOUR_MS);
    const its = sums.get(hour) ?? { count: 0, sum: 0 };
    sums.set(hour, { count: its.count + 1, sum: its.sum + mean });
  }
  return new Map([...sums].flatMap(([hour, { count, sum }]) => (count < IN_AN_HOUR ? [] : [[hour, sum / count] as const])));
}

/** The most that it had on average for any hour, whenever that began. */
function mostForAnHour(drew: readonly HomeHistoryStretch[]): number {
  let [most, sum] = [0, 0];
  for (const [nth, one] of drew.entries()) {
    sum += one.mean - (drew[nth - IN_AN_HOUR]?.mean ?? 0);
    const first = drew[nth - IN_AN_HOUR + 1];
    if (first !== undefined && endOf(one) - first.at * 1_000 <= HOUR_MS) most = Math.max(most, sum / IN_AN_HOUR);
  }
  return most;
}

interface HomeDrew {
  readonly drew: readonly HomeHistoryStretch[];
  /** Whether that is all of it, or only of so many things. */
  readonly of: { readonly isWhole: true } | { readonly ofRememberedThings: number };
}
/**
 * What the home drew: of its own meter where it has one, else of all together that were there four weeks ago already and are still:
 * one more plug is no more electricity. A time that one of them is not known for is not known.
 */
function homeDrew({ meters, period: { now } }: PowerWatched): HomeDrew {
  const wasThere = ({ drew }: WatchedMeter): boolean => drew[0] !== undefined && drew[0].at * 1_000 < now - NEVER_NEEDS_DAYS * DAY_MS;
  const isThere = ({ drew }: WatchedMeter): boolean => now - (drew.at(-1)?.at ?? 0) * 1_000 < PUT_AWAY_MS;
  const whole = meters.find(({ thing }) => thing.whole === true);
  const those = (whole === undefined ? meters : [whole]).filter((one) => wasThere(one) && isThere(one));
  const of = whole === undefined ? { ofRememberedThings: those.length } : { isWhole: true as const };
  const [first, ...others] = those;
  if (first === undefined || others.length === 0) return { drew: first?.drew ?? [], of };
  const rest = others.map(({ drew }) => new Map(drew.map((one) => [one.at, one])));
  const drew = first.drew.flatMap((its) => {
    let [mean, covered] = [its.mean, its.covered];
    for (const other of rest) {
      const one = other.get(its.at);
      if (one === undefined) return [];
      mean += one.mean;
      covered = Math.min(covered, one.covered);
    }
    return [{ at: its.at, low: mean, mean, high: mean, covered }];
  });
  return { drew, of };
}

interface Judged {
  readonly meter: WatchedMeter;
  readonly on: number;
  readonly spells: readonly Spell[];
}
/** It may be so, but what is known does not say: what was said of it stands. */
const UNKNOWN = "unknown";
type Found = Readonly<Record<string, unknown>> | typeof UNKNOWN | undefined;

const isWithoutGap = (drew: readonly HomeHistoryStretch[]): boolean => {
  const [first, last] = [drew[0], drew.at(-1)];
  return first !== undefined && last !== undefined && endOf(last) - first.at * 1_000 <= drew.length * STEP_MS;
};

/** Whether what was said of it may be so still, where no rule finds it: nobody listened as it began, or it only rests for a moment. */
function mayBeStill({ meter: { thing, drew }, spells }: Judged): boolean {
  const last = spells.at(-1);
  if (last === undefined) return true;
  const isHeard = isWithoutGap(drew.slice(-IN_AN_HOUR));
  if (thing.holds === "alwaysOn") return last.isOn ? !isHeard : last.isCut;
  return last.isOn ? last.isCut || !isHeard : last.until - last.from <= SAME_RUN_MS;
}

/** More than it ever drew for an hour, and far more than at this hour of the week, for an hour and since. */
function drawsMore({ meter: { drew }, on }: Judged): Found {
  const lastHour = drew.slice(-IN_AN_HOUR);
  const [first, last] = [lastHour[0], lastHour.at(-1)];
  if (first === undefined || last === undefined || lastHour.length < IN_AN_HOUR || !isWithoutGap(lastHour)) return undefined;
  const meanOf = (some: typeof lastHour): number => some.reduce((sum, one) => sum + one.mean, 0) / some.length;
  const mean = meanOf(lastHour);
  if (mean < on) return undefined;
  // Half an hour of twice as much is no hour of it.
  if (meanOf(lastHour.slice(0, IN_AN_HOUR / 2)) < SAME_LEVEL * mean) return undefined;
  // Since when it draws so much: what is usual is from before that.
  let begins = drew.length - IN_AN_HOUR;
  while (begins > 0 && (drew[begins - 1]?.mean ?? 0) >= SAME_LEVEL * mean) begins -= 1;
  const since = (drew[begins]?.at ?? first.at) * 1_000;
  const before = drew.slice(0, begins);
  if (!isKnownFor(before, since, MORE_NEEDS_DAYS)) return UNKNOWN;
  const usual = hoursOf(before);
  const hour = Math.floor((last.at * 1_000) / HOUR_MS);
  const atThisHour = [...usual].filter(([one]) => [WEEK_HOURS - 1, 0, 1].includes((((hour - one) % WEEK_HOURS) + WEEK_HOURS) % WEEK_HOURS));
  const most = Math.max(0, ...atThisHour.map(([, one]) => one));
  // At an hour at which it is off as a rule, another rule says so.
  if (atThisHour.length < 2 || most < onFrom(before)) return undefined;
  if (mean < FAR_MORE * most || mean - most < MORE_BY || mean < MORE_THAN_EVER * mostForAnHour(before))
    return mean >= MORE_STILL * most && mean - most >= MORE_BY / 2 ? UNKNOWN : undefined;
  return { hours: hours(endOf(last) - since), drawsW: watts(mean), usuallyAtMostW: watts(most) };
}

/** What a person said must stay on draws nothing for much longer than it ever rests. */
function hasStopped({ meter, spells }: Judged): Found {
  if (meter.thing.holds !== "alwaysOn") return undefined;
  const pause = lastAndBefore(spells, false);
  if (pause === undefined) return undefined;
  if (!isKnownFor(meter.drew, pause.from, MORE_NEEDS_DAYS)) return UNKNOWN;
  if (pause.ms < Math.max(2 * pause.longest, pause.longest + HOUR_MS)) return undefined;
  return { nothingForHours: hours(pause.ms), longestRestBeforeHours: hours(pause.longest) };
}

/** The day and the hour of a time in `zone`. A clock is only set at a whole hour: each is worked out once, for all the meters. */
type LocalHour = (ms: number) => { readonly day: string; readonly hour: number };
function localHourOf(zone: string): LocalHour {
  const known = new Map<number, { readonly day: string; readonly hour: number; readonly minute: number }>();
  return (ms) => {
    const at = Math.floor(ms / HOUR_MS);
    let begins = known.get(at);
    if (begins === undefined) {
      const { month, day, hour, minute } = localDateTime(new Date(at * HOUR_MS), zone);
      begins = { day: `${String(month)}-${String(day)}`, hour, minute };
      known.set(at, begins);
    }
    const isNext = begins.minute * MINUTE_MS + (ms % HOUR_MS) >= HOUR_MS;
    return { day: begins.day, hour: (begins.hour + (isNext ? 1 : 0)) % 24 };
  };
}
/**
 * On at an hour of the day at which it was off on every day of four weeks, though it is on most days. By day a person may well
 * have it on for once: where nobody could know who is in, only what is on in the small hours is told.
 */
function isOnAtOddHours({ meter: { drew }, on, spells }: Judged, localOf: LocalHour, isSomebodyIn: boolean | undefined): Found {
  const run = lastAndBefore(spells, true);
  if (run === undefined || run.ms < NEVER_LEAST_MS) return undefined;
  // One that was on already as they began to listen may have been so at its usual hour.
  if (run.isCut || !isKnownFor(drew, run.from, NEVER_NEEDS_DAYS)) return UNKNOWN;
  const wasOn = drew.filter((one) => one.mean >= on && one.at * 1_000 < run.from).map((one) => localOf(one.at * 1_000));
  if (new Set(wasOn.map(({ day }) => day)).size < NEVER_NEEDS_DAYS_ON) return undefined;
  const onHours = new Set(wasOn.map(({ hour }) => hour));
  const begins = localOf(run.from).hour;
  if (isSomebodyIn === undefined && begins >= SMALL_HOURS_END) return undefined;
  // Two hours earlier than ever is only an early day, and within one of when it was last on, a late one.
  if ([23, 0, 1, 2].some((by) => onHours.has((begins + by) % 24))) return undefined;
  return { onForHours: hours(run.ms), sinceHour: begins, drawsW: watts(drew.at(-1)?.mean ?? 0) };
}

const LEFT_ON: ReadonlySet<HomeThing["holds"]> = new Set(["lamp", "screen", "heater"]);
/** On for much longer than ever before, and by now at an hour at which it is off as a rule: two uses in a row are no more than that. */
function isLeftOn({ meter, on, spells }: Judged, localOf: LocalHour): Found {
  if (!(meter.thing.kind === "light" || LEFT_ON.has(meter.thing.holds))) return undefined;
  const run = lastAndBefore(spells, true);
  if (run === undefined || run.count < RUNS_NEEDED) return undefined;
  if (!isKnownFor(meter.drew, run.from, MORE_NEEDS_DAYS)) return UNKNOWN;
  if (run.ms < Math.max(LEFT_LEAST_MS, LEFT_LONGER * run.longest, run.longest + HOUR_MS)) return undefined;
  const daysOn = new Map<number, Set<string>>();
  const days = new Set<string>();
  for (const one of meter.drew) {
    if (one.at * 1_000 >= run.from) break;
    const { day, hour } = localOf(one.at * 1_000);
    days.add(day);
    if (one.mean >= on) daysOn.set(hour, (daysOn.get(hour) ?? new Set()).add(day));
  }
  const isRare = ({ at }: HomeHistoryStretch): boolean =>
    at * 1_000 >= run.from && (daysOn.get(localOf(at * 1_000).hour)?.size ?? 0) <= LEFT_RARE_SHARE * days.size;
  if (meter.drew.filter(isRare).length < IN_AN_HOUR) return undefined;
  return { onForHours: hours(run.ms), longestBeforeHours: hours(run.longest), drawsW: watts(meter.drew.at(-1)?.mean ?? 0) };
}

/** What was used on each day of the period but the last, in milliwatt-hours, where nearly all of the day is known. */
function daysOf({ starts }: PowerPeriod, drew: readonly HomeHistoryStretch[]): readonly (number | undefined)[] {
  const days = starts.slice(0, -1).map(() => ({ used: 0, known: 0 }));
  let nth = 0;
  for (const one of drew) {
    while (one.at * 1_000 >= (starts[nth + 1] ?? Number.POSITIVE_INFINITY)) nth += 1;
    const day = days[nth];
    if (day === undefined) break;
    if (one.at * 1_000 < (starts[nth] ?? 0)) continue;
    day.used += usedIn(one);
    day.known += one.covered * 1_000;
  }
  return days.map(({ used, known }, at) => (known < DAY_KNOWN_SHARE * ((starts[at + 1] ?? 0) - (starts[at] ?? 0)) ? undefined : used));
}
/** What was used on the day `nth`, and at most on any day before it, where three weeks of those are known. */
function usedOn(days: readonly (number | undefined)[], nth: number) {
  const used = days[nth];
  const before = days.slice(0, nth).filter((one) => one !== undefined);
  return used === undefined || before.length < DAYS_NEEDED ? undefined : { used, most: Math.max(...before) };
}
const isFarMore = (its: ReturnType<typeof usedOn>): boolean =>
  its !== undefined && its.used >= FAR_MORE * its.most && its.used - its.most >= DAY_MORE_BY;
/** Yesterday, where far more was used than on any day before it, and the day before it was no such day. */
function dayOf(watched: PowerWatched, home: HomeDrew): PowerSignal | undefined {
  const { period, zone, meters } = watched;
  const yesterday = period.starts.length - 2;
  const day = period.names[yesterday];
  if (day === undefined || localDateTime(new Date(period.now), zone).hour < MORNING) return undefined;
  const days = daysOf(period, home.drew);
  const its = usedOn(days, yesterday);
  // Each day of a week in which something draws more is no word of its own.
  if (its === undefined || !isFarMore(its) || isFarMore(usedOn(days, yesterday - 1))) return undefined;
  const [by] = meters
    .flatMap(({ thing, name, drew }) => {
      const one = thing.whole === true ? undefined : usedOn(daysOf(period, drew), yesterday);
      return one === undefined || one.used - one.most < (its.used - its.most) / 2 ? [] : [{ name, ...one }];
    })
    .toSorted((one, other) => other.used - other.most - (one.used - one.most));
  const mostlyBy = by === undefined ? undefined : { thing: by.name, usedKWh: kWh(by.used), mostBeforeKWh: kWh(by.most) };
  const data = { day, ...home.of, usedKWh: kWh(its.used), mostBeforeKWh: kWh(its.most), ...definedOnly({ mostlyBy }) };
  return { rule: "day", key: `day:${day}`, hash: "more", title: "isWhole" in home.of ? TITLES.day : TITLES.dayOfThings, data };
}

/** The least of each of the last seven nights, where all are known, and what it was as a rule in the three weeks before. */
function nightsOf({ period, zone }: PowerWatched, drew: readonly HomeHistoryStretch[]) {
  const floors = period.starts.map((start) => {
    let [least, count] = [Number.POSITIVE_INFINITY, 0];
    for (const one of drew) {
      if (one.at * 1_000 < start) continue;
      if (one.at * 1_000 >= start + NIGHT_ENDS * HOUR_MS) break;
      least = Math.min(least, one.mean);
      count += 1;
    }
    return count < NIGHT_NEEDS ? undefined : least;
  });
  // A night that is not over may have its least still before it.
  const nights = localDateTime(new Date(period.now), zone).hour < NIGHT_ENDS ? floors.slice(0, -1) : floors;
  const risen = nights.slice(-NIGHTS_RISEN).filter((one) => one !== undefined);
  const before = nights
    .slice(0, -NIGHTS_RISEN)
    .filter((one) => one !== undefined)
    .toSorted((one, other) => one - other);
  const usual = before[Math.floor(before.length / 2)];
  return usual === undefined || before.length < NIGHTS_NEEDED || risen.length < NIGHTS_RISEN
    ? undefined
    : { least: Math.min(...risen), usual };
}
/** The home draws more on each of seven nights, without what is told of one thing: `told`, the ids of those of which that is now. */
function floorOf(watched: PowerWatched, home: HomeDrew, told: ReadonlySet<string>): PowerSignal | typeof UNKNOWN | undefined {
  const its = nightsOf(watched, home.drew);
  if (its === undefined) return UNKNOWN;
  const isRisen = (by: number, usual: number): boolean => by >= (FLOOR_RISES - 1) * usual && by >= FLOOR_RISES_BY;
  if (!isRisen(its.least - its.usual, its.usual)) return undefined;
  const risen = watched.meters.flatMap(({ thing, name, drew }) => {
    const one = thing.whole === true ? undefined : nightsOf(watched, drew);
    if (one === undefined) return [];
    // One that is at work at night too, and draws far more by now, was told of when it began.
    const wasTold = one.usual >= onFrom(drew) && one.least >= FAR_MORE * one.usual && one.least - one.usual >= MORE_BY;
    return [{ ...one, name, by: one.least - one.usual, isTold: wasTold || told.has(thing.id) }];
  });
  const by = its.least - its.usual - risen.reduce((sum, one) => (one.isTold ? sum + one.by : sum), 0);
  if (!isRisen(by, its.usual)) return undefined;
  const most = risen.find((one) => !one.isTold && one.by >= by / 2);
  const mostlyBy = most === undefined ? undefined : { thing: most.name, atLeastW: watts(most.least), usuallyW: watts(most.usual) };
  const data = { ...home.of, atLeastW: watts(its.least), usuallyW: watts(its.usual), ...definedOnly({ mostlyBy }) };
  return { rule: "floor", key: "floor:home", hash: "higher", title: "isWhole" in home.of ? TITLES.floor : TITLES.floorOfThings, data };
}

const isSwitched = ({ has }: WatchedMeter["thing"]): boolean => has.some(({ is }) => is === "onOff");
type Rule = "stopped" | "more" | "never" | "left";
/** What the first of the rules says that finds something in it, and whether any could not say. */
function judge(judged: Judged, localOf: LocalHour, isSomebodyIn: boolean | undefined) {
  const answers: readonly (readonly [Rule, Found])[] = [
    ["stopped", hasStopped(judged)],
    ["more", drawsMore(judged)],
    ["never", isOnAtOddHours(judged, localOf, isSomebodyIn)],
    ["left", isLeftOn(judged, localOf)],
  ];
  const [found] = answers.flatMap(([rule, its]) => (its === undefined || its === UNKNOWN ? [] : [{ rule, its }]));
  const unknown = answers.flatMap(([rule, its]) => (its === UNKNOWN ? [rule] : []));
  return { found, unknown };
}

/** What there is to say now. Each stays the same signal for as long as it lasts, however long that is, and whichever rule finds it. */
export function powerNoticed(watched: PowerWatched): PowerNoticed {
  const { now } = watched.period;
  const unjudged = ["day:"];
  const localOf = localHourOf(watched.zone);
  const told = new Set<string>();
  const ofThings = watched.meters.flatMap((meter): readonly PowerSignal[] => {
    const { id, room, holds } = meter.thing;
    const key = keyOfThing(id);
    const last = meter.drew.at(-1);
    if (!meter.isThere || last === undefined || now - endOf(last) > RECENT_MS) {
      unjudged.push(key);
      return [];
    }
    const on = onFrom(meter.drew);
    const judged: Judged = { meter, on, spells: spellsOf(meter.drew, on, holds === "alwaysOn" ? 0 : SAME_RUN_MS) };
    const { found, unknown } = judge(judged, localOf, watched.isSomebodyIn);
    // One that has been on for so long that nothing is known from before was told of as it began.
    if (found !== undefined || unknown.includes("left")) told.add(id);
    // With somebody at home it is theirs to have it on. What was said of it while nobody was stands: it is on still.
    const isTheirs = watched.isSomebodyIn === true && (found?.rule === "left" || found?.rule === "never");
    if (found === undefined || isTheirs) {
      if (isTheirs || unknown.length > 0 || mayBeStill(judged)) unjudged.push(key);
      return [];
    }
    const { rule, its } = found;
    const canGoOff = rule !== "stopped" && holds !== "alwaysOn" && isSwitched(meter.thing);
    const data = { thing: meter.name, ...definedOnly({ room }), ...its, ...(canGoOff ? { canBeTurnedOff: true } : {}) };
    return [{ rule, key, hash: rule === "stopped" ? "stopped" : "on", title: TITLES[rule], data }];
  });
  const home = homeDrew(watched);
  const floor = floorOf(watched, home, told);
  if (floor === UNKNOWN) unjudged.push("floor:");
  const ofHome = [dayOf(watched, home), floor === UNKNOWN ? undefined : floor].filter((one) => one !== undefined);
  return { signals: [...ofThings, ...ofHome], unjudged };
}

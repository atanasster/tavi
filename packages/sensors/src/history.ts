import {
  HOME_HISTORY_STEP_S,
  joinedStretch,
  type HomeHistoryBatch,
  type HomeHistoryKnown,
  type HomeHistoryKind,
  type HomeHistoryOf,
  type HomeHistoryStretch,
  isMeterTrait,
  isOtherKind,
  readingMax,
  type HomeSensorFact,
} from "@tavi/contracts";

import { isEarlier, SOURCE_DOWN_MS, type Moment } from "./home.js";
import type { QuietHabits } from "./quiet.js";

/**
 * The home's readings by the ten minutes, as they come in: the lowest, the average by the time each was so, and the highest.
 * A reading holds until its sensor says another, for many speak only then. Where the sensor was silent for longer than it is
 * used to, where its home system was away or where this computer slept, nobody knows what it was, and nothing is written.
 * A counter is another matter: what it went on by meanwhile was used, whoever heard of it, and is written over that time.
 * What is written waits here until the store takes it.
 */

const STEP_MS = HOME_HISTORY_STEP_S * 1_000;

/** A counter that goes back by no more, in milliwatt-hours, and by no more than a tenth, was only rounded. */
const COUNTER_ROUNDED = 100_000;
/** One that goes back to less than this share of what it was began again from nothing; to more, it is one that it had saved before. */
const COUNTER_NEW = 0.5;
/** No home draws more, in milliwatts: a counter that says so is another one now. One that goes on by whole kilowatt-hours is let do so. */
const DRAWN_MAX = 200_000_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
/** What is written covers a second or more, so what was used in less is not written over it. */
const COUNTED_MIN_MS = 1_000;

/** What a thing draws now, in milliwatts. */
export interface DrawnFact {
  readonly is: "power";
  readonly value: number;
}

export interface HomeRecorder {
  /** Only these are written from now on, each from where it was left. */
  follow(known: readonly HomeHistoryKnown[]): void;
  heard(sensor: string, fact: HomeSensorFact | DrawnFact | undefined, moment: Moment | undefined): void;
  /** Its counter said so many milliwatt-hours. */
  counted(sensor: string, counter: number, at: number): void;
  /** They cannot be heard from now on. */
  away(sensors: readonly string[], since: Moment): void;
  /** They can be heard again. */
  back(sensors: readonly string[]): void;
  /** To be told every so often, well within `SOURCE_DOWN_MS`: where it was not, this computer slept, and heard nothing. */
  tick(): void;
  /** What was written since the last time, for the store. `last`: also what holds now, as nothing comes after it. */
  take(last?: boolean): readonly HomeHistoryBatch[];
  /** What is written of one and was not taken yet, with what holds now, the oldest first. */
  open(of: HomeHistoryOf): readonly HomeHistoryStretch[];
}

interface Part {
  low: number;
  high: number;
  /** Its sum over the time it was known, and that time. */
  sum: number;
  ms: number;
}

interface Series {
  readonly sensor: string;
  readonly is: HomeHistoryKind;
  /** Until when it is written, on the wall clock. */
  until: number;
  /** What its sensor said last, in tenths, and when it was heard last. */
  value: number | undefined;
  last: Moment | undefined;
  /** What it had said as it was lost: so again only once its home system says it again. */
  before: number | undefined;
  away: Moment | undefined;
  parts: Map<number, Part>;
  /** What a counter said last, at `until`, and whether the store has that. */
  counter: number | undefined;
  isCounterNew: boolean;
}

const readingOf = (fact: HomeSensorFact | DrawnFact, is: HomeHistoryKind): number | undefined => {
  if (fact.is !== is || !("value" in fact)) return undefined;
  if (isMeterTrait(is)) return fact.value;
  const most = readingMax(is);
  const tenths = Math.min(most, Math.max(-most, fact.value)) * 10;
  // How fine a kind of a maker's own is, only its device knows.
  return isOtherKind(is) ? tenths : Math.round(tenths);
};

function write(parts: Map<number, Part>, value: number, from: number, until: number): void {
  for (let at = Math.floor(from / STEP_MS) * STEP_MS; at < until || at === from; at += STEP_MS) {
    const ms = Math.max(0, Math.min(until, at + STEP_MS) - Math.max(from, at));
    const part = parts.get(at);
    if (part === undefined) parts.set(at, { low: value, high: value, sum: value * ms, ms });
    else {
      part.low = Math.min(part.low, value);
      part.high = Math.max(part.high, value);
      part.sum += value * ms;
      part.ms += ms;
    }
  }
}

const stretchesOf = (parts: ReadonlyMap<number, Part>): readonly HomeHistoryStretch[] =>
  [...parts]
    .sort(([one], [other]) => one - other)
    .map(([at, { low, high, sum, ms }]) => ({
      at: at / 1_000,
      low,
      // Heard, and gone at once: it was as it said, for as long as it took.
      mean: ms === 0 ? (low + high) / 2 : sum / ms,
      high,
      covered: Math.min(HOME_HISTORY_STEP_S, Math.max(1, Math.round(ms / 1_000))),
    }));

/** `one` and `other` in one line, each of them by its beginning. */
export function joinedStretches(one: readonly HomeHistoryStretch[], other: readonly HomeHistoryStretch[]): readonly HomeHistoryStretch[] {
  const all = new Map(one.map((stretch) => [stretch.at, stretch]));
  for (const stretch of other) {
    const there = all.get(stretch.at);
    all.set(stretch.at, there === undefined ? stretch : joinedStretch(there, stretch, HOME_HISTORY_STEP_S));
  }
  return [...all.values()].sort((a, b) => a.at - b.at);
}

export function createHomeRecorder(options: {
  readonly monotonicMs: () => number;
  readonly wallMs?: () => number;
  readonly quiet: QuietHabits;
}): HomeRecorder {
  const { quiet } = options;
  const wallMs = options.wallMs ?? Date.now;
  let followed = new Map<string, Series>();
  const keyOf = ({ sensor, is }: HomeHistoryOf): string => `${sensor} ${is}`;

  /** Whether so much went by, on either clock, that something may have been missed. One of them may stop as this computer sleeps, or both go on. */
  const isLong = (since: Moment, moment: Moment): boolean => moment.ms - since.ms > SOURCE_DOWN_MS || moment.at - since.at > SOURCE_DOWN_MS;

  /** Until when, of the time up to `moment`, what the sensor said last is known to have held: undefined where it is not known of any. */
  const heldUntil = ({ sensor, value, last, away }: Series, moment: Moment): number | undefined => {
    if (value === undefined || last === undefined) return undefined;
    // One clock went on without the other: this computer slept, where its monotonic one stops then, or its clock was set.
    if (Math.abs(moment.at - last.at - (moment.ms - last.ms)) > SOURCE_DOWN_MS) return undefined;
    const end = away !== undefined && isLong(away, moment) ? away : moment;
    return end.ms - last.ms > quiet.silentAfterMs(sensor) ? undefined : end.at;
  };
  /** Writes what held until `moment`. */
  const hold = (series: Series, moment: Moment): void => {
    const until = heldUntil(series, moment);
    if (until === undefined || series.last === undefined || series.value === undefined) return;
    const from = Math.max(series.until, series.last.at);
    if (until <= from) return;
    write(series.parts, series.value, from, until);
    series.until = until;
  };
  const seriesOf = (sensor: string): readonly Series[] => [...followed.values()].filter((series) => series.sensor === sensor);
  const nowOf = (): Moment => ({ at: wallMs(), ms: options.monotonicMs() });
  /** It was away until `now`: after a while of that, nobody knows how it is until it is said again. */
  const isBack = (series: Series, now: Moment): void => {
    const { away } = series;
    series.away = undefined;
    // A counter goes on with nobody there to hear it: what it says next is of all the time since it was written.
    if (series.is === "energy" || away === undefined || !isLong(away, now)) return;
    hold(series, away);
    series.until = Math.max(series.until, now.at);
    series.before = series.value ?? series.before;
    series.value = undefined;
  };
  let awake: Moment | undefined;
  /** What this computer slept through is as if every home system had been away. */
  const wake = (): Moment => {
    const now = nowOf();
    if (awake === undefined) return now;
    if (isLong(awake, now))
      for (const series of followed.values()) {
        series.away ??= awake;
        isBack(series, now);
        quiet.broke(series.sensor);
      }
    awake = now;
    return now;
  };

  return {
    follow(known) {
      const now = wake().at;
      const next = new Map<string, Series>();
      for (const { sensor, is, until, habit, counter } of known) {
        const key = keyOf({ sensor, is });
        quiet.restore(sensor, habit);
        next.set(
          key,
          followed.get(key) ?? {
            sensor,
            is,
            // Of one that is new nothing is written from before it was asked for; and a clock that was ahead keeps nothing out now.
            until: until === 0 ? now : Math.min(now, until * 1_000),
            value: undefined,
            last: undefined,
            before: undefined,
            away: undefined,
            parts: new Map(),
            counter,
            isCounterNew: false,
          },
        );
      }
      followed = next;
    },
    heard(sensor, fact, moment) {
      wake();
      for (const series of seriesOf(sensor)) {
        if (series.is === "energy") continue;
        const value = fact === undefined ? undefined : readingOf(fact, series.is);
        const { last } = series;
        if (moment === undefined) {
          // Somebody holds it, and nobody says since when: the same goes on, and with another what was so is over.
          if (value === undefined) continue;
          if (series.value === undefined && series.before === value) series.value = value;
          else if (series.value !== value) series.value = series.before = undefined;
          continue;
        }
        if (last !== undefined && isEarlier(moment, last)) continue;
        // After a gap a sign of another kind of the same sensor's says nothing of this one.
        if (last !== undefined && heldUntil(series, moment) === undefined) series.value = undefined;
        else hold(series, moment);
        // The clock was set back: what comes now is written, over what was.
        if (last !== undefined && moment.at < last.at - SOURCE_DOWN_MS) series.until = Math.min(series.until, moment.at);
        series.last = moment;
        if (value === undefined) continue;
        series.value = value;
        if (moment.at >= series.until) write(series.parts, value, moment.at, moment.at);
      }
    },
    counted(sensor, counter, at) {
      for (const series of seriesOf(sensor)) {
        if (series.is !== "energy") continue;
        const { counter: before = counter, until } = series;
        const ms = at - until;
        // It may go on only once in an hour, by all that was used in it: before that, one that stands still says nothing.
        if (series.counter !== undefined && counter === before && ms < HOUR_MS) continue;
        if (series.counter !== undefined && ms >= 0 && ms < COUNTED_MIN_MS) continue;
        const back = before - counter;
        const isRounded = back > 0 && back <= Math.min(COUNTER_ROUNDED, before / 10);
        // Undefined where nobody knows what was used since: then the watts tell it, where it says those.
        const used = back <= 0 ? counter - before : isRounded ? 0 : counter < before * COUNTER_NEW ? counter : undefined;
        if (series.counter !== undefined && ms > 0 && used !== undefined && used * HOUR_MS <= DRAWN_MAX * Math.max(ms, MINUTE_MS))
          write(series.parts, (used * HOUR_MS) / ms, until, at);
        series.until = at;
        series.counter = isRounded ? before : counter;
        series.isCounterNew = true;
      }
    },
    away(sensors, since) {
      wake();
      for (const sensor of sensors) for (const series of seriesOf(sensor)) series.away ??= since;
    },
    back(sensors) {
      const now = wake();
      for (const sensor of sensors) for (const series of seriesOf(sensor)) isBack(series, now);
    },
    tick() {
      awake ??= nowOf();
      wake();
    },
    take(last = false) {
      const now = wake();
      return [...followed.values()].flatMap((series) => {
        if (last) hold(series, now);
        const { sensor, is, parts, counter } = series;
        if (parts.size === 0 && !series.isCounterNew) return [];
        series.parts = new Map();
        series.isCounterNew = false;
        return [
          {
            ...{ sensor, is, until: Math.floor(series.until / 1_000), habit: quiet.of(sensor), stretches: stretchesOf(parts) },
            ...(counter === undefined ? {} : { counter }),
          },
        ];
      });
    },
    open(of) {
      const now = wake();
      const series = followed.get(keyOf(of));
      if (series === undefined) return [];
      const seen: Series = { ...series, parts: new Map([...series.parts].map(([at, part]) => [at, { ...part }])) };
      hold(seen, now);
      return stretchesOf(seen.parts);
    },
  };
}

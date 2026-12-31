import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type * as Contracts from "../../packages/contracts/src/index.js";
import type { HomeHistoryStretch, HomeThing } from "../../packages/contracts/src/index.js";
import type * as Sensors from "../../packages/sensors/src/index.js";
import type { PowerRule } from "../../packages/sensors/src/index.js";

/**
 * Homes whose things draw power as a file says, played on a stepped clock through the heartbeat's rules (`powerNoticed`): what
 * was to be found, how long after it began, and how often a word was said that nobody needed. See README.md.
 */

const STEP_S = 600;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const LOOKED_BACK_DAYS = 28;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
type Weekday = (typeof WEEKDAYS)[number];

/** How something draws. Of several at one time it is their sum. */
export type Draws =
  | { readonly is: "always"; readonly watts: number }
  /** A thermostat's: on and off, day and night. */
  | { readonly is: "cycle"; readonly watts: number; readonly onMin: number; readonly offMin: number }
  /** By a person, from about a time on for about so many hours, on some weekdays or by chance. */
  | {
      readonly is: "used";
      readonly watts: number;
      readonly from: string;
      readonly hours: number;
      /** So many minutes earlier or later, and shorter or longer. */
      readonly varyMin?: number;
      readonly on?: readonly Weekday[];
      readonly chance?: number;
    };
export interface PlayedThing {
  readonly id: string;
  readonly kind: HomeThing["kind"];
  readonly holds?: HomeThing["holds"];
  readonly whole?: true;
  readonly draws: readonly Draws[];
}
/** Something goes wrong, or is only another day. Times are `<day> <HH:MM>` by the home's own clock, its first day being 0. */
export interface Happens {
  readonly thing: string;
  readonly from: string;
  readonly to?: string;
  /** It draws this in place of what it does otherwise. */
  readonly watts?: number;
  /** It draws so much more. */
  readonly add?: number;
  /** Nothing is known of it: it was away. */
  readonly away?: true;
}
export interface Expected {
  readonly rule: PowerRule;
  /** Absent of what is of the whole home. */
  readonly thing?: string;
  /** Found from then on, and no later than that. */
  readonly from: string;
  readonly by: string;
}
export interface PlayedHome {
  readonly id: string;
  readonly note: string;
  readonly start: string;
  readonly days: number;
  readonly things: readonly PlayedThing[];
  /** When a sensor says that somebody is in, by day of the week; absent where none does. */
  readonly somebody?: Readonly<Partial<Record<Weekday, readonly (readonly [from: string, to: string])[]>>>;
  readonly happens?: readonly Happens[];
  readonly expect: readonly Expected[];
}
export interface HomesFile {
  readonly version: 1;
  readonly zone: string;
  readonly homes: readonly PlayedHome[];
}

/** What is judged, built or as source, and the calendar that it goes by. */
export type RulesUnderTest = Pick<typeof Sensors, "powerNoticed"> &
  Pick<typeof Contracts, "instantForLocalTime" | "localDateTime" | "shiftLocalDate">;

export function parseHomesFile(value: unknown): HomesFile {
  const file = value as Partial<HomesFile>;
  if (file.version !== 1 || typeof file.zone !== "string" || !Array.isArray(file.homes))
    throw new Error("a file of homes is { version: 1, zone, homes: [...] }");
  for (const { id, things, happens = [], expect } of file.homes as readonly PlayedHome[]) {
    const ids = new Set(things.map((one) => one.id));
    for (const thing of [...happens.map((one) => one.thing), ...expect.map((one) => one.thing)])
      if (thing !== undefined && !ids.has(thing)) throw new Error(`${id} has no ${thing}`);
  }
  return file as HomesFile;
}

/** A number from 0 to 1 that is the same for the same words, each time. */
function chanceOf(...words: readonly (number | string)[]): number {
  let state = 2_166_136_261;
  for (const char of words.join("/")) state = Math.imul(state ^ (char.codePointAt(0) ?? 0), 16_777_619);
  state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d);
  state = Math.imul(state ^ (state >>> 12), 0x297a2d39);
  return ((state ^ (state >>> 15)) >>> 0) / 4_294_967_296;
}
const minutesOf = (time: string): number => {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

/** The home's own calendar: a day by its number, with when it began. */
function calendarOf(rules: RulesUnderTest, zone: string, { start, days }: PlayedHome) {
  const first = rules.localDateTime(new Date(`${start}T12:00:00.000Z`), "UTC");
  const two = (number: number): string => String(number).padStart(2, "0");
  const all = Array.from({ length: days + 1 }, (_, at) => {
    const date = rules.shiftLocalDate(first, at);
    return {
      name: `${String(date.year)}-${two(date.month)}-${two(date.day)}`,
      weekday: WEEKDAYS[date.weekday] ?? "sun",
      start: rules.instantForLocalTime({ ...date, hour: 0, minute: 0 }, zone).getTime(),
      date,
    };
  });
  const at = (said: string): number => {
    const [nth = "", time = "00:00"] = said.split(" ");
    const its = all[Number(nth)];
    if (its === undefined) throw new Error(`there is no day ${nth}`);
    const minutes = minutesOf(time);
    return rules.instantForLocalTime({ ...its.date, hour: Math.floor(minutes / 60), minute: minutes % 60 }, zone).getTime();
  };
  return { all, at };
}

/** When a person has it on, of the day `nth` and the one before, whose evening may last past midnight. */
function usesOf(draws: Extract<Draws, { is: "used" }>, words: readonly string[], nth: number, weekday: Weekday) {
  if (draws.on !== undefined && !draws.on.includes(weekday)) return undefined;
  if (chanceOf(...words, nth, "at all") >= (draws.chance ?? 1)) return undefined;
  const vary = (what: string): number => (2 * chanceOf(...words, nth, what) - 1) * (draws.varyMin ?? 0);
  const from = minutesOf(draws.from) + vary("from");
  return { from, until: from + draws.hours * 60 + vary("until") };
}

/** All that each thing drew, in the stretches that a home's history has, by their beginning. */
function drawnOf(rules: RulesUnderTest, file: HomesFile, home: PlayedHome, seed: number) {
  const calendar = calendarOf(rules, file.zone, home);
  const happens = (home.happens ?? []).map((one) => ({
    ...one,
    since: calendar.at(one.from),
    until: one.to === undefined ? Number.POSITIVE_INFINITY : calendar.at(one.to),
  }));
  const wattsOf = (thing: PlayedThing, nth: number, ms: number): number | undefined => {
    const day = calendar.all[nth];
    if (day === undefined) return undefined;
    const minute = (ms - day.start) / 60_000;
    const words = [String(seed), home.id, thing.id];
    const usual = thing.draws.reduce((sum, one, index) => {
      const its = [...words, String(index)];
      // Nothing draws the same to the watt.
      const about = one.watts * (0.96 + 0.08 * chanceOf(...its, ms));
      if (one.is === "always") return sum + about;
      if (one.is === "cycle") {
        const long = one.onMin + one.offMin;
        const share = Math.max(0, Math.min(1, (one.onMin - ((ms / 60_000 + 7 * chanceOf(...its) * long) % long)) / 10));
        return sum + about * share;
      }
      const isOn = [nth, nth - 1].some((of) => {
        const uses = usesOf(one, its, of, calendar.all[of]?.weekday ?? "sun");
        const now = minute + (nth - of) * 1_440;
        return uses !== undefined && now >= uses.from && now < uses.until;
      });
      return isOn ? sum + about : sum;
    }, 0);
    const now = happens.filter((one) => one.thing === thing.id && ms >= one.since && ms < one.until);
    if (now.some(({ away }) => away === true)) return undefined;
    return now.reduce((sum, { watts, add = 0 }) => (watts ?? sum) + add, usual);
  };
  const [first, last] = [calendar.all[0]?.start ?? 0, calendar.all.at(-1)?.start ?? 0];
  let nth = 0;
  const ats = Array.from({ length: Math.floor((last - first) / (STEP_S * 1_000)) }, (_, step) => {
    const ms = first + step * STEP_S * 1_000;
    while ((calendar.all[nth + 1]?.start ?? Number.POSITIVE_INFINITY) <= ms) nth += 1;
    return { ms, nth };
  });
  const drew = new Map(
    home.things.map((thing) => [
      thing.id,
      ats.flatMap(({ ms, nth: day }): readonly HomeHistoryStretch[] => {
        const watts = wattsOf(thing, day, ms);
        if (watts === undefined) return [];
        const mean = Math.round(watts * 1_000);
        return [{ at: ms / 1_000, low: mean, mean, high: mean, covered: STEP_S }];
      }),
    ]),
  );
  return { calendar, drew };
}

export interface Found {
  readonly rule: PowerRule;
  readonly thing?: string;
  readonly afterHours: number;
}
export interface HomeScore {
  readonly id: string;
  readonly checks: number;
  readonly found: readonly Found[];
  readonly missed: readonly { readonly rule: PowerRule; readonly thing?: string }[];
  /** What was said that nobody was to be told, or was told already: the rule, the thing and the day of it. */
  readonly falseWords: readonly { readonly rule: string; readonly thing?: string; readonly day: number }[];
}

/** A check every `everyMin` minutes from the first day on, each word counted as the heartbeat has it: once until it is over. */
export function playHome(rules: RulesUnderTest, file: HomesFile, home: PlayedHome, { seed = 1, everyMin = 60 } = {}): HomeScore {
  const { calendar, drew } = drawnOf(rules, file, home, seed);
  const wanted = home.expect.map((one) => ({ ...one, since: calendar.at(one.from), until: calendar.at(one.by) }));
  const found = new Map<(typeof wanted)[number], Found>();
  const falseWords: { rule: string; thing?: string; day: number }[] = [];
  let told = new Map<string, string>();
  let checks = 0;
  const ends = calendar.all.at(-1)?.start ?? 0;
  const starts = new Map(home.things.map(({ id }) => [id, { from: 0, until: 0 }]));
  for (let nth = 1; nth < home.days; nth += 1) {
    const day = calendar.all[nth];
    const next = calendar.all[nth + 1];
    if (day === undefined || next === undefined) break;
    for (let now = day.start + 5 * 60_000; now < Math.min(next.start, ends); now += everyMin * 60_000) {
      checks += 1;
      const back = calendar.all.slice(Math.max(0, nth - LOOKED_BACK_DAYS), nth + 1);
      const from = back[0]?.start ?? 0;
      // The dates before the home was, so that today is always the last of as many.
      const missing = LOOKED_BACK_DAYS + 1 - back.length;
      const period = {
        now,
        starts: [...Array.from({ length: missing }, (_, at) => from - (missing - at) * DAY_MS), ...back.map(({ start }) => start)],
        names: [...Array.from({ length: missing }, (_, at) => `before-${String(missing - at)}`), ...back.map(({ name }) => name)],
      };
      const meters = home.things.map((thing) => {
        const all = drew.get(thing.id) ?? [];
        const at = starts.get(thing.id) ?? { from: 0, until: 0 };
        while ((all[at.from]?.at ?? Number.POSITIVE_INFINITY) * 1_000 < from) at.from += 1;
        while ((all[at.until]?.at ?? Number.POSITIVE_INFINITY) * 1_000 + STEP_S * 1_000 <= now) at.until += 1;
        const its = all.slice(at.from, at.until);
        const last = its.at(-1);
        const { id, kind, holds, whole } = thing;
        return {
          thing: {
            id,
            kind,
            ...(holds === undefined ? {} : { holds }),
            ...(whole === undefined ? {} : { whole }),
            has: [{ is: "power" as const }],
          },
          ...{ name: id, drew: its, isThere: last !== undefined && now - last.at * 1_000 < HOUR_MS / 2 },
        };
      });
      const minute = (now - day.start) / 60_000;
      const isSomebodyIn =
        home.somebody === undefined
          ? undefined
          : (home.somebody[day.weekday] ?? []).some(([since, until]) => minute >= minutesOf(since) && minute < minutesOf(until));
      const { signals, unjudged } = rules.powerNoticed({ period, zone: file.zone, meters, isSomebodyIn });
      for (const { rule, key, hash } of signals) {
        if (told.get(key) === hash) continue;
        const thing = key.startsWith("thing:") ? key.slice("thing:".length) : undefined;
        const its = wanted.find(
          (one) => one.rule === rule && one.thing === thing && now >= one.since && now <= one.until && !found.has(one),
        );
        const said = thing === undefined ? {} : { thing };
        if (its === undefined) falseWords.push({ rule, ...said, day: nth });
        else found.set(its, { rule: its.rule, ...said, afterHours: Math.round(((now - its.since) / HOUR_MS) * 10) / 10 });
      }
      const stands = [...told].filter(([key]) => unjudged.some((begins) => key.startsWith(begins)));
      told = new Map([...stands, ...signals.map(({ key, hash }) => [key, hash] as const)]);
    }
  }
  return {
    ...{ id: home.id, checks, found: [...found.values()], falseWords },
    missed: wanted.filter((one) => !found.has(one)).map(({ rule, thing }) => ({ rule, ...(thing === undefined ? {} : { thing }) })),
  };
}

export interface Summary {
  readonly homes: number;
  readonly days: number;
  readonly wanted: number;
  readonly found: number;
  readonly falseWords: number;
}
export function summarize(file: HomesFile, scores: readonly HomeScore[]): Summary {
  const sum = (of: (score: HomeScore) => number): number => scores.reduce((all, score) => all + of(score), 0);
  const daysOf = new Map(file.homes.map(({ id, days }) => [id, days]));
  const found = sum((score) => score.found.length);
  return {
    ...{ homes: scores.length, days: sum(({ id }) => daysOf.get(id) ?? 0), found },
    ...{ wanted: found + sum((score) => score.missed.length), falseWords: sum((score) => score.falseWords.length) },
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const [path = join(import.meta.dirname, "homes.json"), seeds = "3", ...only] = argv;
  const load = async (name: string): Promise<unknown> =>
    await import(new URL(`../../packages/${name}/dist/index.mjs`, import.meta.url).href);
  const rules = { ...((await load("contracts")) as object), ...((await load("sensors")) as object) } as RulesUnderTest;
  const all = parseHomesFile(JSON.parse(readFileSync(path, "utf8")));
  const file = only.length === 0 ? all : { ...all, homes: all.homes.filter(({ id }) => only.includes(id)) };
  if (only.length > file.homes.length) throw new Error(`not every one of ${only.join(", ")} is in ${path}`);
  const scores = Array.from({ length: Number(seeds) }, (_, at) => at + 1).flatMap((seed) =>
    file.homes.map((home) => ({ seed, ...playHome(rules, file, home, { seed }) })),
  );
  const summary = summarize(file, scores);
  process.stdout.write(`${JSON.stringify({ summary, scores }, null, 2)}\n`);
  return summary.found === summary.wanted && summary.falseWords === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(2);
    },
  );
}

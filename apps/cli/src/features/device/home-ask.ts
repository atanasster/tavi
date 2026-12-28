import {
  HOME_COMFORT_KINDS,
  HOME_READING_KINDS,
  HOME_SHOWS,
  localDateTime,
  shiftLocalDate,
  TaviError,
  type DeviceHome,
  type HomeChart,
  type HomePage,
  type HomePicture,
  type HomeReadingKind,
  type HomeRoom,
  type HomeShow,
} from "@tavi/contracts";
import type { HomeMonth, HomeSpan, HomeYear } from "@tavi/sensors";

/**
 * A question about the home's sensors ("how is the bedroom?", "show the air today", "and the kitchen?"): what it is about,
 * the page of a screen that answers it, and the answer itself in plain numbers. No clock, no sensor and no screen in it:
 * those are `home-screens.ts`, and nothing here is logged.
 */

export const HOME_ASKED = [...HOME_READING_KINDS, "doors", "alarms", "presence"] as const;
type Asked = (typeof HOME_ASKED)[number];
export const HOME_WHENS = ["now", "today", "night", "yesterday", "week", "month", "year", "usual"] as const;
export type HomeWhen = (typeof HOME_WHENS)[number];
/** In place of a room: the whole home, whatever a screen shows. */
export const EVERY_ROOM = "all";

export interface HomeQuestion {
  readonly room?: string | undefined;
  readonly what?: Asked | undefined;
  readonly when?: HomeWhen | undefined;
}

/** What a device's screen shows now of a room, for a question that leaves it out. */
export interface HomeSubject {
  readonly room: string;
  readonly reading?: HomeReadingKind;
  readonly when: HomeWhen;
}

/** What may be told of the home to whoever asks: as it is now, and of which readings there is more than that. */
export interface HomeView {
  readonly home: DeviceHome;
  /** What this asker may be told of it. */
  readonly may: readonly HomeShow[];
  readonly remembered: readonly { readonly room: string; readonly reading: HomeReadingKind }[];
}

/** What a question is about, once the words it left out are filled in. */
export interface HomeMeant {
  readonly room?: HomeRoom;
  readonly what?: Asked;
  readonly when: HomeWhen;
  /** Its reading is remembered, so there is a chart of it. */
  readonly charted: boolean;
  /** The page that answers it, and the kinds that are on it. */
  readonly page: HomePage;
  readonly kinds: readonly HomeShow[];
}

const isReading = (what: Asked | undefined): what is HomeReadingKind => (HOME_READING_KINDS as readonly unknown[]).includes(what);

/** What a room is called in the two languages, by its picture: a model says "bedroom" of the room that a person named "Спалня". */
const CALLED: Readonly<Record<Exclude<HomePicture, "room">, RegExp>> = {
  sofa: /living|lounge|sitting|хол|дневна|всекидневна/iu,
  bed: /bed|sleep|спалн/iu,
  pot: /kitchen|кухн/iu,
  tub: /bath|shower|toilet|баня|банят|тоалетн/iu,
  desk: /office|study|desk|кабинет|офис/iu,
};
const plain = (name: string): string =>
  name
    .toLocaleLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** Whether two words are one with another ending: "кухнята" is "кухня". */
const alike = (left: string, right: string): boolean => {
  let shared = 0;
  while (shared < left.length && left[shared] === right[shared]) shared += 1;
  return left === right || shared >= Math.max(3, Math.ceil(Math.max(left.length, right.length) * 0.6));
};
/** The one of `rooms` that is meant by `said`, where it is one alone. */
export function roomSaid<Room extends Pick<HomeRoom, "name" | "picture">>(rooms: readonly Room[], said: string): Room | undefined {
  const asked = plain(said);
  if (asked === "") return undefined;
  const words = asked.split(" ");
  // One with no letter in its name is not said by any word.
  const has = (name: string, part: string): boolean => part !== "" && name.includes(part);
  const begins = (name: string): boolean => {
    const own = plain(name).split(" ");
    return words.length <= own.length && words.every((word, i) => alike(word, own[i] ?? ""));
  };
  const ways: readonly ((room: Room) => boolean)[] = [
    ({ name }) => plain(name) === asked,
    // Before a part of a name: "голямата спалня" is "Голяма спалня" also where there is a "Спалня".
    ({ name }) => plain(name).split(" ").length === words.length && begins(name),
    ({ name }) => has(plain(name), asked) || has(asked, plain(name)),
    ({ name }) => begins(name),
    ({ picture }) => picture !== "room" && CALLED[picture].test(asked),
  ];
  for (const way of ways) {
    const found = rooms.filter(way);
    if (found.length > 0) return found.length === 1 ? found[0] : undefined;
  }
  return undefined;
}

const measures = (room: HomeRoom, reading: HomeReadingKind): boolean => room[reading] !== undefined;
const named = (rooms: readonly HomeRoom[]): string => rooms.map(({ name }) => `"${name}"`).join(", ");

/** The room whose chart answers a question that names none: of the air the worst, and else the one there is. */
function onlyRoom(rooms: readonly HomeRoom[], reading: HomeReadingKind): HomeRoom | undefined {
  const able = rooms.filter((room) => measures(room, reading));
  if (reading !== "co2") return able.length === 1 ? able[0] : undefined;
  return able.toSorted((left, right) => (right.co2 ?? -Infinity) - (left.co2 ?? -Infinity))[0];
}

/** What `asked` is about. `up`: what the device's screen shows now, which a question that leaves something out goes on from. */
export function homeMeant({ home: { rooms }, may, remembered }: HomeView, asked: HomeQuestion, up: HomeSubject | undefined): HomeMeant {
  const kindOf = (what: Asked): readonly HomeShow[] =>
    HOME_SHOWS.filter((show) => show === what || (what === "presence" && show === "presence-day"));
  if (asked.what !== undefined && !kindOf(asked.what).some((kind) => may.includes(kind)))
    throw new TaviError(
      "NOT_AUTHORIZED",
      may.length === 0
        ? "nobody has let this device say anything of the home's sensors: a person turns that on with `tavi device shows`"
        : `this device may not say anything of ${asked.what}: a person turns that on with \`tavi device shows\`. It may say: ${may.join(", ")}`,
    );
  const everywhere = asked.room !== undefined && plain(asked.room) === EVERY_ROOM;
  let room: HomeRoom | undefined;
  if (asked.room !== undefined && !everywhere) {
    room = roomSaid(rooms, asked.room);
    if (room === undefined && (asked.what === undefined || isReading(asked.what) || asked.what === "presence"))
      throw new TaviError("NOT_FOUND", `no one room is called "${asked.room}"; there are: ${named(rooms) || "none"}`);
  }
  if (asked.what === "doors" || asked.what === "alarms" || (asked.what === "presence" && room === undefined)) {
    const page = asked.what === "presence" ? "who" : asked.what;
    return { what: asked.what, when: "now", charted: false, page: { page }, kinds: kindOf(asked.what) };
  }

  // It goes on from what is on the glass where it says a part of a question: "and the kitchen?", "last week", "and the humidity?".
  const goesOn = up !== undefined && !everywhere && Object.values(asked).some((part) => part !== undefined) ? up : undefined;
  room ??= goesOn === undefined ? undefined : rooms.find(({ name }) => name === goesOn.room);
  let reading = isReading(asked.what) ? asked.what : undefined;
  if (reading !== undefined && room !== undefined && !measures(room, reading)) {
    if (asked.room !== undefined) throw new TaviError("NOT_FOUND", `nothing measures ${reading} in "${room.name}"`);
    room = undefined;
  }
  if (asked.what === undefined && room !== undefined && goesOn?.reading !== undefined && measures(room, goesOn.reading))
    reading = goesOn.reading;
  const when = asked.when ?? (room === undefined ? "now" : (goesOn?.when ?? "now"));
  if (when !== "now" && asked.what !== "presence") {
    // Only a reading was something else at another time.
    if (reading === undefined && room !== undefined) reading = HOME_READING_KINDS.find((kind) => measures(room as HomeRoom, kind));
    if (reading !== undefined) room ??= onlyRoom(rooms, reading);
  }
  const is = { ...(room === undefined ? {} : { room }), when };
  if (asked.what === "presence")
    return { ...is, what: "presence", when: "now", charted: false, page: { page: "who" }, kinds: kindOf("presence") };
  if (room === undefined) {
    if (reading === undefined) return { ...is, charted: false, page: { page: "house" }, kinds: may };
    const page = reading === "temperature" ? "rank" : reading === "co2" ? "air" : "rooms";
    return { ...is, what: reading, charted: false, page: { page }, kinds: [reading] };
  }
  const { name } = room;
  const charted = reading !== undefined && remembered.some((one) => one.room === name && one.reading === reading);
  const inRoom = [...HOME_READING_KINDS, "presence" as const].filter((kind) => may.includes(kind));
  if (reading === undefined || !charted)
    return {
      ...is,
      ...(reading === undefined ? {} : { what: reading }),
      charted,
      page: { page: "room", room: name },
      kinds: reading === undefined ? inRoom : [reading],
    };
  const of = { room: name, reading };
  const pages: Readonly<Record<HomeWhen, HomePage>> = {
    now: { page: "line", ...of },
    today: { page: "line", ...of },
    // No page has a night: in the last 24 hours most of it is seen, or all.
    night: { page: "line", ...of },
    yesterday: { page: "line", ...of, ago: 1 },
    week: { page: "span", ...of, days: 7 },
    month: { page: "span", ...of, days: 30 },
    // The longest that a screen has.
    year: { page: "span", ...of, days: 30 },
    usual: { page: "week", ...of },
  };
  return { ...is, what: reading, charted, page: pages[when], kinds: [reading] };
}

/* ---------- the answer ---------- */

/** What a reading is called with its unit in an answer: as a source names the quantity. */
const FIELDS = { temperature: "temperatureC", humidity: "humidityPct", co2: "co2Ppm", noise: "noiseDb" } as const satisfies Record<
  HomeReadingKind,
  string
>;
/** As a page says it: a temperature to a tenth, and the others whole. */
const rounded = (reading: HomeReadingKind, value: number): number =>
  (reading === "temperature" ? Math.round(value * 10) / 10 : Math.round(value)) + 0;
/** Out of a chart, whose temperatures are in tenths. */
const drawn = (reading: HomeReadingKind, value: number): number => (reading === "temperature" ? value / 10 : value);
const minutesSince = (at: number, now: number): number | null => (at === 0 ? null : Math.max(0, Math.round((now / 1_000 - at) / 60)));

function roomNow(room: HomeRoom, kinds: readonly HomeShow[], now: number): Record<string, unknown> {
  const readings = HOME_READING_KINDS.filter((kind) => kinds.includes(kind) && measures(room, kind));
  const heard = readings.filter((kind) => room[kind] !== null && room.lost?.[kind] === undefined);
  const lost = readings.filter((kind) => !heard.includes(kind));
  return {
    room: room.name,
    ...Object.fromEntries(heard.map((kind) => [FIELDS[kind], rounded(kind, room[kind] ?? 0)])),
    ...(kinds.includes("presence") && room.who !== undefined ? { somebodyIsThere: room.who === "somebody" } : {}),
    ...(lost.length === 0
      ? {}
      : { notHeardNow: lost.map((what) => ({ what, lastHeardMinutesAgo: minutesSince(room.lost?.[what] ?? 0, now) })) }),
  };
}

/** How it is now, in what `meant` is about. */
export function homeNow({ home, may }: HomeView, { room, what, kinds }: HomeMeant, now: number): Record<string, unknown> {
  const shown = kinds.filter((kind) => may.includes(kind));
  const rooms = (room === undefined ? home.rooms : [room])
    .map((one) => roomNow(one, shown, now))
    .filter((one) => Object.keys(one).length > 1);
  const comfortable = Object.fromEntries(
    HOME_COMFORT_KINDS.flatMap((kind) => (home.comfortable?.[kind] && shown.includes(kind) ? [[kind, home.comfortable[kind]]] : [])),
  );
  return {
    ...(what === "doors" || what === "alarms" ? {} : { rooms }),
    ...(Object.keys(comfortable).length === 0 ? {} : { comfortable }),
    ...(shown.includes("doors")
      ? {
          doors: home.doors.map(({ name, window, open, since, lost }) => ({
            name,
            is: window === true ? "window" : "door",
            state: lost !== undefined ? "not heard" : open ? "open" : "closed",
            ...(lost === undefined ? {} : { lastHeardMinutesAgo: minutesSince(lost, now) }),
            ...(since === undefined ? {} : { openForMinutes: minutesSince(since, now) }),
          })),
        }
      : {}),
    ...(shown.includes("alarms")
      ? {
          alarms: home.alarms.map(({ name, is, state, heard, since, battery }) => ({
            name,
            is: is === "water" ? "leak sensor" : is === "smoke" ? "smoke alarm" : "carbon monoxide alarm",
            state: state === "lost" ? "not heard" : state === "alarm" ? "ALARM" : "no alarm",
            ...(state === "lost" ? { lastHeardMinutesAgo: minutesSince(heard, now) } : {}),
            ...(since === undefined ? {} : { soundsForMinutes: minutesSince(since, now) }),
            ...(battery === undefined ? {} : { batteryPct: battery }),
          })),
        }
      : {}),
  };
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const two = (number: number): string => String(number).padStart(2, "0");
const STEP_MINUTES = 10;
const PERIODS = {
  now: "the last 24 hours",
  today: "the last 24 hours",
  night: "last night",
  yesterday: "yesterday",
  week: "the last 7 days",
  month: "the last 30 days",
  year: "the last 365 days by calendar month, the first and the last of them parts of a month",
  usual: "a usual week",
} as const satisfies Record<HomeWhen, string>;

/** What a chart says of the time that was asked about: its highest and its lowest, each with when, and its average. */
export function homePast(
  chart: HomeChart,
  reading: HomeReadingKind,
  when: HomeWhen,
  now: number,
  zone: string,
): Record<string, unknown> | undefined {
  const local = localDateTime(new Date(now), zone);
  const dayOf = (ago: number): string => {
    const { year, month, day } = shiftLocalDate(local, -ago);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return `${WEEKDAYS[(weekday + 6) % 7] ?? ""} ${String(year)}-${two(month)}-${two(day)}`;
  };
  const clockOf = (at: number): string => {
    // Of the last 24 hours the step of now is the last; any other day begins at midnight.
    if (when === "yesterday") return `${two(Math.floor((at * STEP_MINUTES) / 60))}:${two((at * STEP_MINUTES) % 60)}`;
    const { hour, minute } = localDateTime(new Date(now - ((chart.day?.length ?? 0) - 1 - at) * STEP_MINUTES * 60_000), zone);
    return `${two(hour)}:${two(minute - (minute % STEP_MINUTES))}`;
  };
  const spans = when === "week" || when === "month";
  const days = (chart.past ?? []).slice(when === "week" ? -7 : 0);
  /** Each as its lowest, its highest and its average, and when it was. */
  const parts: readonly { readonly low: number; readonly high: number; readonly mean: number; readonly at: string }[] = spans
    ? days.flatMap((day, i) => (day === null ? [] : [{ low: day[0], high: day[1], mean: day[2], at: dayOf(days.length - 1 - i) }]))
    : when === "usual"
      ? (chart.hours ?? []).flatMap((read, i) =>
          read === null ? [] : [{ low: read, high: read, mean: read, at: `${WEEKDAYS[Math.floor(i / 24)] ?? ""} ${two(i % 24)}:00` }],
        )
      : (chart.day ?? []).flatMap((read, i) => (read === null ? [] : [{ low: read, high: read, mean: read, at: clockOf(i) }]));
  const [first] = parts;
  if (first === undefined) return undefined;
  const lowest = parts.reduce((least, one) => (one.low < least.low ? one : least), first);
  const highest = parts.reduce((most, one) => (one.high > most.high ? one : most), first);
  const say = (value: number): number => rounded(reading, drawn(reading, value));
  return {
    of: PERIODS[when],
    lowest: { [FIELDS[reading]]: say(lowest.low), at: lowest.at },
    highest: { [FIELDS[reading]]: say(highest.high), at: highest.at },
    average: { [FIELDS[reading]]: say(parts.reduce((sum, { mean }) => sum + mean, 0) / parts.length) },
    ...(when === "week"
      ? { days: parts.map(({ at, low, high, mean }) => ({ day: at, lowest: say(low), highest: say(high), average: say(mean) })) }
      : {}),
    ...(spans && parts.length < days.length ? { daysNotKnown: days.length - parts.length } : {}),
  };
}

/** Last night by the home's quiet hours: from when until when, whether it goes on, and what was read in it. */
export interface HomeNight {
  readonly from: number;
  readonly until: number;
  readonly goesOn: boolean;
  readonly was: HomeSpan | undefined;
}

/** Of a night, so many minutes in which nobody heard the sensor are said: fewer are the ten minutes that go on, or a restart. */
const MISSING_SAID = 20;

/** What last night was: undefined where nothing was read in it. */
export function homeNight(
  { from, until, goesOn, was }: HomeNight,
  reading: HomeReadingKind,
  zone: string,
): Record<string, unknown> | undefined {
  if (was === undefined) return undefined;
  const say = (value: number): number => rounded(reading, drawn(reading, value));
  const missing = Math.round((until - from) / 60_000 - was.covered / 60);
  const clockOf = (at: number): string => {
    const { hour, minute } = localDateTime(new Date(at), zone);
    return `${two(hour)}:${two(minute)}`;
  };
  return {
    of: PERIODS.night,
    from: clockOf(from),
    until: clockOf(until),
    ...(goesOn ? { goesOnStill: true } : {}),
    ...(missing >= MISSING_SAID ? { notKnownForMinutes: missing } : {}),
    lowest: { [FIELDS[reading]]: say(was.low), at: clockOf(was.lowAt) },
    highest: { [FIELDS[reading]]: say(was.high), at: clockOf(was.highAt) },
    average: { [FIELDS[reading]]: say(was.mean) },
  };
}

/** What the last year was, month by month: undefined where nothing was read in it. */
export function homeYear({ months, outOf }: HomeYear, reading: HomeReadingKind): Record<string, unknown> | undefined {
  const [first] = months;
  if (first === undefined) return undefined;
  const say = (value: number): number => rounded(reading, drawn(reading, value));
  const called = ({ year, month }: HomeMonth): string => `${String(year)}-${two(month)}`;
  const lowest = months.reduce((least, one) => (one.low < least.low ? one : least), first);
  const highest = months.reduce((most, one) => (one.high > most.high ? one : most), first);
  // A month that was read for a day counts for a day.
  const covered = months.reduce((sum, one) => sum + one.covered, 0);
  return {
    of: PERIODS.year,
    lowest: { [FIELDS[reading]]: say(lowest.low), in: called(lowest) },
    highest: { [FIELDS[reading]]: say(highest.high), in: called(highest) },
    average: { [FIELDS[reading]]: say(months.reduce((sum, one) => sum + one.mean * one.covered, 0) / covered) },
    ...(outOf > months.length ? { monthsNotKnown: outOf - months.length } : {}),
    // Of a few hours the figures are real, and "0 days" would say that they are not.
    months: months.map((one) => ({
      month: called(one),
      lowest: say(one.low),
      highest: say(one.high),
      average: say(one.mean),
      daysRead: Math.max(0.1, Math.round(one.covered / 8_640) / 10),
    })),
  };
}

/** What is on the glass, for the model to say so. */
export function pageSaid({ page: { page, room }, what, when }: HomeMeant): string {
  switch (page) {
    case "line":
    case "span":
    case "week":
      return `a chart of ${what ?? "what"} in ${room ?? "that room"}: ${PERIODS[when === "year" ? "month" : when === "night" ? "today" : when]}`;
    case "room":
      return `the page of ${room ?? "that room"}`;
    case "rank":
      return "the rooms side by side, the warmest first";
    case "air":
      return "the page of the home's air";
    case "house":
      return "the home at a glance";
    default:
      return `the page of ${page === "who" ? "who is in" : page}`;
  }
}

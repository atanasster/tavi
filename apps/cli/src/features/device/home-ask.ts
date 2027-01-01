import {
  HOME_COMFORT_KINDS,
  HOME_POWER,
  HOME_READING_KINDS,
  HOME_SHOWS,
  fromDigits,
  isOtherKind,
  isReadingKind,
  quantityOf,
  readingTitle,
  roomReading,
  localDateTime,
  shiftLocalDate,
  TaviError,
  type DeviceHome,
  type HomeAlarmKind,
  type HomeChart,
  type HomePage,
  type HomePicture,
  type HomeKnownReading,
  type HomeOtherKind,
  type HomeReadingKind,
  type HomeRoom,
  type HomeShow,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { HomeMonth, HomeSpan, HomeYear } from "@tavi/sensors";
import { z } from "zod";

import { ALARM_SENSORS } from "./reach.js";

/**
 * A question about the home's sensors ("how is the bedroom?", "show the air today", "and the kitchen?"): what it is about,
 * the page of a screen that answers it, and the answer itself in plain numbers. No clock, no sensor and no screen in it:
 * those are `home-screens.ts`, and nothing here is logged.
 */

/** What else people call a reading that is Tavi's own to name. */
const ALSO_CALLED: Readonly<Partial<Record<HomeOtherKind, readonly string[]>>> = {
  [HOME_POWER]: ["power", "electricity", "watts", "consumption", "ток", "електричество", "ватове", "консумация"],
};

const HOME_ASKED = [...HOME_READING_KINDS, "doors", "alarms", "presence"] as const;
/** What it is about: one of those, or what else a device of theirs measures. */
type Asked = (typeof HOME_ASKED)[number] | HomeOtherKind;
export const HOME_WHENS = ["now", "today", "night", "yesterday", "week", "month", "year", "usual"] as const;
export type HomeWhen = (typeof HOME_WHENS)[number];
/** In place of a room: the whole home, whatever a screen shows. */
export const EVERY_ROOM = "all";
/**
 * A room, a thing or what is measured, as a model names it. It may come empty: some models write "" for what they leave
 * out, and a call is held to its schema before anything of it is read, so the schema takes that, and `namesAsked` reads it
 * as left out.
 */
export const AskedNameSchema = z.string().trim().max(64).optional();
const ASKED_NAMES = ["room", "thing", "what"] as const;
/** `asked` without the names that came empty. */
export function namesAsked<Asked extends { readonly [Name in (typeof ASKED_NAMES)[number]]?: string | undefined }>(asked: Asked): Asked {
  const empty = ASKED_NAMES.filter((name) => asked[name] === "");
  return empty.length === 0 ? asked : { ...asked, ...Object.fromEntries(empty.map((name) => [name, undefined])) };
}

export interface HomeQuestion {
  readonly room?: string | undefined;
  /** One of `HOME_ASKED`, or what else is measured there, by its name. */
  readonly what?: string | undefined;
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
  /** What the devices are called that measure something of that, each with the room it is in. */
  readonly devices?: readonly { readonly name: string; readonly room: string }[];
  /** What else its rooms are called. */
  readonly also?: readonly { readonly name: string; readonly room: string }[];
  /** The doors and the alarms of the owner's own devices that nobody gave a room or a name yet, on no page of the home. */
  readonly unplaced?: readonly UnplacedState[];
  /** The rooms whose presence sensor is not heard, so that who is there is not known; and when it last was, in seconds. */
  readonly unseen?: readonly { readonly room: string; readonly heard?: number }[];
}

/** Times in seconds since 1970, as a home's are; with none it was not heard since the owner started. */
export interface UnplacedState {
  readonly device: string;
  readonly is: "contact" | HomeAlarmKind;
  readonly on: boolean;
  readonly lost: boolean;
  readonly heard?: number;
  readonly since?: number;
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

const isReading = (what: Asked | undefined): what is HomeReadingKind => what !== undefined && isReadingKind(what);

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
/** Those of `rooms` that may be meant by `said`: they fit it equally well, and no other fits it better. */
export function roomsSaid<Room extends Pick<HomeRoom, "name" | "picture">>(rooms: readonly Room[], said: string): readonly Room[] {
  const asked = plain(said);
  if (asked === "") return [];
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
    if (found.length > 0) return found;
  }
  return [];
}

/** What people say of what Tavi has a word for, beside that word. */
const SAID: Readonly<Record<(typeof HOME_ASKED)[number], readonly string[]>> = {
  temperature: ["temperature", "температура"],
  humidity: ["humidity", "влажност"],
  co2: ["co₂", "air", "въздух"],
  noise: ["noise", "sound", "шум"],
  doors: ["door", "window", "врата", "врати", "прозорец", "прозорци"],
  alarms: ["alarm", "leak", "smoke", "carbon monoxide", "аларма", "теч", "дим"],
  presence: ["presence", "присъствие"],
};

/** What `said` names, in either language: one of `HOME_ASKED`, or what else a device of theirs measures and this asker may be told of. */
function whatSaid({ home }: HomeView, said: string): Asked {
  const { measures = [] } = home;
  const asked = plain(said);
  const known = HOME_ASKED.find((one) => one === asked);
  if (known !== undefined) return known;
  type Measured = (typeof measures)[number];
  const fits = (...names: readonly ((one: Measured) => string)[]): readonly HomeOtherKind[] => [
    ...new Set(
      names.flatMap((name) =>
        roomsSaid(
          measures.map((one) => ({ name: name(one), picture: "room" as const, reading: one.reading })),
          said,
        ).map(({ reading }) => reading),
      ),
    ),
  ];
  // As an answer called it, or as its device does: that is said of no other.
  const itself = measures.find(({ reading }) => [called(home, reading), quantityOf(reading)].some((name) => plain(name) === asked));
  if (itself !== undefined && measures.filter(({ title }) => plain(title) === asked).length <= 1) return itself.reading;
  const also = measures.find(({ reading }) => ALSO_CALLED[reading]?.includes(asked) === true);
  if (also !== undefined && !measures.some((one) => one !== also && plain(one.title) === asked)) return also.reading;
  const inBulgarian = ({ reading, title }: Measured): string => readingTitle("bg", quantityOf(reading), title);
  const isTitle = measures.filter((one) => plain(one.title) === asked || plain(inBulgarian(one)) === asked);
  // "Air" is no "Air pressure": a word of Tavi's own comes before a part of a device's.
  if (isTitle.length === 0) {
    const words = asked.replace(/^the /u, "");
    const word = HOME_ASKED.find((one) =>
      SAID[one].some((name) => plain(name).split(" ").length === words.split(" ").length && alike(plain(name), words)),
    );
    if (word !== undefined) return word;
  }
  const titled = fits(({ title }) => title, inBulgarian);
  const found = titled.length > 0 ? titled : fits(({ reading }) => quantityOf(reading));
  const [what, another] = found;
  if (what !== undefined && another === undefined) return what;
  if (another !== undefined)
    throw new TaviError(
      "INVALID_INPUT",
      `${JSON.stringify(said)} may be ${found.map((one) => quoted(home, one)).join(" or ")}: ask the person which`,
    );
  throw new TaviError(
    "NOT_FOUND",
    `nothing of the home is called ${JSON.stringify(said)}; there are: ${[...HOME_ASKED, ...measures.map(({ reading }) => quoted(home, reading))].join(", ")}`,
  );
}

/** What it is called to whoever asked: two that their maker calls the same are told apart by the quantity. */
function called({ measures = [] }: Pick<DeviceHome, "measures">, what: Asked): string {
  if (!isOtherKind(what)) return what;
  const title = measures.find(({ reading }) => reading === what)?.title ?? readingTitle("en", quantityOf(what));
  return measures.filter((one) => one.title === title).length > 1 ? `${title} (${quantityOf(what)})` : title;
}
/** The same in a sentence: what a maker calls it is in quotes, as every name of somebody else's. */
export const quoted = (home: Pick<DeviceHome, "measures">, what: Asked): string =>
  isOtherKind(what) ? JSON.stringify(called(home, what)) : what;

const measures = (room: HomeRoom, reading: HomeReadingKind): boolean => roomReading(room, reading) !== undefined;
/** All that is measured in it, in the order that a room says them. */
const measuredIn = (room: HomeRoom): readonly HomeReadingKind[] => [
  ...HOME_READING_KINDS.filter((kind) => measures(room, kind)),
  ...(room.others ?? []).map(({ reading }) => reading),
];
const named = (rooms: readonly HomeRoom[]): string => rooms.map(({ name }) => `"${name}"`).join(", ");

/** The room whose chart answers a question that names none: of the air the worst, and else the one there is. */
function onlyRoom(rooms: readonly HomeRoom[], reading: HomeReadingKind): HomeRoom | undefined {
  const able = rooms.filter((room) => measures(room, reading));
  if (reading !== "co2") return able.length === 1 ? able[0] : undefined;
  return able.toSorted((left, right) => (right.co2 ?? -Infinity) - (left.co2 ?? -Infinity))[0];
}

/** What `asked` is about. `up`: what the device's screen shows now, which a question that leaves something out goes on from. */
export function homeMeant(view: HomeView, question: HomeQuestion, up: HomeSubject | undefined): HomeMeant {
  const { home, may, remembered } = view;
  const { rooms } = home;
  const asked = { ...question, what: question.what === undefined ? undefined : whatSaid(view, question.what) };
  const kindOf = (what: Asked): readonly HomeShow[] =>
    isOtherKind(what) ? [what] : HOME_SHOWS.filter((show) => show === what || (what === "presence" && show === "presence-day"));
  if (asked.what !== undefined && !kindOf(asked.what).some((kind) => may.includes(kind)))
    throw new TaviError(
      "NOT_AUTHORIZED",
      may.length === 0
        ? "nobody has let this device say anything of the home's sensors: a person turns that on with `tavi device shows`"
        : `this device may not say anything of ${quoted(home, asked.what)}: a person turns that on with \`tavi device shows\`. It may say: ${may.map((kind) => (isOtherKind(kind) ? quoted(home, kind) : kind)).join(", ")}`,
    );
  const everywhere = asked.room !== undefined && plain(asked.room) === EVERY_ROOM;
  let room: HomeRoom | undefined;
  if (asked.room !== undefined && !everywhere) {
    // A room's other name, or a device's that measures there, is as good as its own.
    const places = [
      ...rooms.map((one) => ({ name: one.name, picture: one.picture, room: one })),
      ...[...(view.also ?? []), ...(view.devices ?? [])].flatMap(({ name, room: its }) => {
        const one = rooms.find((other) => other.name === its);
        return one === undefined ? [] : [{ name, picture: "room" as const, room: one }];
      }),
    ];
    const said = plain(asked.room);
    const own = said === "" ? [] : rooms.filter(({ name }) => plain(name) === said);
    // One that is called just that is that room, whatever measures elsewhere by its name: whoever was asked back can say it.
    const found = own.length > 0 ? own : [...new Set(roomsSaid(places, asked.room).map((one) => one.room))];
    // Doors and alarms have one page for the whole home.
    const needsRoom = asked.what !== "doors" && asked.what !== "alarms";
    if (needsRoom && found.length > 1)
      throw new TaviError(
        "INVALID_INPUT",
        `${JSON.stringify(asked.room)} may be ${found.map(({ name }) => JSON.stringify(name)).join(" or ")}: ask the person which`,
      );
    if (found.length === 1) [room] = found;
    if (needsRoom && room === undefined)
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
    if (asked.room !== undefined) {
      const there = measuredIn(room).map((one) => quoted(home, one));
      throw new TaviError(
        "NOT_FOUND",
        `nothing measures ${quoted(home, reading)} in "${room.name}"${there.length === 0 ? "" : `; there is measured: ${there.join(", ")}`}`,
      );
    }
    room = undefined;
  }
  if (asked.what === undefined && room !== undefined && goesOn?.reading !== undefined && measures(room, goesOn.reading))
    reading = goesOn.reading;
  const when = asked.when ?? (room === undefined ? "now" : (goesOn?.when ?? "now"));
  if (when !== "now" && asked.what !== "presence") {
    // Only a reading was something else at another time.
    if (reading === undefined && room !== undefined) [reading] = measuredIn(room);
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
  const inRoom = may.filter((kind) => kind === "presence" || isReadingKind(kind));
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
  Exclude<HomeReadingKind, HomeOtherKind>,
  string
>;
/** One that Tavi has no word for: what its maker calls it is told beside its number, and is never a name in the answer. */
const measuredAs = (home: Pick<DeviceHome, "measures">, what: HomeOtherKind) => ({
  what: called(home, what),
  ...definedOnly({ unit: home.measures?.find(({ reading }) => reading === what)?.unit }),
});
/** As a page says it: a temperature to a tenth, and the others whole. */
const rounded = (reading: HomeKnownReading, value: number): number =>
  (reading === "temperature" ? Math.round(value * 10) / 10 : Math.round(value)) + 0;
/** A number out of a chart, which has so many digits after the point. */
const drawn =
  (reading: HomeReadingKind, { digits = reading === "temperature" ? 1 : 0 }: { readonly digits?: number | undefined }) =>
  (value: number): number =>
    fromDigits(Math.round(value), digits);
const minutesSince = (at: number, now: number): number | null => (at === 0 ? null : Math.max(0, Math.round((now / 1_000 - at) / 60)));

function roomNow(
  { home, unseen = [] }: Pick<HomeView, "home" | "unseen">,
  room: HomeRoom,
  kinds: readonly HomeShow[],
  now: number,
): Record<string, unknown> {
  const readings = measuredIn(room).flatMap((kind) => {
    const its = kinds.includes(kind) ? roomReading(room, kind) : undefined;
    return its === undefined ? [] : [{ kind, ...its }];
  });
  const heard = readings.flatMap(({ kind, now: value, lost }) => (value === null || lost !== undefined ? [] : [{ kind, value }]));
  const others = heard.flatMap(({ kind, value }) => (isOtherKind(kind) ? [{ ...measuredAs(home, kind), now: value }] : []));
  const silent = readings.filter(({ now: value, lost }) => value === null || lost !== undefined);
  const hasComfort = HOME_COMFORT_KINDS.some((kind) => heard.some((one) => one.kind === kind));
  const nobodySees = !kinds.includes("presence") ? [] : unseen.filter((one) => one.room === room.name);
  return {
    room: room.name,
    ...Object.fromEntries(heard.flatMap(({ kind, value }) => (isOtherKind(kind) ? [] : [[FIELDS[kind], rounded(kind, value)]]))),
    ...(others.length === 0 ? {} : { others }),
    ...(!hasComfort ? {} : room.outside === true ? { outside: true } : definedOnly({ comfortable: room.comfortable })),
    ...(kinds.includes("presence") && room.who !== undefined ? { somebodyIsThere: room.who === "somebody" } : {}),
    ...(silent.length === 0 && nobodySees.length === 0
      ? {}
      : {
          notHeardNow: [
            ...silent.map(({ kind, lost = 0 }) => ({ what: called(home, kind), lastHeardMinutesAgo: minutesSince(lost, now) })),
            ...nobodySees.map(({ heard = 0 }) => ({ what: "presence", lastHeardMinutesAgo: minutesSince(heard, now) })),
          ],
        }),
  };
}

const unplacedNow = ({ device, is, on, lost, heard = 0, since }: UnplacedState, now: number): Record<string, unknown> => {
  const isDoor = is === "contact";
  // An alarm that sounded and then fell silent is one still.
  const isKnown = !lost || (on && !isDoor);
  return {
    device,
    is: isDoor ? "door or window" : ALARM_SENSORS[is],
    state: !isKnown ? "not heard" : isDoor ? (on ? "open" : "closed") : on ? "ALARM" : "no alarm",
    ...(lost ? { lastHeardMinutesAgo: minutesSince(heard, now) } : {}),
    ...(isKnown && on && since !== undefined ? { [isDoor ? "openForMinutes" : "soundsForMinutes"]: minutesSince(since, now) } : {}),
  };
};

/** How it is now, in what `meant` is about. */
export function homeNow(view: HomeView, { room, what, kinds }: HomeMeant, now: number): Record<string, unknown> {
  const { home, may } = view;
  const shown = kinds.filter((kind) => may.includes(kind));
  const rooms = (room === undefined ? home.rooms : [room])
    .map((one) => roomNow(view, one, shown, now))
    .filter((one) => Object.keys(one).length > 1);
  const comfortable = Object.fromEntries(
    HOME_COMFORT_KINDS.flatMap((kind) => (home.comfortable?.[kind] && shown.includes(kind) ? [[kind, home.comfortable[kind]]] : [])),
  );
  const unplaced = (view.unplaced ?? []).filter(({ is }) => shown.includes(is === "contact" ? "doors" : "alarms"));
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
            is: ALARM_SENSORS[is],
            state: state === "lost" ? "not heard" : state === "alarm" ? "ALARM" : "no alarm",
            // Also of one that sounds: it is an alarm until its sensor says otherwise, however long ago that was heard.
            ...(state !== "fine" ? { lastHeardMinutesAgo: minutesSince(heard, now) } : {}),
            ...(since === undefined ? {} : { soundsForMinutes: minutesSince(since, now) }),
            ...(battery === undefined ? {} : { batteryPct: battery }),
          })),
        }
      : {}),
    ...(unplaced.length === 0 ? {} : { withNoRoomYet: unplaced.map((one) => unplacedNow(one, now)) }),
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

/** A reading, how its number is called in an answer, and beside that what it is where its name is its maker's. */
export interface HomeTold {
  readonly reading: HomeReadingKind;
  readonly field: string;
  readonly as: { readonly what?: string; readonly unit?: string | undefined };
}
export const toldOf = (home: Pick<DeviceHome, "measures">, reading: HomeReadingKind): HomeTold =>
  isOtherKind(reading) ? { reading, field: "value", as: measuredAs(home, reading) } : { reading, field: FIELDS[reading], as: {} };

/** What a chart says of the time that was asked about: its highest and its lowest, each with when, and its average. */
export function homePast(
  chart: HomeChart,
  { reading, field, as }: HomeTold,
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
  const say = drawn(reading, chart);
  return {
    of: PERIODS[when],
    ...as,
    lowest: { [field]: say(lowest.low), at: lowest.at },
    highest: { [field]: say(highest.high), at: highest.at },
    average: { [field]: say(parts.reduce((sum, { mean }) => sum + mean, 0) / parts.length) },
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
  { reading, field, as }: HomeTold,
  zone: string,
): Record<string, unknown> | undefined {
  if (was === undefined) return undefined;
  const say = drawn(reading, was);
  const missing = Math.round((until - from) / 60_000 - was.covered / 60);
  const clockOf = (at: number): string => {
    const { hour, minute } = localDateTime(new Date(at), zone);
    return `${two(hour)}:${two(minute)}`;
  };
  return {
    of: PERIODS.night,
    ...as,
    from: clockOf(from),
    until: clockOf(until),
    ...(goesOn ? { goesOnStill: true } : {}),
    ...(missing >= MISSING_SAID ? { notKnownForMinutes: missing } : {}),
    lowest: { [field]: say(was.low), at: clockOf(was.lowAt) },
    highest: { [field]: say(was.high), at: clockOf(was.highAt) },
    average: { [field]: say(was.mean) },
  };
}

/** What the last year was, month by month: undefined where nothing was read in it. */
export function homeYear({ months, outOf, digits }: HomeYear, { reading, field, as }: HomeTold): Record<string, unknown> | undefined {
  const [first] = months;
  if (first === undefined) return undefined;
  const say = drawn(reading, { digits });
  const monthOf = ({ year, month }: HomeMonth): string => `${String(year)}-${two(month)}`;
  const lowest = months.reduce((least, one) => (one.low < least.low ? one : least), first);
  const highest = months.reduce((most, one) => (one.high > most.high ? one : most), first);
  // A month that was read for a day counts for a day.
  const covered = months.reduce((sum, one) => sum + one.covered, 0);
  return {
    of: PERIODS.year,
    ...as,
    lowest: { [field]: say(lowest.low), in: monthOf(lowest) },
    highest: { [field]: say(highest.high), in: monthOf(highest) },
    average: { [field]: say(months.reduce((sum, one) => sum + one.mean * one.covered, 0) / covered) },
    ...(outOf > months.length ? { monthsNotKnown: outOf - months.length } : {}),
    // Of a few hours the figures are real, and "0 days" would say that they are not.
    months: months.map((one) => ({
      month: monthOf(one),
      lowest: say(one.low),
      highest: say(one.high),
      average: say(one.mean),
      daysRead: Math.max(0.1, Math.round(one.covered / 8_640) / 10),
    })),
  };
}

/** What is on the glass, for the model to say so. */
export function pageSaid(home: Pick<DeviceHome, "measures">, { page: { page, room }, what, when }: HomeMeant): string {
  switch (page) {
    case "line":
    case "span":
    case "week": {
      const chart = `a chart of ${what === undefined ? "what" : quoted(home, what)} in ${room ?? "that room"}: ${PERIODS[when === "year" ? "month" : when === "night" ? "today" : when]}`;
      // Whether its screen is from before there were such charts is not known here.
      return what !== undefined && isOtherKind(what)
        ? `${chart}; or, where the device cannot draw one, the page of ${room ?? "that room"}`
        : chart;
    }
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

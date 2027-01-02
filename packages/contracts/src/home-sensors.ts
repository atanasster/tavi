import { sinceDeviceProtocol } from "./device-since.js";
import { z } from "zod";

import { utf8Bytes } from "./content-label.js";
import { shownText } from "./shown-text.js";
import { definedOnly } from "./util.js";

/**
 * A home's sensors by name: which sensor is in which room and what it measures, as a person says it
 * (`home`), and what a named device's screen is sent of them. A source leaves out what its home system calls a
 * sensor, so without this nothing can be said of "the bedroom".
 */

/** What a sensor of a home is there for, of what Tavi has a word of its own for. */
export const HOME_SENSOR_KINDS = ["temperature", "humidity", "co2", "noise", "presence", "door", "window", "water", "smoke", "co"] as const;
type HomeKnownKind = (typeof HOME_SENSOR_KINDS)[number];

/**
 * Any other number that a device measures, by what its manifest calls the quantity: `of:soilMoisture`. The device's own
 * description says how it is called and its unit; Tavi knows nothing more of it, and says and draws it all the same.
 */
export const HomeOtherKindSchema = z.templateLiteral(["of:", z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/)]);
export type HomeOtherKind = z.infer<typeof HomeOtherKindSchema>;
export const isOtherKind = (kind: string): kind is HomeOtherKind => kind.startsWith("of:");
/** What its manifest calls the quantity. */
export const quantityOf = (kind: HomeOtherKind): string => kind.slice("of:".length);
export type HomeSensorKind = HomeKnownKind | HomeOtherKind;
export const HomeSensorKindSchema = z.union([z.enum(HOME_SENSOR_KINDS), HomeOtherKindSchema]);

/** The known kinds that are a number, in the order a room says them, each with what a source calls it (`env.reading`). */
const HOME_READINGS = {
  temperature: "temperatureC",
  humidity: "humidityPct",
  co2: "co2Ppm",
  noise: "noiseDb",
} as const satisfies Partial<Record<HomeKnownKind, string>>;
export type HomeKnownReading = keyof typeof HOME_READINGS;
export type HomeReadingKind = HomeKnownReading | HomeOtherKind;
export const HOME_READING_KINDS = ["temperature", "humidity", "co2", "noise"] as const satisfies readonly HomeKnownReading[];
export const HomeReadingKindSchema = z.union([z.enum(HOME_READING_KINDS), HomeOtherKindSchema]);
/** The device protocol that has the readings Tavi has no word for, and what is comfortable in one room: an earlier one is sent the home `withoutOthers`. */
export const OTHERS_SINCE = 18;
/** The same as a device is sent it, or asks for it. */
export const HomeToldKindSchema = z.union([z.enum(HOME_READING_KINDS), sinceDeviceProtocol(OTHERS_SINCE, HomeOtherKindSchema.clone())]);
export const isKnownReading = (kind: string): kind is HomeKnownReading => (HOME_READING_KINDS as readonly string[]).includes(kind);
export const isReadingKind = (kind: string): kind is HomeReadingKind => isKnownReading(kind) || isOtherKind(kind);
/** Which of the known ones a source's quantity is, if any; and which kind a device's quantity is, whatever it is. */
export const homeReadingOf = (quantity: unknown): HomeKnownReading | undefined =>
  HOME_READING_KINDS.find((kind) => HOME_READINGS[kind] === quantity);
/** What a source calls a kind of reading: the other way round. */
export const homeQuantityOf = (kind: HomeReadingKind): string => (isOtherKind(kind) ? quantityOf(kind) : HOME_READINGS[kind]);
export const homeKindOf = (quantity: string): HomeReadingKind => homeReadingOf(quantity) ?? `of:${quantity}`;
/** What the meters of a room say together, in watts: a reading of the room that is no sensor's. */
export const HOME_POWER = "of:homePower" as const satisfies HomeOtherKind;
/** So many other kinds a home may name, and so many of them one device shows: a board keeps room for each. */
export const HOME_OTHERS_MAX = 8;
export const HOME_OTHERS_SHOWN = 4;

/** The kinds that raise an alarm. */
export const HOME_ALARM_KINDS = ["water", "smoke", "co"] as const satisfies readonly HomeSensorKind[];
export type HomeAlarmKind = (typeof HOME_ALARM_KINDS)[number];

/** What a person lets a device's screen show, each by itself: anybody in the room can read it. */
export const HOME_SHOWS = ["temperature", "humidity", "co2", "noise", "doors", "alarms", "presence", "presence-day", "lights"] as const;
export type HomeShow = (typeof HOME_SHOWS)[number] | HomeOtherKind;
/** These once each: those that Tavi knows in their order, and after them the others as they came. */
export const showsInOrder = (kinds: readonly HomeShow[]): HomeShow[] => [
  ...HOME_SHOWS.filter((kind) => kinds.includes(kind)),
  ...new Set(kinds.filter(isOtherKind)),
];
export const readingsInOrder = (kinds: readonly string[]): readonly HomeReadingKind[] => [
  ...HOME_READING_KINDS.filter((kind) => kinds.includes(kind)),
  ...new Set(kinds.filter(isOtherKind)),
];
/** Which of those a kind of sensor goes by. */
export const homeShowOf = (kind: HomeSensorKind): HomeShow =>
  kind === "door" || kind === "window" ? "doors" : kind === "water" || kind === "smoke" || kind === "co" ? "alarms" : kind;
export const DEVICE_SHOWS_MESSAGE = `at most ${String(HOME_OTHERS_SHOWN)} kinds that only a device's own description names`;
export const HomeShowSchema = z.union([z.enum(HOME_SHOWS), HomeOtherKindSchema]);
/** So many of them, each by itself: what one device shows of the home always, or only once it is asked for it. A kind that is in neither is never sent to it. */
export const DeviceShowsSchema = z
  .array(HomeShowSchema)
  .max(HOME_SHOWS.length + HOME_OTHERS_SHOWN)
  .refine((kinds) => kinds.filter(isOtherKind).length <= HOME_OTHERS_SHOWN, DEVICE_SHOWS_MESSAGE);

/** The device protocol that has what the home draws and the lights of a device's room: an earlier one is sent the home `withoutThings`. */
export const HOME_THINGS_SINCE = 21;

/** When a screen shows a kind: always, for some minutes once somebody asks for it, or never. */
export const SCREEN_SHOWS_WHEN = ["always", "asked", "never"] as const;
export type ScreenShowsWhen = (typeof SCREEN_SHOWS_WHEN)[number];
/** When it shows `kinds`; none where it does not do the same with all of them. */
export const whenShown = (
  { shows, asked }: { readonly shows: readonly HomeShow[]; readonly asked: readonly HomeShow[] },
  kinds: readonly HomeShow[],
): ScreenShowsWhen | undefined => {
  const each = new Set(kinds.map((kind): ScreenShowsWhen => (shows.includes(kind) ? "always" : asked.includes(kind) ? "asked" : "never")));
  return each.size > 1 ? undefined : ([...each][0] ?? "never");
};

/** What `hardware`'s `screen` is told for each: `never` is also not once it is asked for. */
export const SCREEN_ASKS = {
  always: { on: true },
  asked: { on: true, asked: true },
  never: { on: false, asked: false },
} as const satisfies Record<ScreenShowsWhen, { readonly on: boolean; readonly asked?: boolean }>;

/** How long a kind that is shown only when it is asked for stays on a screen after it was. */
export const HOME_ASKED_FOR_MS = 5 * 60_000;

/** The most of each that a screen is sent, which is what a board keeps room for. */
export const HOME_ROOMS_SHOWN = 12;
export const HOME_DOORS_MAX = 16;
export const HOME_ALARMS_MAX = 16;
export const HOME_LIGHTS_MAX = 12;
export const HOME_DRAWS_MAX = 8;

export const HOME_NAME_MAX = 32;
const NAME_BYTES = 64;
/** The characters that a script or an emoji is written with, and that draw nothing by themselves. */
const JOINERS = String.raw`\u200c\u200d`;
const SELECTORS = String.raw`\ufe00-\ufe0f\u{e0100}-\u{e01ef}`;
const MONGOLIAN = String.raw`\u180b-\u180f`;
const TAGS = String.raw`\u{e0020}-\u{e007f}`;
/**
 * Characters that take no room on a line (Unicode's Default_Ignorable_Code_Point, and the signs that are drawn blank), or
 * that turn or break it: with one, a name can be made to read as another. The joiners, the variation selectors and the
 * tags are judged by where they stand (`MISPLACED`), as scripts and emoji are written with them. Given up on purpose: the
 * zero-width space that Khmer, Thai and Lao may break words with, and the marks that say which way a line runs.
 */
const UNSEEN = new RegExp(
  String.raw`(?![${JOINERS}${SELECTORS}${MONGOLIAN}${TAGS}])[\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\ufff9-\ufffc\u{1d159}]`,
  "gu",
);
/**
 * A joiner, a selector or a tag where none is written: first, after a space, or after a letter of a script that has no use
 * for one (a joiner in a Latin, Cyrillic or Greek word; a selector after anything but an emoji, a Han character or a key's
 * figure; a Mongolian one outside Mongolian; a tag that is not of a flag).
 */
const MISPLACED = new RegExp(
  [
    String.raw`(?<!\p{L}|\p{M}|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)[${JOINERS}]`,
    String.raw`(?<=[\p{sc=Latin}\p{sc=Cyrillic}\p{sc=Greek}]\p{M}*)[${JOINERS}]`,
    String.raw`(?<![\p{Extended_Pictographic}\p{sc=Han}0-9#*])[${SELECTORS}]`,
    String.raw`(?<!\p{sc=Mongolian})[${MONGOLIAN}]`,
    String.raw`(?<![\u{1f3f4}${TAGS}])[${TAGS}]`,
  ].join("|"),
  "gu",
);
/** Something that is seen: a letter, a figure, a mark or a sign, which an emoji is. */
const SEEN = /[\p{L}\p{N}\p{P}\p{S}]/u;
/** Why a name is refused that could be made to read as another, and one that nobody could read at all. */
export const HOME_NAME_HIDDEN_MESSAGE = "no character that is hidden or turns the line around";
export const HOME_NAME_SEEN_MESSAGE = "something that can be seen: a letter, a figure or a sign";
/** What a person calls a room or a sensor. */
export const HomeNameSchema = shownText(HOME_NAME_MAX)
  .refine((name) => utf8Bytes(name) <= NAME_BYTES, `at most ${String(NAME_BYTES)} bytes`)
  .refine((name) => name.search(UNSEEN) < 0 && name.search(MISPLACED) < 0, HOME_NAME_HIDDEN_MESSAGE)
  .refine((name) => SEEN.test(name), HOME_NAME_SEEN_MESSAGE);
/**
 * A name as somebody typed it: each run of spaces of any kind (a no-break, an ideographic, a hair space) is one plain space,
 * so that two names that read alike are one. A line's end is no space: a name on two lines is still refused as one.
 */
export const homeNameTyped = (said: string): string => said.replaceAll(/\p{Zs}+/gu, " ").trim();
const seenOnly = (text: string): string => text.replaceAll(UNSEEN, "").replaceAll(MISPLACED, "");
/** `text` as the name of a room or a thing here, cut to what one has room for; undefined where nothing of it can be one. */
export function homeNameOf(text: string): string | undefined {
  // A line's or a paragraph's end stood between two words.
  const letters = [
    ...seenOnly(text.replaceAll(/[\u2028\u2029]/gu, " "))
      .replaceAll(/\s+/gu, " ")
      .trim(),
  ];
  while (letters.length > HOME_NAME_MAX || utf8Bytes(letters.join("")) > NAME_BYTES) letters.pop();
  // The cut may leave a joiner with nothing after it to join.
  const name = seenOnly(letters.join("").replace(/[\u200c\u200d]+$/u, "")).trim();
  return HomeNameSchema.safeParse(name).success ? name : undefined;
}

/** The picture beside a room's name. */
export const HOME_PICTURES = ["sofa", "bed", "pot", "tub", "desk", "room"] as const;
export type HomePicture = (typeof HOME_PICTURES)[number];

/** What the readings of the devices served by name are placed under. */
export const BOARD_SENSOR_SOURCE = "device";
/**
 * A reading of a device served by name, by the name its manifest gives it. By the device's id, which stays through a rename,
 * and by the board that measures it; `null` for a device that is one thing.
 */
export const boardSensorId = (deviceId: string, board: string | null, reading: string): string =>
  `${BOARD_SENSOR_SOURCE}:${deviceId}/${board === null ? "" : `${board}/`}${reading}`;
/** The device whose reading that is; undefined for a sensor of a home system. */
export const deviceOfSensor = (sensor: string): string | undefined => {
  const [source, path] = sensor.split(":");
  return source === BOARD_SENSOR_SOURCE ? path?.split("/")[0] : undefined;
};

/** The most and the fewest digits after the point that a number is kept by: under nothing, it is told in tens, hundreds and so on. */
const DIGITS_MAX = 3;
const DIGITS_MIN = -12;
export const homeDigits = z.number().int().min(DIGITS_MIN).max(DIGITS_MAX);
/** So many characters a title has at the most. */
export const HOME_TITLE_MAX = 40;
/** How another kind of reading is said, as the device's description had it once somebody placed it: what its maker calls it, its unit in UCUM, and how fine it is. */
export const HomeMeasureSchema = z.strictObject({
  title: shownText(HOME_TITLE_MAX).optional(),
  unit: z.string().min(1).max(32),
  digits: homeDigits.min(0),
});
export type HomeMeasure = z.infer<typeof HomeMeasureSchema>;

/** A sensor of the home by itself: which it is, what it measures or watches, and where. */
export interface NamedSensor {
  /** As its source names it (`HomeThingIdSchema`), with the part of a thing that has several (`partSensorId`). */
  readonly sensor: string;
  readonly is: HomeSensorKind;
  /** Of another kind, and of no known one. */
  readonly measure?: HomeMeasure;
  readonly room?: string;
  /** What it is called where it is a door or an alarm: its room's name, when a person gives none. */
  readonly name?: string;
  /** What says how full its battery is: another sensor of its source, or a part of the same thing. */
  readonly battery?: string;
  /** Remembered for so long whatever the home remembers of its kind (`HOME_POWER`). */
  readonly keep?: HomeHistoryKeep;
}

/** For how long the history of a reading is kept: thirty days, and by the hour for a year. */
export const HOME_HISTORY_KEEPS = ["month", "year"] as const;
export type HomeHistoryKeep = (typeof HOME_HISTORY_KEEPS)[number];

/** What is comfortable until a person says otherwise, in °C and in hundredths: what a device calls cool, warm, dry or damp is outside of it. */
export const HOME_COMFORTABLE = { temperature: [19, 24], humidity: [30, 60] } as const satisfies Partial<
  Record<HomeKnownReading, readonly [number, number]>
>;
export type HomeComfortKind = keyof typeof HOME_COMFORTABLE;
export const HOME_COMFORT_KINDS = ["temperature", "humidity"] as const satisfies readonly HomeComfortKind[];
/** What somebody may say that it is, and by what steps. */
export const HOME_COMFORT_RANGE = {
  temperature: { min: 5, max: 35, step: 0.5 },
  humidity: { min: 0, max: 100, step: 1 },
} as const satisfies Record<HomeComfortKind, { readonly min: number; readonly max: number; readonly step: number }>;
export const HOME_COMFORTABLE_MESSAGE = "what is comfortable begins under where it ends";
const comfortable = (kind: HomeComfortKind) => {
  const { min, max, step } = HOME_COMFORT_RANGE[kind];
  const end = z.number().min(min).max(max).multipleOf(step);
  return z
    .tuple([end, end])
    .refine(([low, high]) => low < high, HOME_COMFORTABLE_MESSAGE)
    .optional();
};
/** Of each, from where to where it is comfortable, where a person said. */
export const HomeComfortableSchema = z.strictObject({
  temperature: comfortable("temperature"),
  humidity: comfortable("humidity"),
});
export type HomeComfortable = z.infer<typeof HomeComfortableSchema>;

/** A room as what is drawn of it needs it. */
export interface HomeSensorsRoom {
  readonly name: string;
  readonly also?: readonly string[] | undefined;
  readonly picture?: HomePicture | undefined;
  readonly comfortable?: HomeComfortable | undefined;
  readonly outside?: true | undefined;
}
/** The home's sensors one by one, with its rooms in the order they are shown: how `Home` reads for whatever shows or remembers them (`placesOf`). */
export interface HomeSensors {
  readonly rooms: readonly HomeSensorsRoom[];
  readonly sensors: readonly NamedSensor[];
  /** The kinds of reading that are remembered. */
  readonly history?: { readonly kinds: readonly HomeReadingKind[]; readonly keep: HomeHistoryKeep } | undefined;
  /** Absent, and of a kind that is not in it: `HOME_COMFORTABLE`. */
  readonly comfortable?: HomeComfortable | undefined;
}

/** Seconds since 1970, UTC; 0 where nobody knows when. */
const seconds = z.number().int().min(0).max(4_294_967_295);
/** The most a board can hold: each in tenths, but CO₂, of which there is far more, in whole ones. */
export const HOME_READING_MAX = { temperature: 3_000, humidity: 3_000, co2: 30_000, noise: 3_000 } as const satisfies Record<
  HomeKnownReading,
  number
>;
/** And of another kind, which is told in as many digits as a board can hold (`digitsThatFit`). */
const HOME_OTHER_MAX = 1e12;
export const readingMax = (kind: HomeReadingKind): number => (isOtherKind(kind) ? HOME_OTHER_MAX : HOME_READING_MAX[kind]);
const reading = (kind: HomeKnownReading) => z.number().min(-HOME_READING_MAX[kind]).max(HOME_READING_MAX[kind]).nullable().optional();

/** What was read, as a chart draws it: a temperature in tenths of a degree, another kind by its chart's `digits`, the others in whole ones. */
const HOME_READ_MAX = 30_000;
export const homeRead = z.number().int().min(-HOME_READ_MAX).max(HOME_READ_MAX);
export const HOME_OTHER_MESSAGE = `now, by its digits, is at most ${String(HOME_READ_MAX)}`;
/** The digits after the point that Tavi keeps what it knows by. */
const KNOWN_DIGITS = { temperature: 1, humidity: 0, co2: 0, noise: 0 } as const satisfies Record<HomeKnownReading, number>;
/** Five characters of a number at the most, its minus among them, so that a day of them is one message. */
const HOME_READ_MIN = -9_999;
/** `value` as a whole number that has so many digits after the point, or stands for so many tens; and what such a number says. */
export const inDigits = (value: number, by: number): number => Math.round(by < 0 ? value / 10 ** -by : value * 10 ** by) + 0;
export const fromDigits = (whole: number, by: number): number => (by < 0 ? whole * 10 ** -by : whole / 10 ** by) + 0;
/**
 * A reading of `quantity`, no finer than Tavi keeps its kind: a temperature to a tenth, humidity whole. One of a kind that
 * Tavi has no word for is as it was measured. An answer, a page, a chart and a card all say this one.
 */
export const keptReading = (quantity: string | undefined, value: number): number => {
  const kind = homeReadingOf(quantity);
  return kind === undefined ? value : fromDigits(inDigits(value, KNOWN_DIGITS[kind]), KNOWN_DIGITS[kind]);
};
/** By how many digits what goes from `low` to `high` is told: as fine as it is measured, where a board can hold that. */
export function digitsThatFit(kind: HomeReadingKind, measure: Pick<HomeMeasure, "digits"> | undefined, low: number, high = low): number {
  if (!isOtherKind(kind)) return KNOWN_DIGITS[kind];
  let fits = measure?.digits ?? 1;
  while (fits > DIGITS_MIN && (inDigits(high, fits) > HOME_READ_MAX || inDigits(low, fits) < HOME_READ_MIN)) fits -= 1;
  return fits;
}
/** So many of them, one after another: `null` where nobody knows. */
export const homeReads = (count: number) => z.array(homeRead.nullable()).length(count);

/** The last 24 hours of a room's reading, by the half-hour. */
export const HOME_DAY_STEPS = 48;
export const HomeDaySchema = z.strictObject({
  room: HomeNameSchema,
  reading: HomeToldKindSchema,
  day: homeReads(HOME_DAY_STEPS),
  /** Of another kind, as a chart's: a day that was higher once is told by fewer than the reading is now. */
  digits: sinceDeviceProtocol(OTHERS_SINCE, homeDigits.optional()),
});
export type HomeDay = z.infer<typeof HomeDaySchema>;

/** The last 24 hours of who was in a room, by the quarter of an hour: those of the clock, the one that is now the last. */
export const HOME_WAS_STEPS = 96;
export const HOME_WAS_STEP_S = 900;
/** One character a quarter: `1` somebody was there in it, `0` nobody was, `-` nobody can tell. */
const homeWas = z.string().regex(/^[01-]{96}$/);

/**
 * A room as a screen is sent it: each reading that is measured there, `null` for one nobody has read. `lost` names those
 * that were not heard for too long, with when each last was. No `who`: it is not known, or not for this device to say.
 */
export const HomeRoomSchema = z.strictObject({
  name: HomeNameSchema,
  picture: z.enum(HOME_PICTURES),
  temperature: reading("temperature"),
  humidity: reading("humidity"),
  co2: reading("co2"),
  noise: reading("noise"),
  lost: z.partialRecord(z.enum(HOME_READING_KINDS), seconds).optional(),
  /** What else is measured there (`DeviceHome.measures`), each with the digits after the point that it is told by, and when it was last heard where that is too long. */
  others: sinceDeviceProtocol(
    OTHERS_SINCE,
    z
      .array(
        z
          .strictObject({
            reading: HomeOtherKindSchema,
            now: z.number().min(-HOME_OTHER_MAX).max(HOME_OTHER_MAX).nullable(),
            digits: homeDigits,
            lost: seconds.optional(),
          })
          // A board that is told a longer number shows nothing of the home at all.
          .refine(({ now, digits }) => now === null || Math.abs(inDigits(now, digits)) <= HOME_READ_MAX, {
            message: HOME_OTHER_MESSAGE,
            path: ["now"],
          }),
      )
      .max(HOME_OTHERS_SHOWN)
      .optional(),
  ),
  comfortable: sinceDeviceProtocol(OTHERS_SINCE, HomeComfortableSchema.optional()),
  outside: sinceDeviceProtocol(OTHERS_SINCE, z.literal(true).optional()),
  who: z.enum(["nobody", "somebody"]).optional(),
  /** Only where a person has the device show the last day of presence too. */
  was: homeWas.optional(),
});
export type HomeRoom = z.infer<typeof HomeRoomSchema>;
/** One reading of a room: undefined where nothing measures it, and `now` null where nobody has read it. */
export function roomReading(
  room: HomeRoom,
  kind: HomeReadingKind,
): { readonly now: number | null; readonly digits: number; readonly lost?: number | undefined } | undefined {
  if (isOtherKind(kind)) return room.others?.find(({ reading }) => reading === kind);
  const now = room[kind];
  return now === undefined ? undefined : { now, digits: KNOWN_DIGITS[kind], lost: room.lost?.[kind] };
}

/** A door or a window. Since when is said of an open one alone: of a closed one it would say when somebody came home. */
export const HomeDoorSchema = z.strictObject({
  name: HomeNameSchema,
  window: z.literal(true).optional(),
  open: z.boolean(),
  since: seconds.optional(),
  /** It was not heard for too long, and last was then: whether it is open is not known. */
  lost: seconds.optional(),
});
export type HomeDoor = z.infer<typeof HomeDoorSchema>;

/** A leak or an alarm sensor. `fine` only where it said so itself and is heard. */
export const HomeAlarmSchema = z.strictObject({
  name: HomeNameSchema,
  is: z.enum(HOME_ALARM_KINDS),
  state: z.enum(["alarm", "lost", "fine"]),
  /** When it was last heard, to ten minutes; and since when it sounds. */
  heard: seconds,
  since: seconds.optional(),
  battery: z.number().int().min(0).max(100).optional(),
});
export type HomeAlarm = z.infer<typeof HomeAlarmSchema>;

/** Whole watts, and kilowatt-hours to the hundredth: less than nothing is what goes back to the grid. */
export const HOME_WATTS_MOST = 1_000_000;
export const HOME_KWH_MOST = 10_000;
const homeWatts = z.number().int().min(-HOME_WATTS_MOST).max(HOME_WATTS_MOST);
const homeKWh = z.number().min(-HOME_KWH_MOST).max(HOME_KWH_MOST);
/**
 * What the home's meters say together: now, today, and what is usual by this time of day. `null`: its meter does not say it now.
 * With no `usual` that is not known yet, and with no `today` nothing is remembered.
 */
export const HomePowerNowSchema = z.strictObject({ watts: homeWatts.nullable(), today: homeKWh.optional(), usual: homeKWh.optional() });
export type HomePowerNow = z.infer<typeof HomePowerNowSchema>;
/** One thing that draws something now. */
export const HomeDrawSchema = z.strictObject({ name: HomeNameSchema, watts: homeWatts });
export type HomeDraw = z.infer<typeof HomeDrawSchema>;
/** One light of the room that the device stands in, by a number that it is switched by (`DEVICE_SWITCH`). */
export const HomeLightSchema = z.strictObject({
  id: z.number().int().min(1).max(4_294_967_295),
  name: HomeNameSchema,
  /** Absent where it does not answer, or did not say yet. */
  on: z.boolean().optional(),
  /** How bright, of one that is on and can be dimmed. */
  level: z.number().int().min(1).max(100).optional(),
});
export type HomeLight = z.infer<typeof HomeLightSchema>;
/** What a person at a screen switches: one light that it shows. */
export const DEVICE_SWITCH = { light: HomeLightSchema.shape.id, on: z.boolean() } as const;

export const HOME_KEPT_MESSAGE = "each kind of reading is kept once";

/** How another kind of reading is said on a screen: what it is called there, and its unit as people write it. */
export const HomeShownMeasureSchema = z.strictObject({
  reading: HomeOtherKindSchema,
  title: shownText(HOME_TITLE_MAX),
  unit: shownText(32).optional(),
});
export type HomeShownMeasure = z.infer<typeof HomeShownMeasureSchema>;

/** What a device's screen shows of the home, whole. Times are seconds since 1970, UTC. */
export const DeviceHomeSchema = z.strictObject({
  /** Of the other kinds that the rooms have. */
  measures: sinceDeviceProtocol(OTHERS_SINCE, z.array(HomeShownMeasureSchema).max(HOME_OTHERS_SHOWN).optional()),
  rooms: z.array(HomeRoomSchema).max(HOME_ROOMS_SHOWN),
  doors: z.array(HomeDoorSchema).max(HOME_DOORS_MAX),
  alarms: z.array(HomeAlarmSchema).max(HOME_ALARMS_MAX),
  /** Of which kinds it may ask for a chart: those that are remembered. */
  kept: z
    .array(HomeToldKindSchema)
    .max(HOME_READING_KINDS.length + HOME_OTHERS_SHOWN)
    .refine((kinds) => new Set(kinds).size === kinds.length, HOME_KEPT_MESSAGE)
    .optional(),
  /** Of the kinds it shows, where a person said what is comfortable: else it is as `HOME_COMFORTABLE` has it. */
  comfortable: HomeComfortableSchema.optional(),
  /** The last day of each of those readings in short, once it is known. */
  days: z
    .array(HomeDaySchema)
    .max(HOME_ROOMS_SHOWN * (HOME_READING_KINDS.length + HOME_OTHERS_SHOWN))
    .optional(),
  power: sinceDeviceProtocol(HOME_THINGS_SINCE, HomePowerNowSchema.optional()),
  /** What draws the most now, the most of all first. */
  draws: sinceDeviceProtocol(HOME_THINGS_SINCE, z.array(HomeDrawSchema).max(HOME_DRAWS_MAX).optional()),
  /** The room that the lights are of. */
  lightsIn: sinceDeviceProtocol(HOME_THINGS_SINCE, HomeNameSchema.optional()),
  lights: sinceDeviceProtocol(HOME_THINGS_SINCE, z.array(HomeLightSchema).max(HOME_LIGHTS_MAX).optional()),
});
export type DeviceHome = z.infer<typeof DeviceHomeSchema>;

/** The home for a screen from before there were pages for what it draws and for its lights. */
export function withoutThings({ power: _power, draws: _draws, lightsIn: _in, lights: _lights, ...home }: DeviceHome): DeviceHome {
  return home;
}

/** The home for a screen that knows only the readings that Tavi has a word for, from before there were others: none is left with nothing in it. */
export function withoutOthers({ measures: _measures, rooms, kept, days, ...home }: DeviceHome): DeviceHome {
  const known = kept?.filter(isKnownReading);
  return {
    ...home,
    rooms: rooms.flatMap(({ others: _others, comfortable: _comfortable, outside: _outside, ...room }) =>
      HOME_READING_KINDS.some((kind) => room[kind] !== undefined) || room.who !== undefined || room.was !== undefined ? [room] : [],
    ),
    ...(known === undefined || known.length === 0 ? {} : { kept: known }),
    ...(days === undefined ? {} : { days: days.filter(({ reading: kind }) => isKnownReading(kind)) }),
  };
}

/** The pages of a home that a device may be told to open: each as `HomePageSchema` says it. */
export const HOME_PAGES = ["house", "rooms", "air", "room", "line", "span", "week", "rank", "doors", "alarms", "who"] as const;
/** And those that a device has from `HOME_THINGS_SINCE` on: what the home draws, and the lights of its room. */
export const HOME_THING_PAGES = ["power", "lights"] as const;
export const isThingPage = ({ page }: Pick<HomePage, "page">): boolean => (HOME_THING_PAGES as readonly string[]).includes(page);
/**
 * The page that answers what a person just asked: `room` one room, `line` a day of one of its readings, `span` its last 7 or
 * 30 days, `week` its usual week, and `rank` how warm the rooms are beside each other. A device with no room of that name, or
 * no such reading, leaves up what it shows.
 */
export const HomePageSchema = z.strictObject({
  page: z.union([z.enum(HOME_PAGES), sinceDeviceProtocol(HOME_THINGS_SINCE, z.enum(HOME_THING_PAGES))]),
  room: HomeNameSchema.optional(),
  reading: HomeToldKindSchema.optional(),
  /** Of a `line`, the day so many days ago; absent, the last 24 hours. */
  ago: z.number().int().min(1).max(29).optional(),
  /** Of a `span`; absent, 7. */
  days: z.literal([7, 30]).optional(),
});
export type HomePage = z.infer<typeof HomePageSchema>;
/** The page for such a screen: of a reading that it does not know, that room's is as near as it comes. */
export const pageWithoutOthers = (page: HomePage): HomePage =>
  page.reading === undefined || !isOtherKind(page.reading) ? page : { page: "room", ...definedOnly({ room: page.room }) };

/** What one sensor of a home says that it is now. An alarm that ended says so, which no observation does: it lapses. */
export type HomeSensorFact =
  | { readonly is: HomeReadingKind; readonly value: number }
  | { readonly is: "contact"; readonly open: boolean }
  | { readonly is: HomeAlarmKind; readonly on: boolean }
  | { readonly is: "presence"; readonly there: boolean }
  | { readonly is: "battery"; readonly pct: number };

/** What of a sensor's says how a sensor of this kind is. */
export const homeFactOf = (kind: HomeSensorKind): HomeSensorFact["is"] => (kind === "door" || kind === "window" ? "contact" : kind);

/** A sign of life from a home's sensor, with what it says now where it does. */
export interface HomeSensorSign {
  /** As its source names it (`HomeThingIdSchema`). */
  readonly sensor: string;
  readonly fact?: HomeSensorFact;
  /** How long ago the sensor was heard. Absent where its home system holds the state and does not say since when. */
  readonly ageMs?: number;
  /** For how long it has been so, where its home system says. */
  readonly sinceMs?: number;
  /** The longest it may be before it says so again, where it is known: a silence that is no longer says nothing. */
  readonly everyMs?: number;
}

/** The sensors a home names that are read through `source` (`ha`, `mqtt`), as that source names them. */
export const homeSensorsOf = (home: HomeSensors | undefined, source: string): readonly string[] => [
  ...new Set(
    (home?.sensors ?? [])
      .flatMap(({ sensor, battery }) => (battery === undefined ? [sensor] : [sensor, battery]))
      .filter((sensor) => sensor.startsWith(`${source}:`))
      .map((sensor) => sensor.slice(source.length + 1)),
  ),
];

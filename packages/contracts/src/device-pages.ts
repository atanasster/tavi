import { z } from "zod";

import { sinceDeviceProtocol } from "./device-since.js";
import { HomeNameSchema, HomeToldKindSchema, OTHERS_SINCE } from "./home-sensors.js";
import { isWholeText, shownText } from "./shown-text.js";

/**
 * The pages that a person asked a device for, as its boards and its owner speak of them (`docs/LINK.md`, `docs/DEVICE.md`):
 * what each has on it, in the one order they have, and what each thing shows. The owner keeps the list; a board puts its own
 * pages round it, a clock first and its settings last. Nothing here lights a screen but `go`, which only follows what a
 * person at the device just asked for; nothing here makes a sound, listens, or changes a setting.
 */

/** So many pages are kept: with a board's own that is about as many dots as can be told apart. */
export const DEVICE_PAGES_MAX = 6;
/** The most things on one page, however large the glass is: one is still found at a glance. */
export const DEVICE_PAGE_HOLDS_MAX = 6;
/** The highest number of a page or a thing: a board has those above for its own. A screen that arranges pages itself numbers new ones from 0xf000, and refuses a list with those, so an owner counts from 1 and starts again long before. */
export const DEVICE_PAGE_ID_MAX = 0xfeff;

export const DevicePageIdSchema = z.number().int().min(1).max(DEVICE_PAGE_ID_MAX);
const u32 = z.number().int().min(0).max(4_294_967_295);
const wholeFrom = (least: number, most: number) => z.number().int().min(least).max(most);
/** A minute of the day. */
const minute = wholeFrom(0, 1_439);

export const DEVICE_THING_KINDS = ["weather", "price"] as const;
export type DeviceThingKind = (typeof DEVICE_THING_KINDS)[number];

/** One thing on a page. `deep` is how often its room was halved: with that of each, in reading order, a board lays out the page for whatever glass it has. */
export const DevicePageThingSchema = z.strictObject({
  id: DevicePageIdSchema,
  kind: z.enum(DEVICE_THING_KINDS),
  title: shownText(16),
  deep: wholeFrom(0, DEVICE_PAGE_HOLDS_MAX - 1),
});
export type DevicePageThing = z.infer<typeof DevicePageThingSchema>;

export const DEVICE_HALVED_MESSAGE = "the things of a page fill it: each half that was halved has both of its halves";
/** Whether rooms that were halved so often, in reading order, fill a page. */
export function fillsPage(deeps: readonly number[]): boolean {
  let at = 0;
  const half = (deep: number): boolean => {
    const own = deeps[at];
    if (own === undefined || own < deep) return false;
    if (own > deep) return half(deep + 1) && half(deep + 1);
    at += 1;
    return true;
  };
  return half(0) && at === deeps.length;
}

/** What a person called a page. */
export const DevicePageNameSchema = shownText(24);
/** Whether a person who writes this calls a page something: no blank, and no half of a character, which no screen can be told. */
export const isPageName = (name: string): boolean => isWholeText(name) && /[^\s\p{Cc}]/u.test(name);

export const DEVICE_PAGES_MESSAGE = "each page and each thing has a number of its own, and go and rest name one of the pages";
const DevicePageSchema = z.strictObject({
  id: DevicePageIdSchema,
  /** What a person called it; without one it is called by what is on it. */
  name: DevicePageNameSchema.optional(),
  on: z
    .array(DevicePageThingSchema)
    .min(1)
    .max(DEVICE_PAGE_HOLDS_MAX)
    .refine((on) => fillsPage(on.map(({ deep }) => deep)), DEVICE_HALVED_MESSAGE),
});
export type DevicePage = z.infer<typeof DevicePageSchema>;

/** The whole list, in place of any before. `go`: the page to show now, said once; `rest`: the one that is up again when nobody was there for a while, in place of the clock. */
export const DEVICE_PAGES = {
  pages: z.array(DevicePageSchema).max(DEVICE_PAGES_MAX),
  go: DevicePageIdSchema.optional(),
  rest: DevicePageIdSchema.optional(),
} as const;
export const DevicePagesSchema = z.object(DEVICE_PAGES);
export type DevicePages = z.infer<typeof DevicePagesSchema>;

const unique = (ids: readonly number[]): boolean => new Set(ids).size === ids.length;
export const pagesAgree = ({ pages, go, rest }: DevicePages): boolean =>
  unique(pages.map(({ id }) => id)) &&
  unique(pages.flatMap(({ on }) => on.map(({ id }) => id))) &&
  [go, rest].every((named) => named === undefined || pages.some(({ id }) => id === named));

/** How what a thing shows stands: read lately, behind by some minutes, its market closed, or not read of late. */
export const DEVICE_FILL_STATES = ["live", "late", "closed", "paused"] as const;

export const DEVICE_SKIES = ["clear", "partly", "cloud", "fog", "drizzle", "rain", "pour", "sleet", "snow", "storm", "wind"] as const;
export type DeviceSky = (typeof DEVICE_SKIES)[number];
/** So many hours from now are told. */
export const DEVICE_WEATHER_HOURS = 12;
const degrees = wholeFrom(-99, 199);
const eachHour = <Schema extends z.ZodType>(schema: Schema) => z.array(schema).length(DEVICE_WEATHER_HOURS);
/** Rain or snow in an hour, in tenths of a millimetre. */
const wet = wholeFrom(0, 255);

export const DEVICE_MOVED_MESSAGE = "change and up come together";
const DevicePriceFillSchema = z
  .strictObject({
    value: shownText(12),
    /** How far it is from its last close, in tenths of a percent, with no sign, and which way. */
    change: wholeFrom(0, 32_767).optional(),
    up: z.boolean().optional(),
    /** Traded at all hours: it is never closed. */
    coin: z.boolean().optional(),
  })
  .refine(({ change, up }) => (change === undefined) === (up === undefined), DEVICE_MOVED_MESSAGE);
export type DevicePriceFill = z.infer<typeof DevicePriceFillSchema>;

export const DeviceWeatherFillSchema = z.strictObject({
  /** What comes next, as a sentence, and in a few words for where there is no room for one. */
  line: shownText(64),
  brief: shownText(24),
  /** What its degrees are in. */
  unit: z.enum(["C", "F"]),
  sky: z.enum(DEVICE_SKIES),
  /** The sun is up. */
  day: z.boolean(),
  wet,
  /** In km/h. */
  wind: wholeFrom(0, 255),
  now: degrees,
  low: degrees,
  high: degrees,
  /** Where the sun does not rise or set today, neither is said. */
  rise: minute.optional(),
  set: minute.optional(),
  /** The next hours, the first the one that is now: each by its place in every list. */
  hours: z.strictObject({
    from: wholeFrom(0, 23),
    t: eachHour(degrees),
    sky: eachHour(z.enum(DEVICE_SKIES)),
    /** Whether the sun is up, a digit for each: 1 is up. */
    day: z.string().regex(/^[01]{12}$/),
    wet: eachHour(wet),
    /** How likely it is to be wet, in hundredths. */
    chance: eachHour(wholeFrom(0, 100)),
  }),
});
export type DeviceWeatherFill = z.infer<typeof DeviceWeatherFillSchema>;

export const DEVICE_FILL_MESSAGE = "one of price and weather";
/** What the thing `id` shows, in place of what it showed, and when that was so, in seconds since 1970. */
export const DEVICE_FILL = {
  id: DevicePageIdSchema,
  at: u32,
  state: z.enum(DEVICE_FILL_STATES),
  price: DevicePriceFillSchema.optional(),
  weather: DeviceWeatherFillSchema.optional(),
} as const;
export const DeviceFillSchema = z.object(DEVICE_FILL);
export type DeviceFill = z.infer<typeof DeviceFillSchema>;
export const fillsOne = ({ price, weather }: Pick<DeviceFill, "price" | "weather">): boolean =>
  (price === undefined) !== (weather === undefined);

/** How a screen is: `dark` is one that shows nothing. */
export const DEVICE_LIGHTS = ["lit", "dimmed", "dark"] as const;
export type DeviceLight = (typeof DEVICE_LIGHTS)[number];

/**
 * What is looked at: the things in view, none on a page of the board's own, and how the screen is. It decides what is read,
 * and is kept nowhere: not in a file, a log or a report.
 */
export const DEVICE_SEEN = {
  things: z.array(DevicePageIdSchema).max(DEVICE_PAGE_HOLDS_MAX),
  light: z.enum(DEVICE_LIGHTS),
  /**
   * The rooms of the home whose own page is up, or with `reading` the chart of that as it is now: those are measured again
   * meanwhile, where their device can (`refreshedBy`). Absent, no room is looked at, or the board does not say.
   */
  home: sinceDeviceProtocol(
    OTHERS_SINCE,
    z
      .array(z.strictObject({ room: HomeNameSchema, reading: HomeToldKindSchema.optional() }))
      .min(1)
      .max(DEVICE_PAGE_HOLDS_MAX)
      .optional(),
  ),
} as const;
export const DeviceSeenSchema = z.object(DEVICE_SEEN);
export type DeviceSeen = z.infer<typeof DeviceSeenSchema>;

/** What a person did with the pages at the board. It is answered with the whole list (`pages`). */
export const DEVICE_ARRANGES = ["remove", "back", "take", "move", "swap", "new"] as const;
export type DeviceArrangeDo = (typeof DEVICE_ARRANGES)[number];
export const DEVICE_ARRANGE_MESSAGE =
  "remove names a page, back perhaps one, take a thing, move a thing and perhaps a page, swap two things, new nothing";
export const DEVICE_ARRANGE = {
  /**
   * A page removed, or put back; a thing taken off, moved to a page (to a new one, where none is named), or put in the place of another.
   * `new`: a page with nothing on it is up there, and what is asked for next has it to itself. It is the device's own until then, in no
   * list, and so for as long only as it is looked at: until the next `seen`.
   */
  do: z.enum(DEVICE_ARRANGES),
  page: DevicePageIdSchema.optional(),
  thing: DevicePageIdSchema.optional(),
  with: DevicePageIdSchema.optional(),
} as const;
export const DeviceArrangeSchema = z.object(DEVICE_ARRANGE);
export type DeviceArrange = z.infer<typeof DeviceArrangeSchema>;
/** Which of its fields each of them has: `true` it must, `false` it must not; one that is left out may. */
const ARRANGE_NAMES: Readonly<Record<DeviceArrangeDo, Partial<Record<"page" | "thing" | "with", boolean>>>> = {
  remove: { page: true, thing: false, with: false },
  back: { thing: false, with: false },
  take: { page: false, thing: true, with: false },
  move: { thing: true, with: false },
  swap: { page: false, thing: true, with: true },
  new: { page: false, thing: false, with: false },
};
export const arranges = (what: DeviceArrange): boolean =>
  Object.entries(ARRANGE_NAMES[what.do]).every(([field, has]) => (what[field as "page" | "thing" | "with"] !== undefined) === has);

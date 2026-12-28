import { TaviError, type DeviceSky } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";
import { z } from "zod";

import { askService } from "../../shared/ask-service.js";
import type { ReadSource } from "../device/reads.js";
import type { FetchLike } from "../mcp/client.js";
import { guardedFetch } from "../mcp/fetch.js";
import { zoneOf } from "./there.js";

/**
 * The weather of a place, from Open-Meteo (open-meteo.com), with no key. Its free service is for uses that are not commercial,
 * and asks that it is named where its data is shown (`WEATHER_CREDIT`). It is sent the name of a place that somebody asks about,
 * and then where that is, to about a kilometre: nothing of who asks. A forecast is kept for a while, whoever asks for it, so that
 * a device that shows it and a question about it share one.
 */

const PLACES_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const WEATHER_CREDIT = "Open-Meteo.com";
/** Under the time between a screen's readings (`EVERY_MS`), so that each is given a new one. */
const FORECAST_KEPT_MS = 10 * 60_000;
/** Its weather is worked out anew every quarter of an hour. */
const EVERY_MS = 15 * 60_000;
const KEPT_MOST = 200;
/** What is asked for: the hours that a sentence looks ahead, and the days until which it is dry. */
const HOURS = 24;
const DAYS = 7;

/** A place that has weather. `key` is where it is, to about a kilometre, and all that is needed to ask for its weather. */
export interface Place {
  readonly key: string;
  /** Short enough for a small screen, in the language it was asked in. */
  readonly title: string;
  /** With its region and country, so that whoever asked hears of another place of that name. */
  readonly name: string;
}

export interface WeatherHour {
  /** When it begins, in seconds since 1970. */
  readonly at: number;
  /** In degrees Celsius. */
  readonly t: number;
  readonly sky: DeviceSky;
  readonly day: boolean;
  /** Rain or snow in it, in millimetres, and how likely, of 100: absent where that is not known. */
  readonly wet: number;
  readonly chance?: number;
}
export interface WeatherDay {
  readonly at: number;
  readonly sky: DeviceSky;
  readonly low: number;
  readonly high: number;
  readonly chance?: number;
  /** Absent where the sun does not rise or set that day. */
  readonly rise?: number;
  readonly set?: number;
}
export interface Forecast {
  /** When it was so, in seconds since 1970, and the time zone there (`there.ts`). */
  readonly at: number;
  readonly zone: string;
  /** `wet` as much as falls in an hour, if it goes on so. */
  readonly now: Omit<WeatherHour, "at" | "chance"> & { readonly wind: number };
  /** The first is the one that is now. */
  readonly hours: readonly WeatherHour[];
  /** The first is today. */
  readonly days: readonly WeatherDay[];
}

export interface WeatherReader {
  /** The place that somebody calls so; `undefined` where none is known. */
  find(name: string, locale: Locale, signal: AbortSignal): Promise<Place | undefined>;
  forecast(key: string, signal: AbortSignal): Promise<Forecast>;
  /** What people called the place, as far as is remembered. */
  names(key: string): readonly string[];
}

/* ---------- what the sky is like ---------- */

/** The World Meteorological Organization's numbers for the weather, as Open-Meteo uses them. */
const SKY_OF: ReadonlyMap<number, DeviceSky> = new Map<number, DeviceSky>([
  ...[0, 1].map((code) => [code, "clear"] as const),
  [2, "partly"],
  [3, "cloud"],
  ...[45, 48].map((code) => [code, "fog"] as const),
  ...[51, 53, 55].map((code) => [code, "drizzle"] as const),
  ...[56, 57, 66, 67].map((code) => [code, "sleet"] as const),
  ...[61, 63, 80, 81].map((code) => [code, "rain"] as const),
  ...[65, 82].map((code) => [code, "pour"] as const),
  ...[71, 73, 75, 77, 85, 86].map((code) => [code, "snow"] as const),
  ...[95, 96, 97, 99].map((code) => [code, "storm"] as const),
]);
/** Whole trees move: a strong wind on the scale that sailors use begins here, in km/h. */
const STRONG_WIND_KMH = 39;
const DRY: ReadonlySet<DeviceSky> = new Set(["clear", "partly", "cloud"]);
export const WET: ReadonlySet<DeviceSky> = new Set(["drizzle", "rain", "pour", "sleet", "snow", "storm"]);

function skyOf(code: number, wind: number): DeviceSky {
  const sky = SKY_OF.get(code) ?? "cloud";
  return DRY.has(sky) && wind >= STRONG_WIND_KMH ? "wind" : sky;
}

/* ---------- what it answers ---------- */

const PlacesSchema = z.object({
  // With none of that name it leaves the list out.
  results: z
    .array(
      z.object({
        name: z.string().min(1),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        admin1: z.string().optional(),
        country: z.string().optional(),
      }),
    )
    .default([]),
});

/** What falls is told at the end of its hour, and all else at the beginning: the hours asked for are one more than are told of. */
const TIMES = HOURS + 1;
const numbers = (count: number) => z.array(z.number()).length(count);
/** How likely rain is, is not known for every hour. */
const chances = (count: number) => z.array(z.number().nullable()).length(count);
const ForecastSchema = z.object({
  // A day has less than fifteen hours on either side of UTC.
  utc_offset_seconds: z.number().int().min(-54_000).max(54_000),
  timezone: z.string(),
  current: z.object({
    time: z.number(),
    /** How long the rain that is told of fell, in seconds. */
    interval: z.number().positive(),
    temperature_2m: z.number(),
    weather_code: z.number(),
    is_day: z.number(),
    precipitation: z.number(),
    wind_speed_10m: z.number(),
  }),
  hourly: z.object({
    time: numbers(TIMES),
    temperature_2m: numbers(TIMES),
    weather_code: numbers(TIMES),
    is_day: numbers(TIMES),
    precipitation: numbers(TIMES),
    precipitation_probability: chances(TIMES),
    wind_speed_10m: numbers(TIMES),
  }),
  daily: z.object({
    time: numbers(DAYS),
    weather_code: numbers(DAYS),
    temperature_2m_max: numbers(DAYS),
    temperature_2m_min: numbers(DAYS),
    precipitation_probability_max: chances(DAYS),
    sunrise: numbers(DAYS),
    sunset: numbers(DAYS),
  }),
});
const ASKED = {
  current: Object.keys(ForecastSchema.shape.current.shape)
    .filter((name) => name !== "time" && name !== "interval")
    .join(","),
  hourly: Object.keys(ForecastSchema.shape.hourly.shape)
    .filter((name) => name !== "time")
    .join(","),
  daily: Object.keys(ForecastSchema.shape.daily.shape)
    .filter((name) => name !== "time")
    .join(","),
  forecast_hours: String(TIMES),
  forecast_days: String(DAYS),
  timezone: "auto",
  timeformat: "unixtime",
};

const DAY_S = 86_400;
/** Where the sun does not rise, or does not set, both are given as midnight, a whole day apart or none. */
const sunOf = (rise: number, set: number) => (set > rise && set - rise < DAY_S ? { rise, set } : {});

function forecastOf({ utc_offset_seconds: ahead, timezone, current, hourly, daily }: z.infer<typeof ForecastSchema>): Forecast {
  const each = (list: readonly number[], i: number): number => list[i] ?? 0;
  /** What falls in the hour that begins with `i` is told of at its end. Of the sky itself the hour's own beginning is told, unless that is of what fell before. */
  const codeOf = (i: number): number => {
    const [own, after] = [each(hourly.weather_code, i), each(hourly.weather_code, i + 1)];
    return [own, after].some((code) => WET.has(skyOf(code, 0))) ? after : own;
  };
  return {
    at: current.time,
    zone: zoneOf(timezone, ahead),
    now: {
      t: current.temperature_2m,
      sky: skyOf(current.weather_code, current.wind_speed_10m),
      day: current.is_day === 1,
      wet: (current.precipitation * 3_600) / current.interval,
      wind: current.wind_speed_10m,
    },
    hours: hourly.time.slice(0, HOURS).map((at, i) => ({
      at,
      t: each(hourly.temperature_2m, i),
      sky: skyOf(codeOf(i), each(hourly.wind_speed_10m, i)),
      day: each(hourly.is_day, i) === 1,
      wet: each(hourly.precipitation, i + 1),
      ...definedOnly({ chance: hourly.precipitation_probability[i + 1] ?? undefined }),
    })),
    days: daily.time.map((at, i) => ({
      at,
      sky: skyOf(each(daily.weather_code, i), 0),
      low: each(daily.temperature_2m_min, i),
      high: each(daily.temperature_2m_max, i),
      ...definedOnly({ chance: daily.precipitation_probability_max[i] ?? undefined }),
      ...sunOf(each(daily.sunrise, i), each(daily.sunset, i)),
    })),
  };
}

/* ---------- places ---------- */

const TITLE_MAX = 16;
const NAME_MAX = 80;
const plain = (name: string): string =>
  name
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
/** A name as a small screen has room for it: whole words of it, as far as they go. */
export function placeTitle(name: string): string {
  const said = plain(name);
  const letters = [...said];
  if (letters.length <= TITLE_MAX) return said;
  const cut = letters.slice(0, TITLE_MAX + 1).join("");
  const words = cut.slice(0, cut.lastIndexOf(" ")).trim();
  return words === "" ? letters.slice(0, TITLE_MAX).join("") : words;
}

const KEY = /^(-?\d{1,2}\.\d{2}),(-?\d{1,3}\.\d{2})$/;

export function openMeteoReader(options: { readonly now: () => string; readonly fetch?: FetchLike }): WeatherReader {
  const fetch = options.fetch ?? guardedFetch({ lan: false });
  const places = new Map<string, Place>();
  const forecasts = new Map<string, { readonly readAt: number; readonly forecast: Forecast }>();
  const nowMs = (): number => Date.parse(options.now());

  const ask = async <T>(url: string, parameters: Readonly<Record<string, string>>, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> =>
    await askService({ name: "Open-Meteo", fetch }, `${url}?${new URLSearchParams(parameters).toString()}`, schema, signal);

  return {
    async find(name, locale, signal) {
      const asked = `${locale} ${name.trim().toLowerCase()}`;
      const known = places.get(asked);
      if (known !== undefined) return known;
      const {
        results: [first],
      } = await ask(PLACES_URL, { name: name.trim(), count: "1", language: locale, format: "json" }, PlacesSchema, signal);
      if (first === undefined) return undefined;
      const found: Place = {
        // No nought with a sign: the same place has one key.
        key: [first.latitude, first.longitude].map((degrees) => (Math.round(degrees * 100) / 100 + 0).toFixed(2)).join(","),
        title: placeTitle(first.name) || placeTitle(name),
        name: [first.name, first.admin1, first.country]
          .map((part) => [...plain(part ?? "")].slice(0, NAME_MAX).join(""))
          .filter((part, i, all) => part !== "" && all.indexOf(part) === i)
          .join(", "),
      };
      if (places.size >= KEPT_MOST) places.clear();
      places.set(asked, found);
      return found;
    },
    async forecast(key, signal) {
      const kept = forecasts.get(key);
      if (kept !== undefined && nowMs() - kept.readAt < FORECAST_KEPT_MS) return kept.forecast;
      const [, latitude, longitude] = KEY.exec(key) ?? [];
      if (latitude === undefined || longitude === undefined) throw new TaviError("INVALID_INPUT", "no place is there");
      const forecast = forecastOf(await ask(FORECAST_URL, { latitude, longitude, ...ASKED }, ForecastSchema, signal));
      if (forecasts.size >= KEPT_MOST) forecasts.clear();
      forecasts.set(key, { readAt: nowMs(), forecast });
      return forecast;
    },
    names: (key) => [...places].filter(([, place]) => place.key === key).map(([asked]) => asked.slice(asked.indexOf(" ") + 1)),
  };
}

/** The weather as a screen shows it, read for as long as one does (`device/reads.ts`). */
export const weatherSource = (weather: Pick<WeatherReader, "forecast">, key: string): ReadSource<Forecast> => ({
  key: `weather ${key}`,
  kind: "weather",
  everyMs: { lit: EVERY_MS, dimmed: EVERY_MS },
  read: async (signal) => await weather.forecast(key, signal),
});

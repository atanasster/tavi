import { DeviceWeatherFillSchema } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { saysFahrenheit } from "../../src/features/weather/degrees.js";
import { openMeteoReader, placeTitle, weatherSource, type Forecast } from "../../src/features/weather/open-meteo.js";
import { weatherFill, weatherPages } from "../../src/features/weather/shown.js";
import { calendarDay } from "../../src/features/weather/there.js";
import { weatherWords } from "../../src/features/weather/words.js";

/** Monday, 28 December 2026, 14:15 in Sofia, two hours ahead. */
const HOUR = 1_798_459_200;
const NOW = HOUR + 900;
const signal = AbortSignal.timeout(5_000);

const times = (count: number, step: number, from: number) => Array.from({ length: count }, (_, i) => from + i * step);
const falls = (code: number): boolean => code >= 51;
/**
 * An answer as Open-Meteo gives one. `codes`: what each hour from now is like, the rest as the last; `week`: the days, the same way.
 * What falls in an hour is told of at its end, and all else as it begins.
 */
function answered({
  codes = [3],
  week = [3],
  wind = 10,
  sun = [27_000, 60_000],
  at = NOW,
  ahead = 7_200,
  zone = "Europe/Sofia",
  t = 4.6,
}: {
  codes?: number[];
  week?: number[];
  wind?: number;
  sun?: [number, number];
  at?: number;
  ahead?: number;
  zone?: string;
  t?: number;
} = {}) {
  const upTo = (list: number[], count: number) => Array.from({ length: count }, (_, i) => list[i] ?? list.at(-1) ?? 0);
  const hour = at - ((at + ahead) % 3_600);
  const midnight = at - ((at + ahead) % 86_400);
  const skies = upTo(codes, 24);
  const code = (i: number): number => {
    const [before, own] = [skies[i - 1] ?? 3, skies[i] ?? 3];
    return falls(before) ? before : falls(own) ? 3 : own;
  };
  return {
    latitude: 42.7,
    longitude: 23.3,
    utc_offset_seconds: ahead,
    timezone: zone,
    current: {
      time: at,
      interval: 900,
      temperature_2m: t,
      weather_code: codes[0],
      is_day: 1,
      precipitation: 0.26,
      wind_speed_10m: wind,
    },
    hourly: {
      time: times(25, 3_600, hour),
      temperature_2m: upTo([4.4, -0.6], 25),
      weather_code: times(25, 1, 0).map(code),
      is_day: upTo([1, 1, 1, 0], 25),
      precipitation: upTo([7, 0.2, 40], 25),
      precipitation_probability: [90, null, ...upTo([80], 23)],
      wind_speed_10m: upTo([wind], 25),
    },
    daily: {
      time: times(7, 86_400, midnight),
      weather_code: upTo(week, 7),
      temperature_2m_max: upTo([4.1], 7),
      temperature_2m_min: upTo([-3.6], 7),
      precipitation_probability_max: upTo([60], 7),
      sunrise: times(7, 86_400, midnight + sun[0]),
      sunset: times(7, 86_400, midnight + sun[1]),
    },
  };
}

function setUp(body: unknown = answered(), status = 200) {
  const at = { now: NOW * 1_000 };
  const asked: URL[] = [];
  const reader = openMeteoReader({
    now: () => new Date(at.now).toISOString(),
    fetch: (async (url: string) => {
      asked.push(new URL(url));
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    }) as never,
  });
  return { at, asked, reader };
}
const forecast = async (body = answered()): Promise<Forecast> => await setUp(body).reader.forecast("42.70,23.32", signal);

describe("a place", () => {
  const sofia = { results: [{ name: "София", latitude: 42.697_51, longitude: 23.324_15, admin1: "София", country: "България" }] };

  it("is found by the name somebody uses, asked for once, and is where it is to about a kilometre", async () => {
    const { reader, asked } = setUp(sofia);
    expect(await reader.find("  София ", "bg", signal)).toEqual({ key: "42.70,23.32", title: "София", name: "София, България" });
    await reader.find("софия", "bg", signal);
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(asked[0]?.searchParams ?? [])).toEqual({ name: "София", count: "1", language: "bg", format: "json" });
    expect(reader.names("42.70,23.32")).toEqual(["софия"]);
    expect(reader.names("1.00,1.00")).toEqual([]);
    // Which of several is meant is for the service to say, which takes a country or a state after a comma.
    await reader.find("Paris, Texas", "en", signal);
    expect(asked.at(-1)?.searchParams.get("name")).toBe("Paris, Texas");
  });

  it("is none where nothing is called so", async () => {
    expect(await setUp({ generationtime_ms: 0.4 }).reader.find("Qzxqzx", "en", signal)).toBeUndefined();
  });

  it("has a key also on the equator and the meridian of Greenwich", async () => {
    const { reader } = setUp({ results: [{ name: "Null Island", latitude: -0.001, longitude: 0.002 }] });
    expect((await reader.find("Null Island", "en", signal))?.key).toBe("0.00,0.00");
  });

  it("has a name with nothing in it but its words, and no more of them than are read", async () => {
    const { reader } = setUp({ results: [{ name: "San\nMarino", latitude: 1, longitude: 2, admin1: "x".repeat(500), country: "\u200b" }] });
    expect((await reader.find("San Marino", "en", signal))?.name).toBe(`San Marino, ${"x".repeat(80)}`);
  });

  it("has a title that a small screen has room for", () => {
    expect(placeTitle("Veliko Tarnovo")).toBe("Veliko Tarnovo");
    expect(placeTitle("Santa Cruz de la Sierra")).toBe("Santa Cruz de la");
    expect(placeTitle("Llanfairpwllgwyngyll")).toBe("Llanfairpwllgwyn");
    expect(placeTitle("San\nMarino")).toBe("San Marino");
  });
});

describe("a forecast", () => {
  it("is asked for with where the place is, and nothing else of anybody", async () => {
    const { reader, asked, at } = setUp();
    await reader.forecast("42.70,23.32", signal);
    expect([...(asked[0]?.searchParams.keys() ?? [])].sort()).toEqual(
      ["current", "daily", "forecast_days", "forecast_hours", "hourly", "latitude", "longitude", "timeformat", "timezone"].sort(),
    );
    at.now += 9 * 60_000;
    await reader.forecast("42.70,23.32", signal);
    expect(asked).toHaveLength(1);
    at.now += 2 * 60_000;
    await reader.forecast("42.70,23.32", signal);
    expect(asked).toHaveLength(2);
  });

  it("is refused where it is not one that is known here", async () => {
    await expect(setUp({ hourly: {} }).reader.forecast("42.70,23.32", signal)).rejects.toThrow("not one Tavi reads");
    await expect(setUp("<html>").reader.forecast("42.70,23.32", signal)).rejects.toThrow("without JSON");
    await expect(setUp({}, 429).reader.forecast("42.70,23.32", signal)).rejects.toThrow("too often");
    await expect(setUp({}, 500).reader.forecast("42.70,23.32", signal)).rejects.toThrow("HTTP 500");
    await expect(setUp().reader.forecast("over there", signal)).rejects.toThrow("no place");
  });
});

describe("on a screen", () => {
  it("is what the link takes, in the hours of the place", async () => {
    const shown = weatherFill(await forecast(), { locale: "en", fahrenheit: false });
    expect(DeviceWeatherFillSchema.parse(shown)).toEqual(shown);
    // It is warmer now than was foreseen, and more rain falls than there is a number for.
    expect(shown).toMatchObject({ unit: "C", now: 5, low: -4, high: 5, sky: "cloud", day: true, wet: 10, wind: 10, rise: 450, set: 1_000 });
    expect(shown?.hours).toMatchObject({ from: 14, day: "111000000000" });
    expect(shown?.hours.t.slice(0, 2)).toEqual([4, -1]);
    expect(shown?.hours.wet.slice(0, 2)).toEqual([2, 255]);
    expect(shown?.hours.chance.slice(0, 2)).toEqual([0, 80]);
  });

  it("is in Fahrenheit for who speaks English with a clock of the United States", async () => {
    const all = (zones: readonly string[]) => zones.map((zone) => saysFahrenheit("en", zone));
    expect(all(["Europe/Sofia", "America/Toronto", "Nowhere/Else"])).toEqual([false, false, false]);
    // By any of its names.
    expect(all(["America/Chicago", "America/Indiana/Indianapolis", "America/Kentucky/Louisville", "US/Pacific"])).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(saysFahrenheit("bg", "America/Chicago")).toBe(false);
    expect(weatherFill(await forecast(), { locale: "en", fahrenheit: true })).toMatchObject({ unit: "F", now: 40, low: 26, high: 40 });
  });

  it("has no rise or set where the sun does neither", async () => {
    for (const sun of [
      [0, 0],
      [0, 86_400],
    ] as [number, number][]) {
      const shown = weatherFill(await forecast(answered({ sun })), { locale: "en", fahrenheit: false });
      expect(shown).not.toHaveProperty("rise");
      expect(shown).not.toHaveProperty("set");
    }
  });

  it("is never warmer or colder than the day it is in", async () => {
    const person = { locale: "en", fahrenheit: false } as const;
    expect(weatherFill(await forecast(answered({ t: -9 })), person)).toMatchObject({ now: -9, low: -9, high: 4 });
  });

  it("is read four times an hour, on a lit screen and a dimmed one", () => {
    const { everyMs } = weatherSource({ forecast: async () => await forecast() }, "42.70,23.32");
    expect(everyMs).toEqual({ lit: 900_000, dimmed: 900_000 });
  });

  it("waits for whom it is told to, and leaves to its age whether it is old", async () => {
    const page = weatherPages({ forecast: async () => await forecast(), names: () => [] });
    const value = await forecast();
    const person = { locale: "en", fahrenheit: false } as const;
    expect(page.fill({ value, missed: 0 }, undefined)).toBeUndefined();
    expect(page.fill({ missed: 1 }, person)).toBeUndefined();
    expect(page.fill({ value, missed: 3 }, person)).toMatchObject({ at: NOW, state: "live" });
  });
});

describe("what comes next, in words", () => {
  const says = async (locale: "en" | "bg", what: Parameters<typeof answered>[0]) => {
    const { line, brief } = weatherWords(await forecast(answered(what)), locale);
    return [line, brief];
  };

  it("is the first thing to know of, and when", async () => {
    expect(await says("en", { codes: [3, 61, 61, 65, 3] })).toEqual(["Rain from 15:00 until 18:00", "Rain at 15:00"]);
    expect(await says("bg", { codes: [3, 61, 61, 65, 3] })).toEqual(["Дъжд от 15:00 до 18:00", "Дъжд в 15:00"]);
    expect(await says("en", { codes: [73, 73, 3] })).toEqual(["Snow until 16:00", "Snow until 16:00"]);
    expect(await says("en", { codes: [45, 45, 0] })).toEqual(["Fog until 16:00", "Fog until 16:00"]);
    expect(await says("en", { codes: [51, 53, 3] })).toEqual(["Light rain until 16:00", "Light rain until 16:00"]);
    expect(await says("en", { codes: [3, 3, 61] })).toEqual(["Rain from 16:00", "Rain at 16:00"]);
    expect(await says("bg", { codes: [61] })).toEqual(["Дъжд през следващото денонощие", "Дъжд"]);
    expect(await says("en", { wind: 50 })).toEqual(["Strong wind for the next 24 hours", "Strong wind"]);
  });

  it("is one spell with a pause of an hour in it, and a storm however short", async () => {
    expect(await says("en", { codes: [61, 3, 61, 3] })).toEqual(["Rain until 17:00", "Rain until 17:00"]);
    expect(await says("en", { codes: [51, 3, 51, 3] })).toEqual(["Light rain until 17:00", "Light rain until 17:00"]);
    // With its own hours, and not those of the rain around it.
    expect(await says("en", { codes: [61, 95, 61, 3] })).toEqual(["Storm from 15:00 until 16:00", "Storm at 15:00"]);
    expect(await says("en", { codes: [95, 61, 95, 61, 3] })).toEqual(["Storm until 17:00", "Storm until 17:00"]);
    expect(await says("en", { codes: [73, 61, 61, 3] })).toEqual(["Rain until 17:00", "Rain until 17:00"]);
    expect(await says("en", { codes: [66, 66, 61, 3] })).toEqual(["Sleet until 17:00", "Sleet until 17:00"]);
  });

  it("is the rain or the storm, and not the wind or the fog it comes in", async () => {
    expect(await says("en", { wind: 50, codes: [3, 3, 95, 3] })).toEqual(["Storm from 16:00 until 17:00", "Storm at 16:00"]);
    expect(await says("en", { codes: [45, 45, 45, 61, 3] })).toEqual(["Rain from 17:00 until 18:00", "Rain at 17:00"]);
    // A strong wind begins at 39 km/h.
    expect(await says("en", { wind: 38 })).toEqual(["No rain this week", "No rain today"]);
    expect(await says("en", { wind: 39 })).toEqual(["Strong wind for the next 24 hours", "Strong wind"]);
  });

  it("is of tomorrow where the hour alone would read as past, and is short enough for a screen", async () => {
    const at = (hour: number) => ({ codes: [...Array.from({ length: hour - 14 }, () => 3), 61, 61, 3] });
    expect(await says("en", at(24 + 1))).toEqual(["Rain from 01:00 until 03:00", "Rain at 01:00"]);
    expect(await says("en", at(24 + 10))).toEqual(["Rain tomorrow from 10:00 until 12:00", "Rain tomorrow"]);
    expect(await says("bg", at(24 + 10))).toEqual(["Дъжд утре от 10:00 до 12:00", "Дъжд утре"]);
    expect(await says("en", at(24 + 13))).toEqual(["Rain tomorrow from 13:00", "Rain tomorrow"]);
  });

  it("is by the clocks there, also where they are changed or stand between two hours", async () => {
    const zone = { ahead: 19_800, zone: "Asia/Kolkata" };
    expect(await says("en", { ...zone, codes: [3, 61, 3] })).toEqual(["Rain from 18:00 until 19:00", "Rain at 18:00"]);
    // One that this computer does not know by its name.
    expect(await says("en", { ahead: 19_800, zone: "Nowhere/Else", codes: [3, 61, 3] })).toEqual([
      "Rain from 18:00 until 19:00",
      "Rain at 18:00",
    ]);
    // In the night to 28 March 2027 it is three in Sofia, and an hour later five.
    const night = Date.parse("2027-03-27T22:00:00Z") / 1_000;
    expect(await says("en", { at: night, codes: [3, 3, 3, 3, 3, 3, 3, 61, 3] })).toEqual(["Rain from 08:00 until 09:00", "Rain at 08:00"]);
    const week = await forecast(answered({ at: night }));
    expect(week.days.map(({ at }) => calendarDay(week.zone, at)).slice(0, 3)).toEqual(["2027-03-28", "2027-03-29", "2027-03-30"]);
  });

  it("does not say that it never rained, where it did this morning", async () => {
    expect(await says("en", { week: [61, 3] })).toEqual(["No more rain this week", "No more rain today"]);
    expect(await says("bg", { week: [61, 3] })).toEqual(["Без повече дъжд тази седмица", "Без повече дъжд днес"]);
    expect(await says("en", { week: [73, 3, 61] })).toEqual(["No rain until Wednesday", "No more snow today"]);
    expect(await says("en", { at: NOW + 5 * 3_600, week: [61, 3] })).toEqual(["No more rain this week", "No rain tonight"]);
  });

  it("is until which day it is dry, where nothing comes", async () => {
    expect(await says("en", { week: [3, 3, 3, 3, 61] })).toEqual(["No rain until Friday", "No rain today"]);
    expect(await says("bg", { week: [3, 3, 3, 3, 61] })).toEqual(["Без дъжд до петък", "Днес без дъжд"]);
    expect(await says("en", { week: [3, 61] })).toEqual(["No rain until tomorrow", "No rain today"]);
    expect(await says("bg", { week: [3, 3, 73] })).toEqual(["Без сняг до сряда", "Днес без дъжд"]);
    expect(await says("en", {})).toEqual(["No rain this week", "No rain today"]);
  });
});

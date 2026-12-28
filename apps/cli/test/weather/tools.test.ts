import type { InvocationContext } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import type { Forecast } from "../../src/features/weather/open-meteo.js";
import { registerWeatherTools } from "../../src/features/weather/tools.js";

/** What `weather.forecast` answers, and what it does with the screen it is asked from. */

const context = { workspaceId: "default", principalId: "operator", runId: "desk" } as InvocationContext;
const HOUR = 1_798_459_200;
const FORECAST: Forecast = {
  at: HOUR,
  zone: "Australia/Sydney",
  now: { t: 4.6, sky: "cloud", day: true, wet: 0, wind: 9.7 },
  hours: Array.from({ length: 24 }, (_, i) => ({
    at: HOUR + i * 3_600,
    t: 4,
    sky: "cloud",
    day: true,
    wet: 0,
    ...(i === 0 ? {} : { chance: 7.6 }),
  })),
  // Its midnights are of the day before by UTC.
  days: Array.from({ length: 7 }, (_, i) => ({
    at: HOUR + 3_600 + i * 86_400,
    sky: "cloud",
    low: -3.6,
    high: 4.1,
    ...(i === 0 ? { chance: 12 } : {}),
  })),
};

function asked({ pages, fahrenheit = false }: { readonly pages?: number; readonly fahrenheit?: boolean } = {}) {
  const did: string[] = [];
  const registry = new ToolRegistry();
  registerWeatherTools(registry, {
    weather: {
      find: async (name, locale) => (name === "Nowhere" ? undefined : { key: "42.70,23.32", title: name, name: `${name}, ${locale}` }),
      forecast: async (key) => {
        did.push(`read ${key}`);
        return FORECAST;
      },
      names: () => [],
    },
    pages: {
      ask: async (_context, { kind, key, title }) => {
        did.push(`page ${kind} ${key} ${title}`);
        return pages === undefined ? undefined : { page: "added" };
      },
      remove: async (_context, { kind, key }) => {
        did.push(`remove ${kind} ${key ?? "all"}`);
        return pages;
      },
    },
    personOf: async () => ({ locale: "en", fahrenheit }),
  });
  const forecast = async (input: Record<string, string>) =>
    (await registry.get("weather.forecast")?.handler({ input, context, signal: new AbortController().signal } as never)) as Record<
      string,
      unknown
    >;
  return { did, forecast };
}

describe("the weather that is asked for", () => {
  it("is answered with where it is from, and has a page on a device that has pages", async () => {
    const { did, forecast } = asked({ pages: 0 });
    const answer = await forecast({ place: "Sofia" });
    expect(answer).toMatchObject({
      place: "Sofia, en",
      degreesIn: "Celsius",
      now: { degrees: 5, sky: "cloud", windKmh: 10 },
      next: "No rain this week",
      source: "Open-Meteo.com",
      timeThere: "2026-12-28 23:00",
      onScreen: { page: "added" },
    });
    // The day it is there, and not here.
    expect((answer["days"] as unknown[])[0]).toEqual({ day: "2026-12-29", sky: "cloud", low: -4, high: 4, chanceOfRainOrSnowPercent: 12 });
    expect(answer["days"]).toHaveLength(7);
    // How likely rain is, is not said to be nought where nobody knows it.
    expect((answer["days"] as unknown[])[1]).toEqual({ day: "2026-12-30", sky: "cloud", low: -4, high: 4 });
    expect((answer["hours"] as unknown[]).slice(0, 2)).toEqual([
      { from: "23:00", degrees: 4, sky: "cloud" },
      { from: "00:00", degrees: 4, sky: "cloud", chanceOfRainOrSnowPercent: 8 },
    ]);
    expect(did).toEqual(["read 42.70,23.32", "page weather 42.70,23.32 Sofia"]);
    expect(await asked().forecast({ place: "Sofia" })).not.toHaveProperty("onScreen");
    expect(await asked({ fahrenheit: true }).forecast({ place: "Sofia" })).toMatchObject({ degreesIn: "Fahrenheit", now: { degrees: 40 } });
  });

  it("is taken off the screen without being read", async () => {
    const { did, forecast } = asked({ pages: 1 });
    expect(await forecast({ place: "Sofia", show: "stop" })).toEqual({ stopped: 1 });
    expect(did).toEqual(["remove weather 42.70,23.32"]);
    expect(await asked().forecast({ place: "Sofia", show: "stop" })).toEqual({ stopped: 0 });
  });

  it("is none of a place that nobody knows", async () => {
    await expect(asked().forecast({ place: "Nowhere" })).rejects.toThrow('no town or city called "Nowhere"');
    await expect(asked().forecast({ place: "X" })).rejects.toThrow("place");
  });
});

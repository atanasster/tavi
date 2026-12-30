import { TaviError, zodIssues, type InvocationContext } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import type { PagePerson, PagesOwner } from "../device/pages.js";
import { WEATHER_CREDIT, type WeatherReader } from "./open-meteo.js";
import { degreesFor } from "./shown.js";
import { calendarDay, there } from "./there.js";
import { weatherWords } from "./words.js";

/** The weather tool's id. */
export const WEATHER_TOOL_ID = "weather.forecast";

const InputSchema = z.strictObject({
  place: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .describe(
      'The town or city, as the person said it, and its country or state after a comma where there are several: "Sofia", "Paris, Texas"',
    ),
  show: z.enum(["once", "stop"]).optional().describe('"stop": take it off this device\'s screen; left out, answer'),
});

export interface WeatherToolDependencies {
  readonly weather: WeatherReader;
  readonly pages: Pick<PagesOwner, "ask" | "remove">;
  /** The language and the degrees of whoever asks. */
  readonly personOf: (context: InvocationContext) => Promise<PagePerson>;
}

/** `weather.forecast`: the weather of a place now, today and for a week, in one step, and a page of it on a device that has pages. */
export function registerWeatherTools(registry: ToolRegistry, deps: WeatherToolDependencies): void {
  registry.register({
    id: WEATHER_TOOL_ID,
    sink: "search",
    version: "1.0.0",
    description:
      "The weather of a town or city: now, each of the next 24 hours, and each day for a week, by the clocks there. On a device with a screen for it, it also stays there as a page. Use it for any question about the weather, before a web search. With no place said and none known, ask which.",
    compact: {
      description:
        "The weather of a town: now, the next 24 hours and each day of a week. Use it before a web search. With no place said and none known, ask which.",
      fields: { place: 'As the person said it, with its country or state where there are several: "Paris, Texas"' },
    },
    effect: "read-only",
    annotations: { openWorld: true },
    untrustedOutput: true,
    outputSource: "search",
    voiceFiller: "checking",
    requiredPermissions: ["tools.invoke"],
    inputSchema: InputSchema,
    handler: async ({ input, context, signal }) => {
      if (signal.aborted) throw new TaviError("CANCELLED", `${WEATHER_TOOL_ID} was cancelled`);
      const parsed = InputSchema.safeParse(input);
      if (!parsed.success) throw new TaviError("INVALID_INPUT", `${WEATHER_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      return await foretold(deps, parsed.data, context, signal);
    },
  });
}

async function foretold(
  deps: WeatherToolDependencies,
  input: z.infer<typeof InputSchema>,
  context: InvocationContext,
  signal: AbortSignal,
) {
  const person = await deps.personOf(context);
  const place = await deps.weather.find(input.place, person.locale, signal);
  if (place === undefined)
    throw new TaviError(
      "NOT_FOUND",
      `no town or city called "${input.place}" is known; it may be found by its name alone, or with its country or state in English after a comma`,
    );
  if (input.show === "stop") return { stopped: (await deps.pages.remove(context, { kind: "weather", key: place.key })) ?? 0 };
  const forecast = await deps.weather.forecast(place.key, signal);
  const onScreen = await deps.pages.ask(context, { kind: "weather", key: place.key, title: place.title }, forecast);
  const degrees = (celsius: number): number => degreesFor(celsius, person);
  const { zone } = forecast;
  const now = there(zone, forecast.at);
  const chanceOf = (chance: number | undefined) =>
    definedOnly({ chanceOfRainOrSnowPercent: chance === undefined ? undefined : Math.round(chance) });
  return {
    place: place.name,
    timeThere: `${now.day} ${now.time}`,
    degreesIn: person.fahrenheit ? "Fahrenheit" : "Celsius",
    now: { degrees: degrees(forecast.now.t), sky: forecast.now.sky, windKmh: Math.round(forecast.now.wind) },
    next: weatherWords(forecast, person.locale).line,
    hours: forecast.hours.map(({ at, t, sky, chance }) => ({ from: there(zone, at).time, degrees: degrees(t), sky, ...chanceOf(chance) })),
    days: forecast.days.map(({ at, sky, low, high, chance }) => ({
      day: calendarDay(zone, at),
      sky,
      low: degrees(low),
      high: degrees(high),
      ...chanceOf(chance),
    })),
    source: WEATHER_CREDIT,
    ...(onScreen === undefined ? {} : { onScreen }),
  };
}

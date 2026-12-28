import { DEVICE_WEATHER_HOURS, type DeviceWeatherFill } from "@tavi/contracts";

import type { PageKind, PagePerson } from "../device/pages.js";
import { weatherSource, type Forecast, type WeatherReader } from "./open-meteo.js";
import { there } from "./there.js";
import { weatherWords } from "./words.js";

/** How the weather stands on a screen, as a page of its own there (`device/pages.ts`). */

const within = (least: number, value: number, most: number): number => Math.min(most, Math.max(least, Math.round(value)));
/** Degrees Celsius in the person's own, as they are said. */
export const degreesFor = (celsius: number, { fahrenheit }: Pick<PagePerson, "fahrenheit">): number =>
  within(-99, fahrenheit ? (celsius * 9) / 5 + 32 : celsius, 199);
const tenths = (millimetres: number): number => within(0, millimetres * 10, 255);

export function weatherFill(forecast: Forecast, person: PagePerson): DeviceWeatherFill | undefined {
  const { now, zone } = forecast;
  const hours = forecast.hours.slice(0, DEVICE_WEATHER_HOURS);
  const [today] = forecast.days;
  const [first] = hours;
  if (today === undefined || first === undefined || hours.length < DEVICE_WEATHER_HOURS) return undefined;
  const degrees = (celsius: number): number => degreesFor(celsius, person);
  const minute = (at: number): number => there(zone, at).minute;
  return {
    ...weatherWords(forecast, person.locale),
    unit: person.fahrenheit ? "F" : "C",
    sky: now.sky,
    day: now.day,
    wet: tenths(now.wet),
    wind: within(0, now.wind, 255),
    now: degrees(now.t),
    // What was measured since may be beyond what was foreseen for the day.
    low: degrees(Math.min(today.low, now.t)),
    high: degrees(Math.max(today.high, now.t)),
    ...(today.rise === undefined || today.set === undefined ? {} : { rise: minute(today.rise), set: minute(today.set) }),
    hours: {
      from: there(zone, first.at).hour,
      t: hours.map(({ t }) => degrees(t)),
      sky: hours.map(({ sky }) => sky),
      day: hours.map(({ day }) => (day ? "1" : "0")).join(""),
      wet: hours.map(({ wet }) => tenths(wet)),
      chance: hours.map(({ chance }) => within(0, chance ?? 0, 100)),
    },
  };
}

export const weatherPages = (weather: Pick<WeatherReader, "forecast" | "names">): PageKind<Forecast> => ({
  source: ({ key }) => weatherSource(weather, key),
  names: (key) => weather.names(key),
  fill: ({ value }, person) => {
    const shows = value === undefined || person === undefined ? undefined : weatherFill(value, person);
    if (value === undefined || shows === undefined) return undefined;
    // How old it may be before it is said so is by its age, and not by how often it was tried again (`pages.ts`).
    return { at: value.at, state: "live", weather: shows };
  },
});

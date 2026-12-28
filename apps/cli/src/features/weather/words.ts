import type { DeviceSky } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";

import { WET, type Forecast } from "./open-meteo.js";
import { calendarDay, there } from "./there.js";

/** What comes next, in words: as a sentence, and as a few words where there is no room for one. No model writes it. */

type Comes = "rain" | "lightRain" | "snow" | "sleet" | "storm" | "fog" | "wind";
/** Until this hour the next day is still the night before it, to who asks in the evening. */
const MORNING = 6;
const EVENING = 18;

/** What somebody would want to know of beforehand: all that is wet is one spell, however hard it falls. */
const spellOf = (sky: DeviceSky): "wet" | "fog" | "wind" | undefined =>
  WET.has(sky) ? "wet" : sky === "fog" || sky === "wind" ? sky : undefined;

function nameOf(spell: readonly DeviceSky[]): Comes {
  const [first] = spell;
  if (first === "fog" || first === "wind" || first === "storm") return first;
  const count = (...of: DeviceSky[]): number => spell.filter((sky) => of.includes(sky)).length;
  const rain = count("drizzle", "rain", "pour");
  const [snow, sleet] = [count("snow"), count("sleet")];
  if (snow >= rain && snow >= sleet) return "snow";
  if (sleet > rain) return "sleet";
  return count("drizzle") === rain ? "lightRain" : "rain";
}

/** The first spell to know of, as the places in `skies` where it begins and is over. One hour with nothing in it is a pause and not its end. */
function nextSpell(skies: readonly DeviceSky[]): readonly [start: number, end: number] | undefined {
  // Rain matters more than the wind or the fog before it.
  const wet = skies.findIndex((sky) => WET.has(sky));
  const start = wet >= 0 ? wet : skies.findIndex((sky) => spellOf(sky) !== undefined);
  const first = skies[start];
  if (first === undefined) return undefined;
  const during = (from: number, is: (sky: DeviceSky) => boolean, pauses: (sky: DeviceSky) => boolean): number => {
    const at = (i: number, so: (sky: DeviceSky) => boolean): boolean => {
      const sky = skies[i];
      return sky !== undefined && so(sky);
    };
    let end = from + 1;
    while (at(end, is) || (at(end, pauses) && at(end + 1, is))) end += 1;
    return end;
  };
  const kind = spellOf(first);
  const end = during(
    start,
    (sky) => spellOf(sky) === kind,
    (sky) => spellOf(sky) === undefined,
  );
  // A storm in it is what to know of, however short: with its own hours, and not those of the rain around it.
  const storm = skies.slice(start, end).indexOf("storm");
  if (storm < 0) return [start, end];
  const from = start + storm;
  return [
    from,
    during(
      from,
      (sky) => sky === "storm",
      () => true,
    ),
  ];
}

export function weatherWords(forecast: Forecast, locale: Locale): { readonly line: string; readonly brief: string } {
  const t = coreIn(locale);
  const { at, hours, days, zone } = forecast;
  const now = there(zone, at);
  const spell = nextSpell(hours.map(({ sky }) => sky));
  if (spell !== undefined) {
    const [start, end] = spell;
    const begins = there(zone, hours[start]?.at ?? at);
    const over = hours[end];
    const named = t(`weather.${nameOf(hours.slice(start, end).map(({ sky }) => sky))}`);
    // An hour that is earlier than now by the clock reads as past, unless it says which day it is of.
    const tomorrow = begins.day !== now.day && begins.hour >= MORNING;
    const what = tomorrow ? t("weather.whatTomorrow", { what: named }) : named;
    const from = begins.time;
    if (start === 0 && over === undefined) return { line: t("weather.goesOn", { what }), brief: what };
    const brief = tomorrow ? what : t("weather.at", { what, from });
    if (over === undefined) return { line: t("weather.from", { what, from }), brief };
    const until = there(zone, over.at).time;
    if (start === 0) {
      const line = t("weather.until", { what, until });
      return { line, brief: line };
    }
    return { line: t("weather.fromUntil", { what, from, until }), brief };
  }
  // It may have been wet this morning, and is over.
  const was = days[0] === undefined || !WET.has(days[0].sky) ? undefined : days[0].sky;
  const dry = now.hour >= EVENING ? "dryTonight" : was === undefined ? "dryToday" : was === "snow" ? "noMoreSnow" : "noMoreRain";
  const brief = t(`weather.${dry}`);
  const next = days.findIndex(({ sky }, i) => i > 0 && WET.has(sky));
  const day = days[next];
  if (day === undefined) return { line: t(was === undefined ? "weather.dryWeek" : "weather.noMoreThisWeek"), brief };
  const named =
    next === 1
      ? t("weather.tomorrow")
      : new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(calendarDay(zone, day.at)));
  return { line: t(day.sky === "snow" ? "weather.noSnowUntil" : "weather.dryUntil", { day: named }), brief };
}

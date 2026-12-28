import type { Locale } from "@tavi/contracts/i18n";

/** In the standard since 2024, and not yet in TypeScript's own description of it. */
type WithTimeZones = Intl.Locale & { getTimeZones?: () => string[] | undefined };

/** The time zones of the United States, where degrees are Fahrenheit. */
const FAHRENHEIT_ZONES: ReadonlySet<string> = new Set((new Intl.Locale("en-US") as WithTimeZones).getTimeZones?.());

/** The name that the list above has for a zone, which has others: "US/Pacific". */
function listed(zone: string): string {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return zone;
  }
}

/** Nobody is asked for their degrees: who speaks English with a clock of the United States has these, and whoever speaks another language there has theirs. */
export const saysFahrenheit = (locale: Locale, zone: string): boolean => locale === "en" && FAHRENHEIT_ZONES.has(listed(zone));

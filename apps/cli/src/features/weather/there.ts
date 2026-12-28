/** The clocks and the calendar of a place, which may be neither those of who asks nor those of this computer. */

/** How far the clocks there are ahead of UTC, as a time zone that has no name: "+05:30". */
function unnamed(ahead: number): string {
  const minutes = Math.round(Math.abs(ahead) / 60);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${ahead < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** The time zone a service names, or one without a name where this computer does not know it. */
export function zoneOf(name: string, ahead: number): string {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return unnamed(ahead);
  }
}

export interface There {
  /** "2026-12-28". */
  readonly day: string;
  /** "14:15". */
  readonly time: string;
  readonly hour: number;
  /** Since midnight by the clock. */
  readonly minute: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** What the clocks and the calendar in `zone` say at `at`, in seconds since 1970; a day on which they are changed has its own. */
export function there(zone: string, at: number): There {
  let format = formats.get(zone);
  if (format === undefined) {
    if (formats.size >= 100) formats.clear();
    const two = "2-digit";
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: two,
      day: two,
      hour: two,
      minute: two,
    });
    formats.set(zone, format);
  }
  const is = Object.fromEntries(format.formatToParts(new Date(at * 1_000)).map(({ type, value }) => [type, value]));
  const [hour, minute] = [Number(is["hour"]), Number(is["minute"])];
  return {
    day: `${is["year"] ?? ""}-${is["month"] ?? ""}-${is["day"] ?? ""}`,
    time: `${is["hour"] ?? ""}:${is["minute"] ?? ""}`,
    hour,
    minute: hour * 60 + minute,
  };
}

/** The calendar day of a day that is given by its midnight: by its noon, since that midnight is off where the clocks are changed. */
export const calendarDay = (zone: string, midnight: number): string => there(zone, midnight + 43_200).day;

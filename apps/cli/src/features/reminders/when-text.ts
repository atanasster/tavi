import { formatReminderTime, localDateTime } from "@tavi/contracts";
import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";

import { zonedClock, zonedShortDay } from "../channels/channel-words.js";

/**
 * "Mon 5 Oct 10:00" in `t`'s words, the year said when it is not `now`'s;
 * English as `formatReminderTime` says it. A channel's reminder and the
 * terminal's reminder list both say a time this way.
 */
export function reminderWhenText(instant: Date, timezone: string, t: CoreT, now: Date = new Date()): string {
  if (t === coreEnglish) return formatReminderTime(instant, timezone, now);
  const year = localDateTime(instant, timezone).year;
  return t("channel.reminder.when", {
    day: zonedShortDay(instant, timezone, t),
    year: year === localDateTime(now, timezone).year ? "" : ` ${year}`,
    time: zonedClock(instant, timezone),
  });
}

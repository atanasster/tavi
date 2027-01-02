import type { SidebarDevice, TaskListRow } from "@tavi/contracts";

import { decimal } from "../../lib/format.js";
import { translateNow } from "../../lib/i18n.js";
import { DAY_MS, dayMonth, localDate, localTime, todayIn, weekdayShortName } from "../../lib/time.js";
import { nameAtHome, type AtHome } from "../shell/AtHome.js";
import { waitsForReader } from "./sidebar-layout.js";

/** The one thing a row of the sidebar says beside its name. */
export interface RowNote {
  readonly text: string;
  /** `needs` and `failed` are drawn apart; the words say it as well. */
  readonly tone?: "needs" | "failed" | "working";
}

/** What a row's words depend on beside the row. */
export interface NoteContext {
  readonly now: number;
  readonly timeZone: string | undefined;
  readonly home: AtHome | undefined;
}

const WEEK_MS = 7 * DAY_MS;

/** When something was last said, as short as it can be told: "14:20" today, "Mon" this week, "20 Dec" before it. */
export function shortWhen(iso: string, timeZone: string | undefined, now: number): string {
  const date = localDate(iso, timeZone);
  if (date === todayIn(timeZone, now)) return localTime(iso, timeZone);
  // The same weekday a week ago would read as today.
  if (now - Date.parse(iso) < WEEK_MS - DAY_MS) return weekdayShortName(new Date(`${date}T00:00:00.000Z`).getUTCDay());
  return dayMonth(date);
}

/** How long ago, in its largest unit alone: "5 min", "2 h", "3 d". */
function agoShort(iso: string, now: number): string {
  const minutes = Math.max(1, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return translateNow("common.duration.minutes", { minutes: String(minutes) });
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? translateNow("common.duration.hours", { hours: String(hours) })
    : translateNow("common.duration.days", { days: String(Math.floor(hours / 24)) });
}

/** What a chat is doing, where that says more than when it was last touched. */
function doing(row: TaskListRow, home: AtHome | undefined): RowNote | undefined {
  if (waitsForReader(row)) return { text: translateNow("sessions.note.needsYou"), tone: "needs" };
  if (row.waitsFor !== undefined) return { text: translateNow("share.needs", { name: nameAtHome(home, row.waitsFor) }) };
  if (row.status === "input-required") return { text: translateNow("sessions.note.needsYou"), tone: "needs" };
  if (row.status === "working" || row.status === "submitted") return { text: translateNow("sessions.note.working"), tone: "working" };
  // Said until its reader has opened it.
  if (row.status === "failed" && row.unread === true) return { text: translateNow("sessions.note.failed"), tone: "failed" };
  return undefined;
}

export function chatNote(row: TaskListRow, { now, timeZone, home }: NoteContext): RowNote {
  return doing(row, home) ?? { text: shortWhen(row.updatedAt, timeZone, now) };
}

/** "21.4 °C": a reading with at most one decimal. */
export const readingText = ({ value, unit }: NonNullable<SidebarDevice["reading"]>): string =>
  [Number.isInteger(value) ? String(value) : decimal(value), unit].filter((part) => part !== undefined).join(" ");

/** `row`: the chat the device speaks in now. Undefined where there is nothing to say of it. */
export function deviceNote(
  { away, batteryLow, connected, reading, waits }: SidebarDevice,
  row: TaskListRow | undefined,
  context: NoteContext,
): RowNote | undefined {
  const said = row === undefined ? undefined : doing(row, context.home);
  // What waits for the reader goes before what went wrong, as in a chat.
  if (said !== undefined && (said.tone !== "failed" || waits === undefined)) return said;
  if (waits !== undefined) return { text: translateNow(`sessions.note.waits.${waits}`), tone: "needs" };
  if (away !== undefined)
    return {
      text:
        away.since === undefined
          ? translateNow("sessions.note.away")
          : away.comes === true
            ? translateNow("sessions.note.awaySince", { time: shortWhen(away.since, context.timeZone, context.now) })
            : translateNow("sessions.note.awayFor", { time: agoShort(away.since, context.now) }),
    };
  if (batteryLow === true) return { text: translateNow("sessions.note.batteryLow") };
  if (reading !== undefined) return { text: readingText(reading) };
  // One that is not here and is not yet said to be away, as while its server has just started: a weekday alone would
  // read as how the device is.
  return row === undefined || !connected ? undefined : { text: shortWhen(row.updatedAt, context.timeZone, context.now) };
}

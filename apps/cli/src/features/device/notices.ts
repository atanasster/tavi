import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEVICE_NOTICE_LATER_MINUTES,
  DeviceNoticeIdSchema,
  REMINDER_LATE_GRACE_MS,
  TaviError,
  deviceOfChat,
  disarmUrls,
  formatReminderClock,
  isUntrusted,
  type DeviceClientEvent,
  type DeviceNoticeAnswer,
  type PersistencePort,
  type Reminder,
  type ReminderFire,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeJsonAtomic } from "@tavi/node-kit";
import { scriptLanguage, speakable } from "@tavi/plugin-device/speech";
import { z } from "zod";

import { namedDeviceStateFolder } from "./named.js";

/**
 * What a named device is told unasked (`device.notice`): the reminders set by speaking to it, as they fall due.
 *
 * The app has every one of them too, whether or not the device is there: a fire is delivered in the app, and the
 * device says it as well. So a device that is off loses nothing, `done` on it takes the fire off the app's list, and
 * one it did not say is sent when it next watches, for as long as a late reminder is worth saying.
 */

/** A notice as the watch carries it, but for the event's envelope. */
type DeviceNotice = Omit<
  Extract<DeviceClientEvent, { kind: "device.notice" }>,
  "protocolVersion" | "epoch" | "sequence" | "runId" | "attemptId" | "at" | "kind"
>;

/** Which notices a device has said, newest last. */
const SAID_FILE = "said.json";
const SAID_MAX = 64;
const SaidSchema = z.array(DeviceNoticeIdSchema);

/** The device whose chat a reminder was set in. */
export async function deviceSetOn(
  tasks: Pick<PersistencePort["repositories"]["tasks"], "get">,
  { originTaskId, originKept }: Pick<Reminder, "originTaskId" | "originKept">,
): Promise<string | undefined> {
  const chat = originTaskId === undefined ? undefined : await tasks.get(originTaskId);
  return chat === undefined ? originKept?.deviceId : deviceOfChat(chat);
}

export interface DeviceNoticesDependencies {
  readonly dataDirectory: string;
  readonly repositories: Pick<PersistencePort["repositories"], "reminders" | "tasks">;
  /** The language the device speaks by itself. */
  readonly localeOf: (workspaceId: string, deviceId: string) => Promise<Locale>;
  readonly now: () => string;
  /**
   * Whether the device says what is that person's: not of one who acts there no more, nor of one whom it does not answer
   * as now. Their app has the reminder all the same.
   */
  readonly ownerAllowed: (workspaceId: string, principalId: string, deviceId: string) => boolean;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

export interface DeviceNotices {
  /** The device watches: what it has not said is sent now, and what falls due from here on. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, send: (notice: DeviceNotice) => void): () => void;
  /** Says a due reminder on the device it was set on, if that one watches. */
  remind(input: { readonly reminder: Reminder; readonly fire: ReminderFire }): Promise<void>;
  /** What came of a notice; false when it is none of this device's, or was settled elsewhere. */
  answer(deviceId: string, workspaceId: string, noticeId: string, answer: DeviceNoticeAnswer): Promise<boolean>;
  /** The device was taken out, or another added under its id: what it said is nobody's. */
  forget(deviceId: string): void;
}

export function createDeviceNotices(deps: DeviceNoticesDependencies): DeviceNotices {
  const { reminders, tasks } = deps.repositories;
  const watching = new Map<string, { readonly workspaceId: string; readonly send: (notice: DeviceNotice) => void }>();
  const said = new Map<string, readonly string[]>();

  const fileOf = (deviceId: string): string => join(namedDeviceStateFolder(deps.dataDirectory, deviceId), SAID_FILE);
  const saidOn = (deviceId: string): readonly string[] => {
    const known = said.get(deviceId);
    if (known !== undefined) return known;
    let read: readonly string[] = [];
    try {
      read = SaidSchema.parse(JSON.parse(readFileSync(fileOf(deviceId), "utf8")));
    } catch {
      // None yet, or one cut short: at worst a reminder still unanswered in the app is said once more.
    }
    said.set(deviceId, read);
    return read;
  };
  const noteSaid = (deviceId: string, noticeId: string): void => {
    const before = saidOn(deviceId);
    if (before.includes(noticeId)) return;
    const after = [...before, noticeId].slice(-SAID_MAX);
    said.set(deviceId, after);
    try {
      makePrivateDirectory(namedDeviceStateFolder(deps.dataDirectory, deviceId));
      writeJsonAtomic(fileOf(deviceId), after, { mode: 0o600 });
    } catch (error) {
      deps.warn("what a device has said could not be kept", { device: deviceId, reason: errorMessage(error) });
    }
  };

  const deviceOf = async (reminder: Reminder): Promise<string | undefined> => await deviceSetOn(tasks, reminder);

  const noticeOf = async (deviceId: string, reminder: Reminder, fire: ReminderFire, noticeId: string): Promise<DeviceNotice> => {
    const text = reminderText(reminder, fire);
    const locale = await deps.localeOf(reminder.workspaceId, deviceId);
    // Its own language where its letters tell it: an English voice cannot read a Bulgarian reminder.
    const lang = scriptLanguage(text) ?? locale;
    const late = fire.late === true || Date.parse(deps.now()) - Date.parse(fire.fireAt) > LATE_AFTER_MS;
    const words = coreIn(lang)(late ? "notice.reminderLate" : "notice.reminder", {
      text,
      ...(late ? { time: formatReminderClock(new Date(fire.fireAt), reminder.timezone) } : {}),
    });
    return {
      noticeId,
      notice: "reminder",
      say: speakable(words, lang),
      text,
      lang,
      dueAt: fire.fireAt,
      ...(late ? { late: true as const } : {}),
    };
  };

  const send = async (deviceId: string, reminder: Reminder, fire: ReminderFire): Promise<void> => {
    if (fire.token === undefined || saidOn(deviceId).includes(fire.token)) return;
    const notice = await noticeOf(deviceId, reminder, fire, fire.token);
    watching.get(deviceId)?.send(notice);
  };

  /** What fell due while the device was away. */
  const sendWaiting = async (deviceId: string, workspaceId: string): Promise<void> => {
    const since = Date.parse(deps.now()) - REMINDER_LATE_GRACE_MS;
    const fires = await reminders.fires({ workspaceId, unseen: true, limit: WAITING_MAX });
    // Oldest first, as they would have been said.
    for (const { workspaceId: _workspace, principalId, text: _text, ...fire } of [...fires].reverse()) {
      if (Date.parse(fire.fireAt) < since || !deps.ownerAllowed(workspaceId, principalId, deviceId)) continue;
      const reminder = await reminders.get(fire.reminderId);
      if (reminder !== undefined && (await deviceOf(reminder)) === deviceId) await send(deviceId, reminder, fire);
    }
  };

  return {
    watch(deviceId, workspaceId, sendTo) {
      const mine = { workspaceId, send: sendTo };
      watching.set(deviceId, mine);
      sendWaiting(deviceId, workspaceId).catch((error: unknown) =>
        deps.warn("the reminders a device missed could not be read", { device: deviceId, reason: errorMessage(error) }),
      );
      return () => {
        if (watching.get(deviceId) === mine) watching.delete(deviceId);
      };
    },
    forget: (deviceId) => void said.delete(deviceId),
    async remind({ reminder, fire }) {
      const deviceId = await deviceOf(reminder);
      if (deviceId === undefined || watching.get(deviceId)?.workspaceId !== reminder.workspaceId) return;
      if (!deps.ownerAllowed(reminder.workspaceId, reminder.principalId, deviceId)) return;
      await send(deviceId, reminder, fire);
    },
    async answer(deviceId, workspaceId, noticeId, answer) {
      const found = await reminders.fireByToken(noticeId);
      if (found === undefined || found.reminder.workspaceId !== workspaceId || (await deviceOf(found.reminder)) !== deviceId) return false;
      if (!deps.ownerAllowed(workspaceId, found.reminder.principalId, deviceId)) return false;
      noteSaid(deviceId, noticeId);
      if (answer === "said") return true;
      const fire = { reminderId: found.reminder.reminderId, fireAt: found.fire.fireAt, now: deps.now() };
      try {
        if (answer === "done") await reminders.acknowledge(fire);
        else await reminders.snooze({ ...fire, minutes: DEVICE_NOTICE_LATER_MINUTES });
        return true;
      } catch (error) {
        // Answered in the app already, or cancelled there.
        if (error instanceof TaviError) return false;
        throw error;
      }
    },
  };
}

/** Said this long after its time, a reminder says when it was. */
const LATE_AFTER_MS = 2 * 60 * 1000;
/** The most fires looked through as a watch opens. */
const WAITING_MAX = 50;

/** A reminder's words on a device: its own, and when the event is that it comes before. A page's words name no address. */
function reminderText(reminder: Reminder, fire: ReminderFire): string {
  const text = reminder.label !== undefined && isUntrusted(reminder.label) ? disarmUrls(reminder.text, new Set()) : reminder.text;
  return reminder.when.kind === "event" && fire.occurrence === "notice"
    ? `${text} (${formatReminderClock(new Date(reminder.when.at), reminder.timezone)})`
    : text;
}

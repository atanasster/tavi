import {
  DEVICE_CARD_ASK_SECONDS,
  DEVICE_CARD_NOTE_MAX,
  DEVICE_CARD_TITLE_MAX,
  TaviError,
  deviceOfChat,
  formatReminderTime,
  hasHiddenCharacters,
  isDeviceApprovableCall,
  redactToolText,
  toolAnnotationsOf,
  type ApprovalRecord,
  type DeviceCardAnswer,
  type DeviceClientEvent,
  type DisplayCapabilities,
  type PersistencePort,
  type Reminder,
  type ScreenGrid,
  type SourceKind,
  type Todo,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import type { CoreT } from "@tavi/contracts/locales/core";
import { coreIn } from "@tavi/contracts/locales/core-server";
import { errorMessage } from "@tavi/contracts/util";
import { scriptLanguage, speakable } from "@tavi/plugin-device/speech";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { instantOf } from "../reminders/tools.js";
import { REAL_DEVICE_TIME, type DeviceTimer } from "./device-time.js";
import { cutToLength, cutToLines, lettersFor } from "./display-fit.js";
import type { ApprovalRequired } from "./speech-stream.js";

/**
 * The cards a named device's small screen shows (`device.card`): a call that waits for the person's yes, and a
 * reminder they just set there, with a way back.
 *
 * A yes given there is a press by whoever is in the room, so it goes only as far as `isDeviceApprovableCall` and only
 * on a device the person lets approve (`tavi device approvals`, read again at each answer). A card shows the whole of
 * what it approves: a call that does not fit on one, or a round of different calls, is the app's to decide, and the
 * card says so. Each is answered once, by the device it was sent to, while it is up.
 */

/** A card as the watch carries it, but for the event's envelope. */
export type DeviceCard = Omit<
  Extract<DeviceClientEvent, { kind: "device.card" }>,
  "protocolVersion" | "epoch" | "sequence" | "runId" | "attemptId" | "at" | "kind"
>;

/** How much a screen that shows cards holds, and the letters it has: it spells the others in them, which may take more. */
export type CardGrid = ScreenGrid & Pick<DisplayCapabilities["text"], "scripts">;

/** The round a card's answer decides. */
export interface CardDecision {
  readonly taskId: string;
  readonly steps: number;
  readonly approved: boolean;
}

export interface DeviceCardsDependencies {
  /** Whether its person lets a device approve on its own screen, now. */
  readonly approves: (deviceId: string) => boolean;
  readonly repositories: Pick<PersistencePort["repositories"], "approvals" | "reminders" | "tasks">;
  readonly tools: Pick<ToolRegistry, "get">;
  /** Whether the device answers as that person now: of anybody else's chat it shows nothing, one that it spoke in before among them. */
  readonly isFor: (deviceId: string, principalId: string) => boolean;
  /** The language the device speaks by itself. */
  readonly localeOf: (workspaceId: string, deviceId: string) => Promise<Locale>;
  /** How much each of the device's screens holds that shows cards; none when it does not say. */
  readonly gridsOf: (deviceId: string) => Promise<readonly CardGrid[]>;
  readonly zoneOf: (workspaceId: string) => Promise<string>;
  /** Whether what a call carries reaches screens with its secrets masked (`tools.redactResults`). */
  readonly masks: (workspaceId: string) => Promise<boolean>;
  readonly now: () => string;
  /** A new id for a card, unique while the owner runs. */
  readonly newId: () => string;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

export interface DeviceCards {
  /**
   * The device watches: the card still up is sent now. `screen`: whether it has one for cards, which it may say after
   * its watch began. Answers how to stop.
   */
  watch(deviceId: string, workspaceId: string, screen: () => boolean, send: (card: DeviceCard) => void): () => void;
  /** Whether a card would reach the device now. */
  watched(deviceId: string): boolean;
  /** A call of the device's own turn waits for the person. */
  asked(deviceId: string, event: ApprovalRequired): void;
  /** What waited was decided, here or in the app, or its turn is over: its card goes. */
  settled(deviceId: string): void;
  /** Something new was said to the device: whatever card is up goes. */
  talked(deviceId: string): void;
  /** Shows a reminder just made on the device it was asked on. */
  reminderSet(reminder: Reminder): void;
  /** What the person made of a card; false when it is not up on this device, or came to nothing. */
  answer(
    deviceId: string,
    workspaceId: string,
    cardId: string,
    answer: DeviceCardAnswer,
    decide: (decision: CardDecision) => Promise<boolean>,
  ): Promise<boolean>;
}

/** The calls of one round are announced one after another: a card waits this long for the last. */
const ROUND_MS = 100;
/** A press made as the card went is still its answer. */
const GRACE_MS = 3_000;
const SET_SECONDS = 8;
const UNDONE_SECONDS = 3;

interface Watching {
  readonly workspaceId: string;
  readonly screen: () => boolean;
  readonly send: (card: DeviceCard) => void;
}

/** A record a card's words were read from, as it then was. */
interface ReadRecord {
  readonly kind: "reminder" | "todo";
  readonly id: string;
  readonly updatedAt: string;
}

interface Shown {
  readonly card: DeviceCard;
  readonly workspaceId: string;
  /** When it goes, and when an answer to it is too late, on the owner's clock (ms). */
  readonly until: number;
  /** What its answer decides: none for one that is only read. */
  readonly round?: {
    readonly taskId: string;
    readonly steps: number;
    readonly approvalIds: readonly string[];
    readonly read: readonly ReadRecord[];
  };
  /** The reminders just set that a no takes back. */
  readonly set?: readonly Reminder[];
  timer?: DeviceTimer;
}

export function createDeviceCards(deps: DeviceCardsDependencies): DeviceCards {
  const { approvals, reminders, tasks } = deps.repositories;
  const time = REAL_DEVICE_TIME;
  const watching = new Map<string, Watching>();
  const shown = new Map<string, Shown>();
  const rounds = new Map<
    string,
    { readonly taskId: string; readonly steps: number; readonly events: ApprovalRequired[]; timer: DeviceTimer }
  >();
  /** How often each device was talked to, and how often what waits on it changed: words made before that are not shown. */
  const talks = new Map<string, number>();
  const changes = new Map<string, number>();
  const raise = (counts: Map<string, number>, deviceId: string): void => void counts.set(deviceId, (counts.get(deviceId) ?? 0) + 1);
  const nowMs = (): number => Date.parse(deps.now());

  const failed = (what: string, about: Record<string, unknown>) => (error: unknown) =>
    deps.warn(what, { ...about, reason: errorMessage(error) });

  const forget = (deviceId: string): Shown | undefined => {
    const before = shown.get(deviceId);
    time.clearTimeout(before?.timer);
    shown.delete(deviceId);
    return before;
  };

  /** Puts a card up, in place of any before it. */
  const put = (deviceId: string, workspaceId: string, card: DeviceCard, about: Pick<Shown, "round" | "set"> = {}): void => {
    forget(deviceId);
    const seconds = card.seconds ?? DEVICE_CARD_ASK_SECONDS;
    const up: Shown = { card, workspaceId, until: nowMs() + seconds * 1_000, ...about };
    shown.set(deviceId, up);
    up.timer = time.setTimeout(() => {
      watching.get(deviceId)?.send(gone(card));
      up.timer = time.setTimeout(() => {
        if (shown.get(deviceId) === up) shown.delete(deviceId);
      }, GRACE_MS);
      up.timer.unref?.();
    }, seconds * 1_000);
    up.timer.unref?.();
    watching.get(deviceId)?.send(card);
  };

  const withdraw = (deviceId: string): void => {
    const before = forget(deviceId);
    if (before !== undefined) watching.get(deviceId)?.send(gone(before.card));
  };

  const dropRound = (deviceId: string): void => {
    time.clearTimeout(rounds.get(deviceId)?.timer);
    rounds.delete(deviceId);
  };

  const { approves } = deps;

  /** The round's calls that still wait, as they are kept: what is shown is what will run. */
  const waitingIn = async (taskId: string, steps: number): Promise<readonly ApprovalRecord[]> =>
    (await approvals.listForTask(taskId)).filter((row) => row.steps === steps && row.state === "pending");

  /** The card for a round that waits, once all of it was announced. */
  const ask = async (deviceId: string, taskId: string, steps: number, events: readonly ApprovalRequired[]): Promise<void> => {
    const watcher = watching.get(deviceId);
    if (watcher === undefined) return;
    const { workspaceId } = watcher;
    const change = changes.get(deviceId);
    const locale = await deps.localeOf(workspaceId, deviceId);
    const rows = await waitingIn(taskId, steps);
    const asker = (await tasks.get(taskId))?.principalId;
    if (rows.length === 0 || asker === undefined || !deps.isFor(deviceId, asker)) return;
    // A call whose words fail is still asked for, in the app.
    const words = watcher.screen()
      ? await maskedWords(rows, workspaceId, locale).catch((error: unknown) => {
          failed("a card's words could not be made", { device: deviceId, taskId })(error);
          return undefined;
        })
      : undefined;
    const room = cardRoom(await deps.gridsOf(deviceId));
    const still = await waitingIn(taskId, steps);
    // Talked over, decided or asked anew while its words were made.
    if (changes.get(deviceId) !== change || still.length !== rows.length) return;
    const cardId = deps.newId();
    const web = afterWeb(events);
    const note =
      words?.note ?? (words?.careful === true ? coreIn(locale)("card.noUndo") : web ? coreIn(locale)("card.afterWeb") : undefined);
    if (words === undefined || !approves(deviceId) || !room.holds(words.title, note)) {
      const title = room.cut(clip(words?.title ?? events[0]?.display?.title));
      put(deviceId, workspaceId, {
        cardId,
        card: "app",
        ...(title === undefined ? {} : { title }),
        say: coreIn(locale)("card.say.app"),
        lang: locale,
        seconds: DEVICE_CARD_ASK_SECONDS,
      });
      return;
    }
    const shows = words.note === undefined ? words.title : `${words.title}, ${words.note}`;
    // Its own language where its letters tell it: an English voice cannot read a Bulgarian reminder.
    const lang = scriptLanguage(shows) ?? locale;
    // That it came of the web is said where the card has no place left to show it.
    const what = web && (words.note !== undefined || words.careful) ? `${shows}. ${coreIn(lang)("card.afterWeb")}` : shows;
    put(
      deviceId,
      workspaceId,
      {
        cardId,
        card: words.careful ? "careful" : "ask",
        title: words.title,
        ...(note === undefined ? {} : { note }),
        say: speakable(coreIn(lang)(words.careful ? "card.say.careful" : "card.say.ask", { what }), lang),
        lang,
        seconds: DEVICE_CARD_ASK_SECONDS,
      },
      { round: { taskId, steps, approvalIds: rows.map((row) => row.approvalId), read: words.read } },
    );
  };

  /** A round's words, or none where the workspace masks some of them: what is approved is shown as it is. */
  const maskedWords = async (rows: readonly ApprovalRecord[], workspaceId: string, locale: Locale): Promise<CardWords | undefined> => {
    const principalId = (await tasks.get(rows[0]?.taskId ?? ""))?.principalId;
    if (principalId === undefined) return undefined;
    const words = await wordsOf(rows, {
      deps,
      workspaceId,
      principalId,
      t: coreIn(locale),
      zone: await deps.zoneOf(workspaceId),
      now: new Date(deps.now()),
    });
    if (words === undefined || !(await deps.masks(workspaceId))) return words;
    return [words.title, words.note ?? ""].every((shown) => redactToolText(shown).text === shown) ? words : undefined;
  };

  /** Whether what a card's words were read from is as it was then. */
  const unchanged = async (read: readonly ReadRecord[]): Promise<boolean> => {
    const now = await Promise.all(
      read.map(async ({ kind, id }) => await (kind === "reminder" ? reminders.get(id) : reminders.getTodo(id))),
    );
    return read.every((record, index) => now[index]?.updatedAt === record.updatedAt);
  };

  const showSet = async (reminder: Reminder): Promise<void> => {
    // Its device is not known yet: what each was told until now.
    const before = new Map(talks);
    const chat = reminder.originTaskId === undefined ? undefined : await tasks.get(reminder.originTaskId);
    const deviceId = chat === undefined ? undefined : deviceOfChat(chat);
    const watcher = deviceId === undefined ? undefined : watching.get(deviceId);
    if (deviceId === undefined || watcher?.screen() !== true || watcher.workspaceId !== reminder.workspaceId) return;
    if (!deps.isFor(deviceId, reminder.principalId)) return;
    const locale = await deps.localeOf(reminder.workspaceId, deviceId);
    const masks = await deps.masks(reminder.workspaceId);
    const room = cardRoom(await deps.gridsOf(deviceId));
    const up = shown.get(deviceId);
    // Talked over while it was made; and a question to the person is never taken off for news.
    if (talks.get(deviceId) !== before.get(deviceId) || up?.round !== undefined) return;
    // Several set by one sentence are one thing to take back.
    const set = [...(up?.set ?? []).filter((one) => one.reminderId !== reminder.reminderId), reminder];
    const names = set.map((one) => one.text).join(", ");
    const title = room.cut(clip(masks ? redactToolText(names).text : names));
    const at = reminder.nextFireAt;
    const when = at === null ? undefined : momentWords(new Date(at), reminder.timezone, new Date(deps.now()), coreIn(locale));
    const note = set.length > 1 ? coreIn(locale)("card.reminders", { count: set.length }) : when === undefined ? undefined : fits(when);
    const noted = note !== undefined && room.holds("", note);
    put(
      deviceId,
      reminder.workspaceId,
      {
        cardId: deps.newId(),
        card: "set",
        ...(title === undefined ? {} : { title }),
        ...(noted ? { note } : {}),
        lang: locale,
        seconds: SET_SECONDS,
      },
      { set },
    );
  };

  /** Takes back the reminders just set, and says so on the screen when all of them went. */
  const undo = async (deviceId: string, before: Shown, set: readonly Reminder[]): Promise<boolean> => {
    let all = true;
    for (const { reminderId, updatedAt } of set)
      try {
        await reminders.transition({ reminderId, action: "cancel", expectedUpdatedAt: updatedAt, now: deps.now() });
      } catch (error) {
        // Said, changed or removed in the app before the press: that one stands.
        const { code } = TaviError.from(error);
        if (code !== "CONFLICT" && code !== "NOT_FOUND") throw error;
        all = false;
      }
    if (!all) return false;
    put(deviceId, before.workspaceId, {
      cardId: deps.newId(),
      card: "undone",
      ...(before.card.title === undefined ? {} : { title: before.card.title }),
      lang: before.card.lang,
      seconds: UNDONE_SECONDS,
    });
    return true;
  };

  return {
    watch(deviceId, workspaceId, screen, send) {
      const mine: Watching = { workspaceId, screen, send };
      watching.set(deviceId, mine);
      const up = shown.get(deviceId);
      const left = up === undefined ? 0 : Math.ceil((up.until - nowMs()) / 1_000);
      if (up !== undefined && up.workspaceId === workspaceId && left > 0) {
        // Its words were said when it came.
        const { say: _said, ...card } = up.card;
        send({ ...card, seconds: left });
      }
      return () => {
        if (watching.get(deviceId) === mine) watching.delete(deviceId);
      };
    },
    watched: (deviceId) => watching.has(deviceId),
    asked(deviceId, event) {
      raise(changes, deviceId);
      const before = rounds.get(deviceId);
      const same = before?.taskId === event.runId && before.steps === event.steps ? before : undefined;
      time.clearTimeout(before?.timer);
      const events = [...(same?.events ?? []).filter((one) => one.approvalId !== event.approvalId), event];
      const timer = time.setTimeout(() => {
        rounds.delete(deviceId);
        ask(deviceId, event.runId, event.steps, events).catch(
          failed("what waits for the person could not be shown on a device", { device: deviceId, taskId: event.runId }),
        );
      }, ROUND_MS);
      timer.unref?.();
      rounds.set(deviceId, { taskId: event.runId, steps: event.steps, events, timer });
    },
    settled(deviceId) {
      raise(changes, deviceId);
      dropRound(deviceId);
      const up = shown.get(deviceId);
      if (up?.round !== undefined || up?.card.card === "app") withdraw(deviceId);
    },
    talked(deviceId) {
      raise(changes, deviceId);
      raise(talks, deviceId);
      dropRound(deviceId);
      withdraw(deviceId);
    },
    reminderSet(reminder) {
      showSet(reminder).catch(failed("a reminder just set could not be shown on its device", { reminder: reminder.reminderId }));
    },
    async answer(deviceId, workspaceId, cardId, answer, decide) {
      const up = shown.get(deviceId);
      if (up === undefined || up.card.cardId !== cardId || up.workspaceId !== workspaceId || nowMs() > up.until + GRACE_MS) return false;
      if (up.set === undefined && up.round === undefined) return false;
      // Once: a second press, or a repeated frame, answers nothing.
      forget(deviceId);
      if (up.set !== undefined) return answer === "yes" ? true : await undo(deviceId, up, up.set);
      const { round } = up;
      if (round === undefined || (answer === "yes" && !approves(deviceId))) return false;
      const rows = await waitingIn(round.taskId, round.steps);
      const same = rows.length === round.approvalIds.length && rows.every((row) => round.approvalIds.includes(row.approvalId));
      // What the person read is what they allow: a reminder changed since is asked about in the app.
      if (answer === "yes" && !(await unchanged(round.read))) return false;
      return same && (await decide({ taskId: round.taskId, steps: round.steps, approved: answer === "yes" }));
    },
  };
}

const gone = (card: DeviceCard): DeviceCard => ({ cardId: card.cardId, card: "gone", lang: card.lang });

// ------------------------------------------------------------------ words

interface CardWords {
  readonly title: string;
  readonly note?: string | undefined;
  readonly careful: boolean;
  readonly read: readonly ReadRecord[];
}

/** One call's words, with the record it is about: `name`, its own words. */
interface CallWords {
  readonly title: string;
  readonly note?: string | undefined;
  readonly name?: string;
  readonly read?: ReadRecord;
}

interface WordsContext {
  readonly deps: Pick<DeviceCardsDependencies, "repositories" | "tools">;
  readonly workspaceId: string;
  /** Whose chat asks: another person's reminder is never named. */
  readonly principalId: string;
  readonly t: CoreT;
  readonly zone: string;
  readonly now: Date;
}

/** The reasons a call asks that are plain to a person: it came of what the web said. */
const WEB_SOURCES: ReadonlySet<SourceKind> = new Set(["web", "search"]);
const afterWeb = (events: readonly ApprovalRequired[]): boolean => {
  const sources = events[0]?.risk?.label?.sources ?? [];
  return sources.length > 0 && sources.every((source) => WEB_SOURCES.has(source));
};

const line = (text: string): string => text.split(/\s+/u).filter(Boolean).join(" ");

/** Words the card holds whole and as they are, or undefined: what is approved is never cut, nor hides a character. */
function whole(text: string): string | undefined {
  const one = line(text);
  return one.length > 0 && one.length <= DEVICE_CARD_TITLE_MAX && !hasHiddenCharacters(one) ? one : undefined;
}

const fits = (note: string): string | undefined => (note.length <= DEVICE_CARD_NOTE_MAX ? note : undefined);

/** Words only shown, cut to the card. */
function clip(text: string | undefined): string | undefined {
  const one = line(text ?? "");
  return one.length === 0 || hasHiddenCharacters(one) ? undefined : cutToLength(one, DEVICE_CARD_TITLE_MAX);
}

/** The lines of a card that its title does not get: its note, and what the buttons do. */
const CARD_OTHER_LINES = 2;

/** What the screens that show cards hold of one: a question goes on them whole or not at all, and news is cut to them. */
function cardRoom(grids: readonly CardGrid[]) {
  const cutTo = (title: string, { lines, columns }: ScreenGrid): string =>
    cutToLines(title, Math.max(1, lines - CARD_OTHER_LINES), columns);
  return {
    holds: (title: string, note: string | undefined): boolean =>
      grids.every((grid) => {
        const text = lettersFor(grid.scripts);
        return grid.lines > CARD_OTHER_LINES && cutTo(text(title), grid) === text(title) && text(note ?? "").length <= grid.columns;
      }),
    cut: (title: string | undefined): string | undefined => (title === undefined ? undefined : grids.reduce(cutTo, title)),
  };
}

/** The date an instant falls on in `zone`, YYYY-MM-DD. */
const dayIn = (instant: Date, zone: string): string => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(instant);

/** "Today, 16:35", "Tomorrow, 08:00", else the day by its name and date. */
function momentWords(instant: Date, zone: string, now: Date, t: CoreT): string {
  const day = dayIn(instant, zone);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant);
  if (day === dayIn(now, zone)) return t("card.today", { time });
  const next = new Date(`${dayIn(now, zone)}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  if (day === next.toISOString().slice(0, 10)) return t("card.tomorrow", { time });
  return formatReminderTime(instant, zone, now, t);
}

const key = z.string();
const time = z.string();
/** What a card can say of when: another schedule (monthly, an event's notices) is the app's to show. */
const When = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("once"), at: z.string() }),
  z.strictObject({ kind: z.literal("in"), minutes: z.number() }),
  z.strictObject({ kind: z.literal("repeat"), times: z.tuple([time]), daysOfWeek: z.array(z.number()).optional() }),
]);

function whenWords(when: z.infer<typeof When>, context: WordsContext, zone = context.zone): string | undefined {
  const { t, now } = context;
  if (when.kind === "in") return fits(t("card.in", { count: when.minutes }));
  if (when.kind === "once") return fits(momentWords(new Date(instantOf(when.at, zone)), zone, now, t));
  const days = when.daysOfWeek ?? [];
  if (days.length === 0 || days.length === 7) return fits(t("card.daily", { time: when.times[0] }));
  const names = days.map((day) => t(`date.weekdayShort.${String(day) as "0"}`));
  return fits(t("card.days", { time: when.times[0], days: names.join(", ") }));
}

/** The calls a card can word, each with every field it may have: one with another field is the app's. */
const CALLS = {
  "reminders.create": z.strictObject({ text: z.string(), when: When, timezone: z.string().optional(), operationKey: key }),
  "reminders.spoken": z.strictObject({
    text: z.string(),
    at: z.string().optional(),
    inMinutes: z.number().optional(),
    daily: time.optional(),
    operationKey: key,
  }),
  "reminders.update": z.strictObject({ reminderId: key, text: z.string().optional(), when: When.optional() }),
  "reminders.snooze": z.strictObject({ reminderId: key, minutes: z.number() }),
  "reminders.cancel": z.strictObject({ reminderId: key }),
  "todos.add": z.strictObject({ text: z.string(), list: z.string().optional(), due: z.string().optional(), operationKey: key }),
  "todos.complete": z.strictObject({ todoId: key, reopen: z.boolean().optional() }),
  "todos.update": z.strictObject({ todoId: key, text: z.string().optional(), due: z.string().optional() }),
  "todos.remove": z.strictObject({ todoId: key }),
} as const;

/** What a round would do, in the person's own terms; undefined where a card cannot say the whole of it. */
async function wordsOf(rows: readonly ApprovalRecord[], context: WordsContext): Promise<CardWords | undefined> {
  const [first, ...more] = rows;
  if (first === undefined) return undefined;
  const tool = context.deps.tools.get(first.toolId);
  if (tool === undefined || !rows.every((row) => row.toolId === first.toolId && isDeviceApprovableCall(tool, row.inputs))) return undefined;
  const careful = toolAnnotationsOf(tool).destructive;
  if (more.length === 0) {
    const words = await callWords(first, context);
    const title = words === undefined ? undefined : whole(words.title);
    return words === undefined || title === undefined
      ? undefined
      : { title, note: words.note, careful, read: words.read === undefined ? [] : [words.read] };
  }
  // Several at once are one thing to a person only when they end their own, each named.
  const many =
    first.toolId === "reminders.cancel" ? "card.reminderCancelMany" : first.toolId === "todos.remove" ? "card.todoRemoveMany" : undefined;
  if (many === undefined) return undefined;
  const names: string[] = [];
  const read: ReadRecord[] = [];
  for (const row of rows) {
    const words = await callWords(row, context);
    if (words?.name === undefined || words.read === undefined || read.some(({ id }) => id === words.read?.id)) return undefined;
    names.push(words.name);
    read.push(words.read);
  }
  const title = whole(context.t(many, { count: rows.length, names: names.join(", ") }));
  return title === undefined ? undefined : { title, careful, read };
}

async function callWords(row: ApprovalRecord, context: WordsContext): Promise<CallWords | undefined> {
  const { t, zone } = context;
  const { reminders } = context.deps.repositories;
  const ours = (found: Pick<Reminder, "workspaceId" | "principalId">): boolean =>
    found.workspaceId === context.workspaceId && found.principalId === context.principalId;
  const reminderOf = async (reminderId: string): Promise<Reminder | undefined> => {
    const found = await reminders.get(reminderId);
    return found !== undefined && ours(found) && found.kind !== "todo" ? found : undefined;
  };
  const todoOf = async (todoId: string): Promise<Todo | undefined> => {
    const found = await reminders.getTodo(todoId);
    return found !== undefined && ours(found) ? found : undefined;
  };
  const aboutReminder = ({ reminderId, updatedAt, text }: Reminder) => ({
    name: text,
    read: { kind: "reminder", id: reminderId, updatedAt } as const,
  });
  const aboutTodo = ({ todoId, updatedAt, text }: Todo) => ({ name: text, read: { kind: "todo", id: todoId, updatedAt } as const });
  /** Words with a time that must be shown: with none that fits, there are no words. */
  const timed = (title: string, note: string | undefined) => (note === undefined ? undefined : { title, note });
  /** New words beside the old: a person who sees only the new ones cannot tell what they replace. */
  const renamed = (from: string, to: string | undefined): string | undefined =>
    to === undefined || to === from ? undefined : t("card.rename", { from, to });
  const dueWords = (due: string, in_: string): string | undefined =>
    /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : whenWords({ kind: "once", at: due }, context, in_);
  switch (row.toolId) {
    case "reminders.create": {
      const call = CALLS["reminders.create"].safeParse(row.inputs).data;
      if (call === undefined || (call.timezone !== undefined && call.timezone !== zone)) return undefined;
      return timed(t("card.reminder", { text: call.text }), whenWords(call.when, context));
    }
    case "reminders.spoken": {
      const call = CALLS["reminders.spoken"].safeParse(row.inputs).data;
      if (call === undefined) return undefined;
      const when: z.infer<typeof When> | undefined =
        call.at !== undefined
          ? { kind: "once", at: call.at }
          : call.inMinutes !== undefined
            ? { kind: "in", minutes: call.inMinutes }
            : call.daily !== undefined
              ? { kind: "repeat", times: [call.daily] }
              : undefined;
      return when === undefined ? undefined : timed(t("card.reminder", { text: call.text }), whenWords(when, context));
    }
    case "reminders.update": {
      const call = CALLS["reminders.update"].safeParse(row.inputs).data;
      const reminder = call === undefined ? undefined : await reminderOf(call.reminderId);
      if (call === undefined || reminder === undefined || (call.text === undefined && call.when === undefined)) return undefined;
      // It starts a task too, which the card has no place to say.
      if (reminder.prompt !== undefined) return undefined;
      const title = renamed(reminder.text, call.text) ?? t("card.reminderChange", { text: reminder.text });
      const words = call.when === undefined ? { title } : timed(title, whenWords(call.when, context, reminder.timezone));
      return words === undefined ? undefined : { ...words, ...aboutReminder(reminder) };
    }
    case "reminders.snooze": {
      const call = CALLS["reminders.snooze"].safeParse(row.inputs).data;
      const reminder = call === undefined ? undefined : await reminderOf(call.reminderId);
      if (call === undefined || reminder === undefined || reminder.prompt !== undefined) return undefined;
      const words = timed(t("card.reminderSnooze", { text: reminder.text }), whenWords({ kind: "in", minutes: call.minutes }, context));
      return words === undefined ? undefined : { ...words, ...aboutReminder(reminder) };
    }
    case "reminders.cancel": {
      const call = CALLS["reminders.cancel"].safeParse(row.inputs).data;
      const reminder = call === undefined ? undefined : await reminderOf(call.reminderId);
      return reminder === undefined ? undefined : { title: t("card.reminderCancel", { text: reminder.text }), ...aboutReminder(reminder) };
    }
    case "todos.add": {
      const call = CALLS["todos.add"].safeParse(row.inputs).data;
      if (call === undefined) return undefined;
      const { text, list, due } = call;
      const title = list === undefined ? t("card.todo", { text }) : t("card.todoOn", { text, list });
      return due === undefined ? { title } : timed(title, dueWords(due, zone));
    }
    case "todos.complete": {
      const call = CALLS["todos.complete"].safeParse(row.inputs).data;
      const todo = call === undefined ? undefined : await todoOf(call.todoId);
      return todo === undefined
        ? undefined
        : { title: t(call?.reopen === true ? "card.todoReopen" : "card.todoDone", { text: todo.text }), ...aboutTodo(todo) };
    }
    case "todos.update": {
      const call = CALLS["todos.update"].safeParse(row.inputs).data;
      const todo = call === undefined ? undefined : await todoOf(call.todoId);
      if (call === undefined || todo === undefined || (call.text === undefined && call.due === undefined)) return undefined;
      const title = renamed(todo.text, call.text) ?? t("card.todoChange", { text: todo.text });
      const words = call.due === undefined ? { title } : timed(title, dueWords(call.due, todo.timezone));
      return words === undefined ? undefined : { ...words, ...aboutTodo(todo) };
    }
    case "todos.remove": {
      const call = CALLS["todos.remove"].safeParse(row.inputs).data;
      const todo = call === undefined ? undefined : await todoOf(call.todoId);
      return todo === undefined ? undefined : { title: t("card.todoRemove", { text: todo.text }), ...aboutTodo(todo) };
    }
    default:
      return undefined;
  }
}

import { isDeepStrictEqual } from "node:util";

import {
  DeviceNoticeIdSchema,
  LinkServerMessageSchema,
  REMINDER_LATE_GRACE_MS,
  zoneOffsetMinutes,
  type ClientEvent,
  type DevicePayload,
  type DeviceSettingsResult,
  type LinkCapabilityKind,
  type LinkClientMessage,
  type LinkServerMessage,
  HOME_READING_KINDS,
  isOtherKind,
  quantityOf,
  readingTitle,
  isThingPage,
  pageWithoutOthers,
  type HomePage,
  withoutOthers,
  withoutThings,
  linkChartPieces,
  linkHomePieces,
  type DeviceHome,
  type HomeDay,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { Asks } from "./bells.js";
import { boardPages, type BoardPages } from "./board-pages.js";
import type { DeviceSession } from "./session.js";

/**
 * What the small screens of a device's boards show: the time, a reminder that is due, the card its person is asked on,
 * the numbers they keep in view, how the home's sensors are, and the pages it was asked for (`board-pages.ts`). The door decides nothing: it passes on what the owner
 * sends its device, to the boards that show it, and what a person answers there back.
 */

/** A board is told the time again this often, however well its own clock runs. */
const CLOCK_AGAIN_MS = 60 * 60_000;
/** This computer's clock has been set when it is this far from where it was left to run. */
const CLOCK_MOVED_MS = 2_000;
const REMIND_MAX_CHARS = 80;
/** The most reminders kept for a screen, and answers for the owner. */
const KEPT_MAX = 16;
/** A card takes no press this soon after it came: a person cannot have read it. */
const CARD_READ_MS = 300;

/** A board, as far as its screen goes. */
export interface Screen {
  readonly shows: (kind: LinkCapabilityKind) => boolean;
  /** Its pages of the home have also what Tavi has no word for, and what is comfortable in each room. */
  readonly takesAny: () => boolean;
  /** And what the home draws, and the lights of its room. */
  readonly takesThings: () => boolean;
  /** False when it could not be sent. */
  readonly send: (message: LinkServerMessage) => boolean;
}

type Clock = Extract<LinkServerMessage, { readonly type: "clock" }>;
type CardUp = Extract<LinkServerMessage, { readonly type: "card"; readonly seconds: number }>;
type Live = Extract<LinkServerMessage, { readonly type: "live" }>;
type Remind = Extract<LinkServerMessage, { readonly type: "remind" }>;
type Answer = Extract<LinkClientMessage, { readonly type: "answer" }>;
type Open = Extract<LinkClientMessage, { readonly type: "open" }>;
type Switch = Extract<LinkClientMessage, { readonly type: "switch" }>;
type Notice = Omit<Extract<DevicePayload, { readonly action: "notice" }>, "action">;

export interface BoardScreensOptions {
  /** The device's boards that were let in. */
  readonly screens: () => readonly Screen[];
  readonly ask: DeviceSession["ask"];
  readonly log: (line: string) => void;
  /** Whether a press on the confirm button would be a yes now is another than it was. */
  readonly onAsks: () => void;
  /** A page was opened that answers what was just asked: on the boards that show what it is of. */
  readonly onPage: (of: "home" | "pages") => void;
  /** What the card that came up says aloud, if anything; undefined as it goes. */
  readonly onCard: (asks: Asks | undefined) => void;
  /** On a clock that never goes back. */
  readonly nowMs: () => number;
  /** The time of day, in milliseconds since 1970. */
  readonly wallMs: () => number;
}

/** One device's screens. */
export interface BoardScreens {
  readonly event: (event: ClientEvent) => void;
  /** The owner answered as the device said what it can do: its language, and where it is. */
  readonly settings: (settings: DeviceSettingsResult) => void;
  /** The connection to the owner ended. */
  readonly lost: () => void;
  /** A board was let in: it is shown what there is to show. */
  readonly joined: (screen: Screen) => void;
  /** What a person answered on a board; false when that board shows nothing of the kind. */
  readonly answer: (screen: Screen, answer: Answer) => boolean;
  /** A person opened a chart on a board; false when that board shows no home. */
  readonly open: (screen: Screen, open: Open) => boolean;
  /** A person switched a light on a board; false when that board shows none. */
  readonly switched: (screen: Screen, wanted: Switch) => boolean;
  /** The pages a person asked the device for: what a board says of them, and that the owner watches or a board is gone. */
  readonly pages: Omit<BoardPages, "pages" | "fill">;
  /** A card is up that a press on the confirm button says yes to: never one of what cannot be undone. */
  readonly asks: () => boolean;
  /**
   * What a press made at `atMs` says yes to: the card that is up now, and no other that takes its place before the yes is
   * said. Undefined for a press with nothing to say yes to, or made before the card came; one made too soon after says none.
   */
  readonly confirmAt: (atMs: number) => (() => void) | undefined;
  /** Tells the time to each board that shows it, where that is news to it. */
  readonly tellTime: () => void;
  /** The reminder `noticeId` was said aloud. */
  readonly said: (noticeId: string) => void;
  /** Whether the owner is still to be told what came of a reminder. */
  readonly owes: () => boolean;
}

export function boardScreens({ screens, ask, log, onAsks, onPage, onCard, nowMs, wallMs }: BoardScreensOptions): BoardScreens {
  /** Whether any board was sent it. */
  const show = (kind: LinkCapabilityKind, message: LinkServerMessage): boolean =>
    screens().filter((screen) => screen.shows(kind) && screen.send(message)).length > 0;

  let place: { readonly language: Clock["lang"]; readonly timezone: string } | undefined;
  const clocks = new WeakMap<Screen, { readonly clock: Clock; readonly atMs: number }>();
  const tellTimeTo = (screen: Screen): void => {
    // The computer's own zone may be another than the household's: no time is better than a wrong one.
    if (place === undefined || !screen.shows("clock")) return;
    const now = wallMs();
    const clock: Clock = {
      type: "clock",
      unix: Math.floor(now / 1_000),
      offsetMin: zoneOffsetMinutes(now, place.timezone),
      lang: place.language,
    };
    const told = clocks.get(screen);
    if (told !== undefined && told.clock.offsetMin === clock.offsetMin && told.clock.lang === clock.lang) {
      const ranMs = nowMs() - told.atMs;
      if (ranMs < CLOCK_AGAIN_MS && Math.abs(told.clock.unix * 1_000 + ranMs - clock.unix * 1_000) <= CLOCK_MOVED_MS) return;
    }
    clocks.set(screen, { clock, atMs: nowMs() });
    screen.send(clock);
  };
  const tellTime = (): void => {
    for (const screen of screens()) tellTimeTo(screen);
  };

  let card: { readonly message: CardUp; readonly sinceMs: number; readonly untilMs: number } | undefined;
  /** Takes the card off, or only the one called `id`. */
  const cardOver = (id?: string): void => {
    if (card === undefined || (id !== undefined && id !== card.message.id)) return;
    const over: LinkServerMessage = { type: "card", id: card.message.id, card: "gone" };
    card = undefined;
    show("card", over);
    onCard(undefined);
    onAsks();
  };
  /** The card that a press may say yes to, while a board shows it. */
  const asked = (): string | undefined => {
    if (card === undefined || card.message.card !== "ask" || nowMs() >= card.untilMs) return undefined;
    return screens().some((screen) => screen.shows("card")) ? card.message.id : undefined;
  };
  const settleCard = (cardId: string, answer: "yes" | "no"): void => {
    cardOver();
    void ask({ action: "card", cardId, answer }).then((taken) => {
      if (taken?.recorded === false) log("a card was over before it was answered");
    });
  };

  const pages = boardPages({ screens, ask, log, nowMs });

  let live: Live | undefined;
  let home: DeviceHome = NO_HOME;
  /** The last day of each reading that is kept, by what it is of: a board drops those of a home that no longer has them. */
  let days = new Map<string, HomeDay>();
  const sendDay = (screen: Screen, day: HomeDay): boolean =>
    (!isOtherKind(day.reading) || screen.takesAny()) && screen.send({ type: "spark", ...day });
  const sendHome = (screen: Screen): void => {
    if (!screen.shows("home")) return;
    const its = screen.takesThings() ? home : withoutThings(home);
    for (const piece of linkHomePieces(screen.takesAny() ? titled(its) : withoutOthers(its))) screen.send(piece);
  };
  /** What Tavi has a word for after all is called that in the household's language, which the owner does not send with it. */
  const titled = ({ measures, ...now }: DeviceHome): DeviceHome => ({
    ...now,
    ...(measures === undefined
      ? {}
      : {
          measures: measures.map((one) => ({ ...one, title: readingTitle(place?.language ?? "en", quantityOf(one.reading), one.title) })),
        }),
  });
  const homeCame = ({ days: came = [], ...now }: DeviceHome): void => {
    const shown = screens().filter((screen) => screen.shows("home"));
    if (!isDeepStrictEqual(now, home)) {
      home = now;
      for (const screen of shown) sendHome(screen);
    }
    const before = days;
    days = new Map(came.map((day) => [`${day.reading} ${day.room}`, day]));
    for (const [key, day] of days) {
      if (isDeepStrictEqual(day, before.get(key))) continue;
      for (const screen of shown) sendDay(screen, day);
    }
  };

  /** The chart that each board waits for, and the one its person opened meanwhile: only the last is wanted. */
  const opening = new WeakMap<Screen, { next: Open | undefined }>();
  const openOn = async (screen: Screen, first: Open): Promise<void> => {
    const mine: { next: Open | undefined } = { next: first };
    opening.set(screen, mine);
    while (mine.next !== undefined) {
      const { id, room, reading, ago } = mine.next;
      mine.next = undefined;
      const chart = await ask({ action: "chart", room, reading, ago });
      // With the owner away there is none: the board asks again.
      if (chart !== undefined && mine.next === undefined) for (const piece of linkChartPieces(id, chart)) screen.send(piece);
    }
    opening.delete(screen);
  };

  /** Reminders no board was there to show, by their names. */
  const unshown = new Map<string, Remind>();
  /** What the owner is to be told of its reminders, until it has taken it. */
  const owed = new Set<Notice>();
  /** Those it was told were said, on a screen or aloud. */
  const said = new Set<string>();
  let settling = false;
  let again = false;
  const settle = async (): Promise<void> => {
    again = true;
    if (settling) return;
    settling = true;
    while (again) {
      again = false;
      // One answered meanwhile is told in its turn: a set goes on to what was added to it.
      for (const notice of owed) {
        const taken = await ask({ action: "notice", ...notice });
        if (taken !== undefined) owed.delete(notice);
        if (taken?.recorded === false) log("a reminder was settled before it was answered here");
      }
    }
    settling = false;
  };
  const owe = (notice: Notice): void => {
    if (notice.answer === "said") {
      if (said.has(notice.noticeId)) return;
      letOldestGo(said);
      said.add(notice.noticeId);
    }
    if ([...owed].some(({ noticeId, answer }) => noticeId === notice.noticeId && answer === notice.answer)) return;
    if (letOldestGo(owed)) log("too many answers wait for the owner: the oldest is let go");
    owed.add(notice);
    void settle();
  };
  /** Shows a reminder: said, once a person can read it. */
  const remind = (message: Remind): void => {
    unshown.delete(message.id);
    if (show("remind", message)) return owe({ noticeId: message.id, answer: "said" });
    if (letOldestGo(unshown)) log("too many reminders wait for a board that shows them: the oldest is in the app alone");
    unshown.set(message.id, message);
  };

  return {
    event: (event) => {
      switch (event.kind) {
        case "device.notice": {
          const message = remindOf(event);
          if (message === undefined) return log("a reminder is due that no board can show; it is in the app");
          return remind(message);
        }
        case "device.live": {
          const { numbers } = event;
          live = { type: "live", numbers: numbers.flatMap(numberOf) };
          show("live", live);
          return;
        }
        case "device.home": {
          const { rooms, doors, alarms, kept, measures, comfortable, days: last, power, draws, lightsIn, lights } = event;
          return homeCame({
            rooms,
            doors,
            alarms,
            ...definedOnly({ kept, measures, comfortable, days: last, power, draws, lightsIn, lights }),
          });
        }
        case "device.page": {
          const { page, room, reading, ago, days: back } = event;
          const asked: HomePage = { page, ...definedOnly({ room, reading, ago, days: back }) };
          const near = pageWithoutOthers(asked);
          const hasNear = near === asked || withoutOthers(home).rooms.some(({ name }) => name === near.room);
          const sent = screens().filter((screen) => {
            if (!screen.shows("home") || (isThingPage(asked) && !screen.takesThings())) return false;
            if (screen.takesAny()) return screen.send({ type: "page", ...asked });
            // Only with what was asked for on it does it stand in for the answer.
            return hasNear && screen.send({ type: "page", ...near }) && near === asked;
          });
          // Over the answer's short form, which says the same again.
          if (sent.length > 0) onPage("home");
          return;
        }
        case "device.pages":
          pages.pages(event);
          if (event.go !== undefined) onPage("pages");
          return;
        case "device.fill":
          return pages.fill(event);
        case "device.card": {
          const { cardId: id, card: kind, title, note, seconds } = event;
          if (kind === "gone") return cardOver(id);
          const message = whole<CardUp>({
            type: "card",
            id,
            card: kind,
            seconds,
            ...(title === undefined ? {} : { title }),
            ...(note === undefined ? {} : { note }),
          });
          // Never cut short: a question with words missing is another question.
          if (message === undefined) {
            cardOver();
            return log("a card came that no board can show whole; what it asks waits in the app");
          }
          card = { message, sinceMs: nowMs(), untilMs: nowMs() + message.seconds * 1_000 };
          show("card", message);
          onCard(event.say === undefined ? undefined : { say: event.say, lang: event.lang });
          onAsks();
        }
      }
    },
    settings: ({ language, device }) => {
      const before = place?.language;
      if (device !== undefined) place = { language, timezone: device.timezone };
      if (home.measures !== undefined && place?.language !== before)
        for (const screen of screens()) if (screen.takesAny()) sendHome(screen);
      tellTime();
      void settle();
    },
    lost: () => {
      // What it asked can be answered by no other session: an owner that still waits asks again.
      cardOver();
      // It sends again what it was not told was said.
      unshown.clear();
      home = unheard(home, Math.floor(wallMs() / 1_000));
      for (const screen of screens()) sendHome(screen);
      if (live === undefined || live.numbers.every(({ state }) => state === "paused")) return;
      live = { type: "live", numbers: live.numbers.map((number) => ({ ...number, state: "paused" as const })) };
      show("live", live);
    },
    joined: (screen) => {
      tellTimeTo(screen);
      if (live !== undefined && live.numbers.length > 0 && screen.shows("live")) screen.send(live);
      sendHome(screen);
      if (screen.shows("home")) for (const day of days.values()) sendDay(screen, day);
      const seconds = card === undefined ? 0 : Math.floor((card.untilMs - nowMs()) / 1_000);
      if (card !== undefined && seconds > 0 && screen.shows("card")) {
        screen.send({ ...card.message, seconds });
        // Nobody could read it until now.
        if (!screens().some((other) => other !== screen && other.shows("card"))) card = { ...card, sinceMs: nowMs() };
        onAsks();
      }
      if (!screen.shows("remind")) return;
      for (const message of [...unshown.values()]) {
        if (wallMs() - message.due * 1_000 > REMINDER_LATE_GRACE_MS) unshown.delete(message.id);
        else remind(message);
      }
    },
    answer: (screen, { id, answer }) => {
      if (answer === "done" || answer === "later") {
        if (!screen.shows("remind")) return false;
        const noticeId = DeviceNoticeIdSchema.safeParse(id);
        if (noticeId.success) owe({ noticeId: noticeId.data, answer });
        return true;
      }
      if (!screen.shows("card")) return false;
      // Only the card that is up, and once: with the owner away there is none.
      if (card?.message.id !== id) return true;
      settleCard(id, answer);
      return true;
    },
    switched: (screen, { light, on }) => {
      if (!screen.shows("home") || !screen.takesThings()) return false;
      // Whether it did it is for the light to say (`device.home`); a board that hears nothing says so itself.
      void ask({ action: "switch", light, on }).then((taken) => {
        if (taken?.taken === false)
          log("a light touched on a screen was not switched: it is there no more, or this device may not switch it");
      });
      return true;
    },
    open: (screen, open) => {
      if (!screen.shows("home")) return false;
      const waits = opening.get(screen);
      if (waits === undefined) void openOn(screen, open);
      else waits.next = open;
      return true;
    },
    pages,
    asks: () => asked() !== undefined,
    confirmAt: (atMs) => {
      const id = asked();
      if (id === undefined || card === undefined || atMs < card.sinceMs) return undefined;
      const soon = atMs - card.sinceMs < CARD_READ_MS;
      return () => {
        if (!soon && asked() === id) settleCard(id, "yes");
      };
    },
    tellTime,
    said: (noticeId) => owe({ noticeId, answer: "said" }),
    owes: () => owed.size > 0,
  };
}

/** Makes room for one more in `kept`: true when one had to go for it. */
function letOldestGo<Key>(kept: { readonly size: number; keys(): Iterable<Key>; delete(key: Key): boolean }): boolean {
  if (kept.size < KEPT_MAX) return false;
  const [oldest] = kept.keys();
  return kept.delete(oldest as Key);
}

/** `message`, when the link carries it as it is. */
function whole<Message extends LinkServerMessage>(message: unknown): Message | undefined {
  const read = LinkServerMessageSchema.safeParse(message);
  return read.success ? (read.data as Message) : undefined;
}

/** Until an owner says how the home is, a board is told that there is nothing to show: it may show what it was sent before this door was started. */
const NO_HOME: DeviceHome = { rooms: [], doors: [], alarms: [] };

/** A home that nobody hears any more: nothing is said to be closed, dry or empty that was so as the owner went. */
const unheard = ({ rooms, doors, alarms, lights, power: _power, draws: _draws, ...rest }: DeviceHome, now: number): DeviceHome => ({
  ...rest,
  ...(lights === undefined ? {} : { lights: lights.map(({ id, name }) => ({ id, name })) }),
  rooms: rooms.map(({ who: _who, was: _was, others, ...room }) => ({
    ...room,
    ...(others === undefined ? {} : { others: others.map((one) => (one.now === null ? one : { ...one, lost: one.lost ?? now })) }),
    lost: Object.fromEntries(
      HOME_READING_KINDS.filter((kind) => typeof room[kind] === "number").map((kind) => [kind, room.lost?.[kind] ?? now]),
    ),
  })),
  doors: doors.map(({ since: _since, ...door }) => ({ ...door, open: false, lost: door.lost ?? now })),
  alarms: alarms.map((alarm) => (alarm.state === "fine" ? { ...alarm, state: "lost" as const } : alarm)),
});

const secondsOf = (at: string): number => Math.floor(Date.parse(at) / 1_000);

/** A reminder as a small screen shows it: one line, longer words cut. */
function remindOf({ noticeId, text, dueAt }: Extract<ClientEvent, { readonly kind: "device.notice" }>): Remind | undefined {
  const words = [...text.replaceAll(/[\s\p{Cc}]+/gu, " ").trim()];
  const shown = words.length > REMIND_MAX_CHARS ? `${words.slice(0, REMIND_MAX_CHARS - 1).join("")}…` : words.join("");
  return whole({ type: "remind", id: noticeId, text: shown, due: secondsOf(dueAt) });
}

/** A number to keep in view, as the link carries it: none for one it does not. */
function numberOf({
  title,
  value,
  change,
  up,
  state,
  at,
}: Extract<ClientEvent, { readonly kind: "device.live" }>["numbers"][number]): Live["numbers"] {
  const moved = change === undefined || up === undefined ? {} : { change, up };
  return whole<Live>({ type: "live", numbers: [{ title, value, ...moved, state, at: secondsOf(at) }] })?.numbers ?? [];
}

import { LINK_SOUND_RATE, REMINDER_LATE_GRACE_MS, type DeviceEffect } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import type { BoardMouth } from "./mouth.js";

/**
 * What the boards of one device say unasked: that a timer ran out, the reminders the owner sends, what a card asks, and
 * what a chat has them say.
 * The owner leaves a timer to the device, so it is kept here, and rings though the owner is away. One that runs out
 * chimes and says so, and chimes on until a press, or for a minute. None sounds over a person who talks, and a timer or
 * a reminder not over a reply either.
 */

/** How long a timer nobody answers rings, from its first sound. */
const RING_FOR_MS = 60_000;
const RING_EVERY_MS = 4_000;
/** The words are said with the first chime, and with each this many after. */
const WORDS_EVERY = 5;
/** How long nothing was said before one of these is: a reply comes in pieces. */
const QUIET_MS = 700;
const LOOK_EVERY_MS = 100;
/** How often it is looked whether there is a speaker again. */
const SPEAKER_EVERY_MS = 1_000;
/** One that no speaker was there for still rings within this. */
const LATE_MOST_MS = 60 * 60_000;
/** How long a reminder waits for the answer to a question that was asked. */
const ANSWER_WAIT_MS = 60_000;
/** The most of either kept at once. */
const KEPT_MAX = 32;
/** The longest a timer of Node's own runs. */
const SLEEP_MAX_MS = 2 ** 31 - 1;

/** Made, not recorded, and pitched where a small speaker is loudest; 0 is a rest. */
const TIMER_NOTES = [1046.5, 1318.5, 1568, 0, 1046.5, 1318.5, 1568];
const REMINDER_NOTES = [1318.5, 1046.5];
/** Something was done that needs no words: short, and rising. */
const DONE_NOTES = [1046.5, 1568];

/** A reminder, as it is said. */
interface Reminder {
  readonly noticeId: string;
  readonly say: string;
  readonly lang: Locale;
}

/** What a card asks, in words. */
export interface Asks {
  readonly say: string;
  readonly lang: Locale;
}

/** How words that a chat had the device say ended: to their end, stopped by a person, lost with the voice or the speaker, or never begun, for want of a quiet moment or of what says them. */
export type Announced = "whole" | "cut" | "failed" | "late" | "mute";

export interface BoardBellsOptions {
  readonly mouth: BoardMouth;
  /** Whether a board has a speaker now. */
  readonly speaks: () => boolean;
  /** Whether words can be said, and not only a chime. */
  readonly says: () => boolean;
  /** A person talks to the device, or did just now. */
  readonly talking: () => boolean;
  /** Something was asked that is not answered yet. */
  readonly answering: () => boolean;
  /** What is said when a timer runs out. */
  readonly timerWords: () => { readonly text: string; readonly lang: Locale } | undefined;
  readonly said: (noticeId: string) => void;
  /** A timer rings from now on, also between two chimes; or no longer. */
  readonly rings?: ((on: boolean) => void) | undefined;
  /** The timers that ran when the door ended, and what is told of each change of them. All on `nowMs`'s clock. */
  readonly kept?: { readonly dueMs: readonly number[]; readonly changed: (dueMs: readonly number[]) => void } | undefined;
  readonly log: (line: string) => void;
  /** On a clock that never goes back. */
  readonly nowMs: () => number;
}

export interface BoardBells {
  /** Does what an answer of the owner's says of timers, and plays the tone of one that has no words. */
  readonly take: (effects: readonly DeviceEffect[]) => void;
  /** Says a reminder once it is quiet; one it was given before is let go. */
  readonly remind: (reminder: Reminder) => void;
  /** The reminder was answered on a screen: it is not said, or not to its end. */
  readonly settled: (noticeId: string) => void;
  /** Says what the card asks that is up now, once nobody talks; nothing more of the one before it, which is over. */
  readonly card: (asks: Asks | undefined) => void;
  /**
   * Says what a chat has the device say, once it is quiet and no later than `ttlMs` from now; `over` is told once how it
   * ended. Answers how to take it back.
   */
  readonly announce: (words: Asks, ttlMs: number, over: (how: Announced) => void) => () => void;
  /** Stops what rings, or the reminder or the chat's words that are said, and nothing else; whether one did. */
  readonly hush: () => boolean;
  /** A timer runs, or rings. */
  readonly waits: () => boolean;
  /** The device is gone for good: no timer of it will ring. */
  readonly forget: () => void;
  readonly close: () => void;
}

/** Words that a chat has the device say. */
interface Announcement {
  readonly words: Asks;
  readonly untilMs: number;
  readonly over: (how: Announced) => void;
}

interface Ring {
  /** How many ran out: one more begins it anew. */
  readonly count: number;
  chimes: number;
  nextMs: number;
  /** Set by its first sound. */
  untilMs: number | undefined;
  /** It was heard to ring, though another ran out since. */
  sounded: boolean;
  /** Take back what it says, the last of it first: the rest does not begin in between. */
  drops: (() => void)[];
}

export function boardBells({
  mouth,
  speaks,
  says,
  talking,
  answering,
  timerWords,
  said,
  rings,
  kept,
  log,
  nowMs,
}: BoardBellsOptions): BoardBells {
  /** When each runs out, in the order they were set. */
  let timers: number[] = kept?.dueMs.slice(-KEPT_MAX) ?? [];
  let told = [...timers];
  let ring: Ring | undefined;
  const reminders: (Reminder & { readonly sinceMs: number })[] = [];
  /** The one said last, or being said: the owner sends it again until it hears that it was. */
  let last: string | undefined;
  /** Takes back the one that is being said. */
  let dropReminder: (() => void) | undefined;
  /** What a card asks that was not said yet, and what takes back the words of one that was. */
  let asks: Asks | undefined;
  let dropCard = (): void => {};
  /** What chats have it say, in the order they asked. */
  const announced: Announcement[] = [];
  /** The one that is being said, and what takes it back. */
  let announcing: { readonly one: Announcement; readonly drop: () => void } | undefined;
  /** When somebody was last talking. */
  let talkedMs = Number.NEGATIVE_INFINITY;
  let looks: NodeJS.Timeout | undefined;
  let closed = false;

  const quiet = (now: number): boolean => {
    if (talking()) talkedMs = now;
    return Math.min(now - talkedMs, mouth.silentMs()) >= QUIET_MS;
  };
  /** Rings what ran out, and says when to look again. */
  const ringOut = (now: number): number => {
    timers = timers.filter((dueMs) => ring?.untilMs !== undefined || now - dueMs < LATE_MOST_MS);
    const over = timers.filter((dueMs) => dueMs <= now);
    if (over.length === 0) {
      ring = undefined;
      return Math.min(Number.POSITIVE_INFINITY, ...timers);
    }
    if (ring === undefined || ring.count < over.length)
      ring = {
        count: over.length,
        chimes: 0,
        nextMs: now,
        untilMs: undefined,
        sounded: ring?.sounded === true,
        drops: ring?.drops ?? [],
      };
    if (ring.untilMs !== undefined && now >= ring.untilMs) {
      // Nobody came.
      ring = undefined;
      timers = timers.filter((dueMs) => dueMs > now);
      return Math.min(Number.POSITIVE_INFINITY, ...timers);
    }
    if (now < ring.nextMs) return ring.nextMs;
    if (!speaks()) return now + SPEAKER_EVERY_MS;
    if (!quiet(now)) return now + LOOK_EVERY_MS;
    ring.sounded = true;
    const dropChime = mouth.say({ what: { sound: chime(TIMER_NOTES) } });
    ring.drops = [dropChime];
    const words = timerWords();
    if (words !== undefined && says() && ring.chimes % WORDS_EVERY === 0) ring.drops = [mouth.say({ what: words }), dropChime];
    ring.chimes += 1;
    ring.untilMs ??= now + RING_FOR_MS;
    ring.nextMs = now + RING_EVERY_MS;
    return ring.nextMs;
  };
  /** Says the next reminder, where nothing keeps it waiting, and says when to look again. */
  const remindNext = (now: number): number => {
    // One that could not be said for so long is in the app alone.
    while (reminders[0] !== undefined && now - reminders[0].sinceMs > REMINDER_LATE_GRACE_MS) reminders.shift();
    const [next] = reminders;
    if (next === undefined) return Number.POSITIVE_INFINITY;
    if (!speaks() || !says()) return now + SPEAKER_EVERY_MS;
    if (ring !== undefined || !quiet(now) || (answering() && now - next.sinceMs < ANSWER_WAIT_MS)) return now + LOOK_EVERY_MS;
    reminders.shift();
    const { noticeId, say: text, lang } = next;
    last = noticeId;
    const dropChime = mouth.say({ what: { sound: chime(REMINDER_NOTES) } });
    const dropWords = mouth.say({
      what: { text, lang },
      started: () => said(noticeId),
      over: ({ began }) => {
        dropReminder = undefined;
        // Nobody heard it: when the owner sends it again it is said.
        if (!began) last = undefined;
      },
    });
    dropReminder = () => {
      dropWords();
      dropChime();
    };
    return now + LOOK_EVERY_MS;
  };
  /** Says what a card asks: it waits for a person to have talked, and for nothing else. */
  const askNext = (now: number): number => {
    if (asks === undefined) return Number.POSITIVE_INFINITY;
    if (!speaks() || !says()) return now + SPEAKER_EVERY_MS;
    if (talking()) return now + LOOK_EVERY_MS;
    const { say: text, lang } = asks;
    asks = undefined;
    dropCard = mouth.say({ what: { text, lang } });
    return Number.POSITIVE_INFINITY;
  };
  /** Says the next of what chats have it say, and says when to look again. */
  const announceNext = (now: number): number => {
    while (announced[0] !== undefined && now >= announced[0].untilMs) announced.shift()?.over(speaks() && says() ? "late" : "mute");
    const [next] = announced;
    if (next === undefined) return Number.POSITIVE_INFINITY;
    if (!speaks() || !says() || ring !== undefined || answering() || !quiet(now)) return Math.min(next.untilMs, now + LOOK_EVERY_MS);
    announced.shift();
    const { words, over } = next;
    const dropChime = mouth.say({ what: { sound: chime(REMINDER_NOTES) } });
    const dropWords = mouth.say({
      what: { text: words.say, lang: words.lang },
      over: ({ whole, broken }) => {
        announcing = undefined;
        // One that went on with no speaker there was heard by nobody.
        over(broken === true || !speaks() ? "failed" : whole ? "whole" : "cut");
      },
    });
    announcing = {
      one: next,
      drop: () => {
        dropWords();
        dropChime();
      },
    };
    return now + LOOK_EVERY_MS;
  };
  /** Whether it was last told to ring. */
  let rang = false;
  const tellRings = (): void => {
    const on = ring?.sounded === true;
    if (on === rang) return;
    rang = on;
    rings?.(on);
  };
  const look = (): void => {
    clearTimeout(looks);
    if (closed) return;
    const now = nowMs();
    const next = Math.min(askNext(now), ringOut(now), remindNext(now), announceNext(now));
    tellRings();
    if (timers.length !== told.length || timers.some((dueMs, at) => dueMs !== told[at])) kept?.changed((told = [...timers]));
    if (next === Number.POSITIVE_INFINITY) return;
    looks = setTimeout(look, Math.min(SLEEP_MAX_MS, Math.max(1, next - nowMs())));
    looks.unref();
  };

  // Not before whoever has these has them.
  if (timers.length > 0) looks = setTimeout(look, 0).unref();
  return {
    take: (effects) => {
      for (const effect of effects) {
        if (effect.kind === "timer.set") {
          if (timers.length >= KEPT_MAX) log("a timer was not kept: as many as there may be run already");
          else timers.push(nowMs() + effect.seconds * 1_000);
        } else if (effect.kind === "timer.cancel") {
          // What rings, else the last one set: a ring nobody wanted costs less than one that never came.
          const now = nowMs();
          if (ring === undefined) timers.pop();
          else timers = timers.filter((dueMs) => dueMs > now);
          const drops = ring?.drops ?? [];
          ring = undefined;
          for (const drop of drops) drop();
        } else if (effect.kind === "chime" && speaks()) mouth.say({ what: { sound: chime(DONE_NOTES) } });
      }
      look();
    },
    remind: (reminder) => {
      const { noticeId } = reminder;
      if (noticeId === last || reminders.some((one) => one.noticeId === noticeId)) return;
      if (reminders.length >= KEPT_MAX) return log("too many reminders wait to be said: one is in the app alone");
      reminders.push({ ...reminder, sinceMs: nowMs() });
      look();
    },
    settled: (noticeId) => {
      const at = reminders.findIndex((one) => one.noticeId === noticeId);
      if (at >= 0) reminders.splice(at, 1);
      else if (noticeId === last) dropReminder?.();
    },
    card: (next) => {
      dropCard();
      dropCard = () => {};
      asks = next;
      look();
    },
    announce: (words, ttlMs, over) => {
      const one = { words, untilMs: nowMs() + ttlMs, over };
      announced.push(one);
      look();
      return () => {
        const at = announced.indexOf(one);
        if (at >= 0) announced.splice(at, 1);
        else if (announcing?.one === one) announcing.drop();
      };
    },
    hush: () => {
      const heard = ring?.sounded === true ? ring : undefined;
      if (heard === undefined && dropReminder === undefined && announcing === undefined) return false;
      dropReminder?.();
      announcing?.drop();
      if (heard !== undefined) {
        const now = nowMs();
        timers = timers.filter((dueMs) => dueMs > now);
        ring = undefined;
        for (const drop of heard.drops) drop();
      }
      look();
      return true;
    },
    waits: () => timers.length > 0,
    forget: () => {
      timers = [];
      ring = undefined;
      tellRings();
      kept?.changed([]);
    },
    close: () => {
      closed = true;
      clearTimeout(looks);
    },
  };
}

/** `notes`, in hertz, one after another: each is struck and dies away, in and out over 5 ms so that neither end clicks. */
function chime(notes: readonly number[]): Int16Array {
  const noteS = 0.16;
  const length = Math.round(LINK_SOUND_RATE * noteS);
  return Int16Array.from({ length: notes.length * length }, (_, at) => {
    const t = (at % length) / LINK_SOUND_RATE;
    const shape = Math.exp(-t * 8) * Math.min(1, t / 0.005) * Math.min(1, (noteS - t) / 0.005);
    return Math.round(32_767 * 0.6 * shape * Math.sin(2 * Math.PI * (notes[Math.floor(at / length)] ?? 0) * t));
  });
}

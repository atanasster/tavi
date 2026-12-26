import { LINK_SOUND_RATE } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { errorMessage } from "@tavi/contracts/util";

import { growingSound, linkSound, type GrowingSound } from "./sound.js";
import type { Speaking } from "./speech.js";

/**
 * What the speakers of one device's boards say, one thing after another and each whole. While one sounds the next is
 * made, and the rest waits as words. Every speaker of the device is sent the same, a little ahead of what has sounded:
 * a timer here may run late, and a board that has run out falls silent in the middle of a word.
 */

/** A frame, 20 ms, in samples. */
const FRAME = LINK_SOUND_RATE / 50;
const TICK_MS = 20;
/** How far ahead a board is sent, in samples: 300 ms, of the second it is to have room for. */
const AHEAD = (LINK_SOUND_RATE * 300) / 1_000;
/** How many things are made at once: the one that sounds, and the one after it. */
const SLOTS = 2;

/** A speaker of a board. */
export interface Speaker {
  /** Plays a frame of sound; `last` when silence follows. */
  readonly play: (sound: Uint8Array, last: boolean) => void;
  /** Drops what it was sent and has not played. */
  readonly hush: () => void;
}

/** Words to be said, or a sound that is made already, and what becomes of it: told as a person hears it, not as it is sent. */
export interface ToSay {
  readonly what: { readonly text: string; readonly lang: Locale } | { readonly sound: Int16Array };
  readonly started?: () => void;
  /** All of its sound is made, with `chars` of its words said by now. */
  readonly made?: (sound: Int16Array, chars: number) => void;
  /** Once, whatever became of it. */
  readonly over?: (how: SaidSoFar) => void;
}

export interface SaidSoFar {
  readonly began: boolean;
  /** It was said to its end. */
  readonly whole: boolean;
  /** It could not all be made into sound. */
  readonly broken?: true;
  /** How much of its words was said, in UTF-16 units: to the end of a clause. */
  readonly chars: number;
}

export interface BoardMouth {
  /** How long nothing has sounded, in milliseconds: 0 while something does, or waits to. */
  readonly silentMs: () => number;
  /**
   * Says it, after what was to be said before it. What cannot be made into sound is let go. What it answers takes it
   * back: it stops when it sounds, is not said when it waits, and nothing else is lost.
   */
  readonly say: (one: ToSay) => () => void;
  /** Stops at once, and lets go of all that waits. */
  readonly hush: () => void;
}

export interface BoardMouthOptions {
  readonly speakers: () => readonly Speaker[];
  /** What makes words into sound. */
  readonly speech: Speaking;
  /** It begins to sound, or is silent again. */
  readonly saw: (sounds: boolean) => void;
  readonly log: (line: string) => void;
  /** On a clock that never goes back. */
  readonly nowMs: () => number;
}

/** Something that is being made, or sounds. */
interface Item {
  readonly one: ToSay;
  readonly sound: GrowingSound;
  /** How much of its text was said by where in its sound. */
  readonly marks: { readonly at: number; readonly chars: number }[];
  /** No more of it is made; and that was not all of it. */
  whole: boolean;
  broken: boolean;
  drop: () => void;
  /** How much of it was sent. */
  sent: number;
  /** Where it begins in what was sent since it was last silent. */
  from: number | undefined;
  started: boolean;
}

const allSent = ({ whole, sent, sound }: Item): boolean => whole && sent >= sound.length();

export function boardMouth({ speakers, speech, saw, log, nowMs }: BoardMouthOptions): BoardMouth {
  let waiting: ToSay[] = [];
  /** In the order they sound. */
  let items: Item[] = [];
  /** What was sent since it was last silent, and when the first of that sounds. */
  let sent = 0;
  let sinceMs = 0;
  let ticks: NodeJS.Timeout | undefined;
  let silentSinceMs = Number.NEGATIVE_INFINITY;
  let sounds = false;

  const make = (one: ToSay): Item => {
    const item: Item = {
      one,
      sound: growingSound("sound" in one.what ? one.what.sound.length : LINK_SOUND_RATE),
      marks: [],
      whole: false,
      broken: false,
      drop: () => {},
      sent: 0,
      from: undefined,
      started: false,
    };
    const add = (samples: Int16Array): void => item.sound.add(samples.length, (index) => samples[index] ?? 0);
    const whole = (): void => {
      item.whole = true;
      one.made?.(item.sound.part(0, item.sound.length()), charsOf(item));
    };
    if ("sound" in one.what) {
      add(one.what.sound);
      whole();
      return item;
    }
    const { done, drop } = speech.say(one.what.text, one.what.lang, ({ samples, chars, last }) => {
      add(samples);
      item.marks.push({ at: item.sound.length(), chars });
      if (last) whole();
    });
    item.drop = drop;
    done.catch((error: unknown) => {
      // What there is of it is said.
      [item.whole, item.broken] = [true, true];
      log(`something was not said aloud: ${errorMessage(error)}`);
    });
    return item;
  };
  /** Begins to make what is said after what sounds. */
  const fill = (): void => {
    while (items.filter((item) => !allSent(item)).length < SLOTS) {
      const next = waiting.shift();
      if (next === undefined) return;
      items.push(make(next));
    }
  };
  /** How much of what was sent has sounded. */
  const sounded = (): number => Math.min(sent, Math.floor(((nowMs() - sinceMs) * LINK_SOUND_RATE) / 1_000));
  const charsOf = ({ from, marks }: Item): number =>
    from === undefined ? 0 : (marks.findLast(({ at }) => at <= sounded() - from)?.chars ?? 0);
  const over = (item: Item, whole: boolean): void =>
    item.one.over?.({
      began: item.started,
      whole: whole && !item.broken,
      chars: charsOf(item),
      ...(item.broken ? { broken: true } : {}),
    });
  const play = (sound: Uint8Array, last: boolean): void => {
    for (const speaker of speakers()) speaker.play(sound, last);
  };
  /** Sends what is made, as far ahead as it may be. */
  const send = (): void => {
    // Nothing was left to sound: what comes next begins now.
    if (((nowMs() - sinceMs) * LINK_SOUND_RATE) / 1_000 > sent) sinceMs = nowMs() - (sent * 1_000) / LINK_SOUND_RATE;
    for (const item of items) {
      while (!allSent(item)) {
        if (sent - sounded() >= AHEAD) return;
        // Part of a frame waits for the rest of it, but at the end of what is said: silence fills that one.
        if (!item.whole && item.sound.length() - item.sent < FRAME) return;
        const frame = new Int16Array(FRAME);
        frame.set(item.sound.part(item.sent, item.sent + FRAME));
        item.from ??= sent;
        item.sent += FRAME;
        if (!sounds) saw(true);
        sounds = true;
        play(linkSound(frame), false);
        sent += FRAME;
      }
    }
  };
  /** Tells what a person has heard by now. */
  const tell = (): void => {
    const at = sounded();
    for (const item of [...items]) {
      const { one, from } = item;
      if (from !== undefined && at < from) return;
      if (from !== undefined && !item.started) {
        item.started = true;
        one.started?.();
      }
      if (!allSent(item) || (from !== undefined && at < from + item.sent)) return;
      items = items.filter((other) => other !== item);
      over(item, true);
    }
  };
  const silent = (): void => {
    clearInterval(ticks);
    ticks = undefined;
    [sent, sinceMs] = [0, 0];
    silentSinceMs = nowMs();
    if (sounds) saw(false);
    sounds = false;
  };
  const step = (): void => {
    fill();
    send();
    tell();
    if (items.length > 0 || waiting.length > 0) return;
    if (sent > 0) play(linkSound(new Int16Array(FRAME)), true);
    silent();
  };

  /** Has the speakers drop what they were sent and have not played: it is sent again, but for what is taken back. */
  const rewind = (): void => {
    const at = Math.ceil(sounded() / FRAME) * FRAME;
    for (const speaker of speakers()) speaker.hush();
    for (const item of items) {
      if (item.from === undefined) continue;
      if (item.from >= at) [item.from, item.sent] = [undefined, 0];
      else item.sent = Math.min(item.sent, at - item.from);
    }
    sent = at;
  };
  const takeBack = (one: ToSay): void => {
    if (waiting.includes(one)) {
      waiting = waiting.filter((other) => other !== one);
      one.over?.({ began: false, whole: false, chars: 0 });
      return;
    }
    const item = items.find((other) => other.one === one);
    if (item === undefined) return;
    item.drop();
    over(item, false);
    if (item.from !== undefined) rewind();
    items = items.filter((other) => other !== item);
    if (items.length > 0 || waiting.length > 0) step();
    else silent();
  };

  return {
    silentMs: () => (ticks === undefined ? nowMs() - silentSinceMs : 0),
    say: (one) => {
      waiting.push(one);
      if (ticks !== undefined) fill();
      else {
        ticks = setInterval(step, TICK_MS);
        ticks.unref();
        step();
      }
      return () => takeBack(one);
    },
    hush: () => {
      if (ticks === undefined) return;
      const [begun, unbegun] = [items, waiting];
      [items, waiting] = [[], []];
      if (sent > 0) for (const speaker of speakers()) speaker.hush();
      for (const item of begun) {
        item.drop();
        over(item, false);
      }
      for (const one of unbegun) one.over?.({ began: false, whole: false, chars: 0 });
      silent();
    },
  };
}

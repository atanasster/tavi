import { DISPLAY_MAX_TTL_MS } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import type { DisplayHub } from "./display-hub.js";
import { speechChunkId } from "./speech-track.js";

/**
 * The captions of the device's scene. The agent's: each chunk of the reply is remembered as it goes to the device
 * and shown as it begins to sound (`device spoken`'s `started`), with the speech track's chunk id, so a sentence
 * appears as it is heard. The person's: their words as they are heard (`partial`) and as they end (the utterance),
 * private. A barge-in shows of the chunk being said only the part the person heard, and nothing of what was not.
 */

/** How long a caption stays, past the time it takes to say: long enough to read the end. */
const CAPTION_LINGER_MS = 2_500;
/** About how long a character takes to say: a chunk's caption stays at least this long a character. */
const CAPTION_MS_PER_CHAR = 70;
/** How long the person's words stay once heard, and while still being heard. */
const PERSON_FINAL_MS = 5_000;
const PERSON_PARTIAL_MS = 3_000;
/** How many chunks sent and not yet sounding are remembered: the rest of a reply cut short is forgotten. */
const REMEMBERED_CHUNKS = 32;

const ELLIPSIS = "…";

interface HeardChunk {
  readonly taskId: string;
  readonly chunkIndex: number;
  /** How many characters of the chunk the person heard; none, all of it. */
  readonly chars?: number | undefined;
}

export interface DisplayCaptions {
  /** A chunk of `taskId`'s reply went to the device: remembered, shown once it sounds. */
  /** `turn`: the task's spoken turn (`speechChunkId`), so a caption names the same chunk as its speech track. */
  sent(taskId: string, chunkIndex: number, text: string, lang: Locale, turn?: number): void;
  /** The chunk began to sound: its caption is shown. */
  started(taskId: string, chunkIndex: number): void;
  /** The person's words: as heard so far (`final` false) or as said. Private. */
  person(text: string, lang: Locale, final: boolean): void;
  /** The person talked over the reply: only what they heard of the chunk being said stays, and nothing after it. */
  bargeIn(heard?: HeardChunk): void;
}

const keyOf = (taskId: string, chunkIndex: number) => `${taskId}\u0000${String(chunkIndex)}`;

/** How long a caption of `text` stays: the time to say it, and to read its end. */
export function captionTtlMs(text: string): number {
  return Math.min(DISPLAY_MAX_TTL_MS, text.length * CAPTION_MS_PER_CHAR + CAPTION_LINGER_MS);
}

/** `text` cut to what was heard of it, `chars` characters, at a word, an ellipsis where it was cut. */
export function heardPart(text: string, chars: number): string {
  if (chars >= text.length) return text;
  const said = text.slice(0, Math.max(0, chars));
  // Cut inside a word: that word was not heard whole.
  const atWord = /\s/u.test(text.charAt(chars)) ? said : said.replace(/\S*$/u, "");
  const kept = atWord.trimEnd();
  return kept === "" ? "" : `${kept}${ELLIPSIS}`;
}

export function createDisplayCaptions(hub: DisplayHub): DisplayCaptions {
  const pending = new Map<string, { readonly text: string; readonly lang: Locale; readonly turn: number }>();
  let shown:
    | { readonly taskId: string; readonly chunkIndex: number; readonly text: string; readonly lang: Locale; readonly turn: number }
    | undefined;

  const show = (taskId: string, chunkIndex: number, text: string, lang: Locale, ttlMs: number, turn: number) => {
    hub.dispatch({
      kind: "caption",
      atMs: hub.now(),
      speaker: "agent",
      text,
      lang,
      final: true,
      ttlMs,
      chunkId: speechChunkId(taskId, chunkIndex, turn),
    });
  };

  return {
    sent(taskId, chunkIndex, text, lang, turn = 0) {
      if (text.trim() === "") return;
      pending.set(keyOf(taskId, chunkIndex), { text, lang, turn });
      if (pending.size > REMEMBERED_CHUNKS) pending.delete(pending.keys().next().value as string);
    },
    started(taskId, chunkIndex) {
      const key = keyOf(taskId, chunkIndex);
      const chunk = pending.get(key);
      if (chunk === undefined) return;
      pending.delete(key);
      shown = { taskId, chunkIndex, ...chunk };
      show(taskId, chunkIndex, chunk.text, chunk.lang, captionTtlMs(chunk.text), chunk.turn);
    },
    person(text, lang, final) {
      const said = text.trim();
      if (said === "") return;
      hub.dispatch({
        kind: "caption",
        atMs: hub.now(),
        speaker: "person",
        text: said,
        lang,
        final,
        ttlMs: final ? PERSON_FINAL_MS : PERSON_PARTIAL_MS,
        private: true,
      });
    },
    bargeIn(heard) {
      // Nothing not yet sounding is shown after this.
      pending.clear();
      const current = shown;
      shown = undefined;
      if (current === undefined || heard === undefined) return;
      if (heard.taskId !== current.taskId || heard.chunkIndex !== current.chunkIndex) return;
      // The person's own words may stand in its place already: they stay.
      if (hub.state.caption?.shown.chunkId !== speechChunkId(current.taskId, current.chunkIndex, current.turn)) return;
      const part = heard.chars === undefined ? current.text : heardPart(current.text, heard.chars);
      if (part === current.text) return;
      if (part === "") hub.dispatch({ kind: "clearCaption", atMs: hub.now() });
      else show(current.taskId, current.chunkIndex, part, current.lang, CAPTION_LINGER_MS, current.turn);
    },
  };
}

const captionsByRuntime = new WeakMap<object, DisplayCaptions>();

/** Each owner's captions, on its display hub. */
export function displayCaptionsOf(runtime: object, hub: DisplayHub): DisplayCaptions {
  let captions = captionsByRuntime.get(runtime);
  if (captions === undefined) {
    captions = createDisplayCaptions(hub);
    captionsByRuntime.set(runtime, captions);
  }
  return captions;
}

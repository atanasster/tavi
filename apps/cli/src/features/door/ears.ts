import { LINK_SOUND_RATE, type DevicePayload, type LinkHeader, type LinkServerMessage, type RecognitionHints } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { errorMessage } from "@tavi/contracts/util";

import { withHints } from "./hints.js";
import { growingSound, type GrowingSound } from "./sound.js";
import type { Hearing } from "./speech.js";

/**
 * What the boards of one device hear while a person holds a button to talk. The microphone is asked to stream as the
 * button goes down and to stop as it is let go; the words are made of the whole of it, once. Outside a turn no sound
 * is asked for, and what comes is dropped. Sound is in memory only, and only until its words are known.
 */

/** The longest a button is held to talk: what was said till then is heard. */
const TURN_MOST_MS = 38_000;
/** How long a turn still hears once its button is let go: its last word is on its way. */
const TAIL_MS = 120;
/** How long that is waited for: its last frame may come a little late, or not at all. */
const TAIL_WAIT_MS = 180;
/** How far ahead of the clock a board may be. What it sends faster than a microphone hears is no sound of the room's. */
const AHEAD_MS = 2_000;
/** The most turns whose words are being made out at once: a button pressed on and on waits for none. */
const MAKING_MAX = 4;

const samplesIn = (ms: number): number => (ms * LINK_SOUND_RATE) / 1_000;

/** A board, as far as this goes. */
export interface EarBoard {
  readonly send: (message: LinkServerMessage) => void;
}

/** A turn's words, for the owner. */
export interface HeardTurn {
  readonly text: string;
  readonly lang: Locale;
  readonly timing: Pick<Extract<DevicePayload, { readonly action: "timing" }>, "endpointMs" | "sttMs">;
  /** When the turn was over, and how many presses there had been by then. */
  readonly endedMs: number;
  readonly presses: number;
}

/** What is seen of a turn: it is listened to, its words are being made out, or it is over, lost, or was not listened to since the device is muted. */
export type EarsSeen = "listens" | "makes-out" | "over" | "lost" | "muted";

export interface BoardEarsOptions<Board extends EarBoard> {
  /** The microphone a turn is heard with that `board`'s button begins, by its slot there: its own, else another of the device's. */
  readonly microphone: (board: Board) => { readonly board: Board; readonly slot: number } | undefined;
  /** What makes sound into words; nothing while there is none. */
  readonly speech: () => Hearing | undefined;
  readonly muted: () => boolean;
  readonly hints: () => RecognitionHints | undefined;
  readonly presses: () => number;
  /** Words were said, at `board`: until the owner has said what becomes of them. */
  readonly heard: (words: HeardTurn, board: Board) => Promise<void>;
  readonly saw: (turn: object, seen: EarsSeen) => void;
  readonly log: (line: string) => void;
  /** On a clock that never goes back. */
  readonly nowMs: () => number;
}

export interface BoardEars<Board extends EarBoard> {
  /** `button` of `board` is down: a turn begins, or the one just let go goes on. False when nothing can listen. */
  readonly down: (board: Board, button: string) => boolean;
  /** It is let go; not `talked` when that was a tap, at which nothing was said. */
  readonly up: (board: Board, button: string, talked: boolean) => void;
  readonly frame: (board: Board, header: LinkHeader, payload: Uint8Array) => void;
  /** Ends the turn unheard: the device is muted. */
  readonly drop: () => void;
  /** The board is gone. */
  readonly left: (board: Board) => void;
  readonly listens: () => boolean;
}

interface Turn<Board> {
  /** Whose button is held, and which. */
  readonly holder: Board;
  readonly button: string;
  readonly microphone: { readonly board: Board; readonly slot: number };
  readonly speech: Hearing;
  readonly beganMs: number;
  readonly sound: GrowingSound;
  /** How much more it takes, once its button was let go. */
  takes: number | undefined;
  /** Something was said before the finger slipped. */
  talked: boolean;
  /** Ends it, at its longest or its tail's end. */
  ends: NodeJS.Timeout;
}

export function boardEars<Board extends EarBoard>({
  microphone,
  speech,
  muted,
  hints,
  presses,
  heard,
  saw,
  log,
  nowMs,
}: BoardEarsOptions<Board>): BoardEars<Board> {
  let turn: Turn<Board> | undefined;
  let making = 0;

  const after = (ms: number, work: () => void): NodeJS.Timeout => {
    const timer = setTimeout(work, ms);
    timer.unref();
    return timer;
  };
  /** The turn is over: its microphone stops. */
  const close = (): Turn<Board> | undefined => {
    const over = turn;
    if (over === undefined) return undefined;
    clearTimeout(over.ends);
    turn = undefined;
    over.microphone.board.send({ type: "listen", on: false });
    return over;
  };
  const drop = (): void => {
    const over = close();
    if (over !== undefined) saw(over, "over");
  };
  /** The turn is over, and its words are made out. */
  const finish = (): void => {
    const over = close();
    if (over !== undefined) void words(over);
  };
  const words = async (over: Turn<Board>): Promise<void> => {
    const { speech: by, holder, sound } = over;
    const samples = sound.length();
    if (samples === 0) return saw(over, "over");
    if (making >= MAKING_MAX) return saw(over, "lost");
    making += 1;
    saw(over, "makes-out");
    const from = nowMs();
    const before = presses();
    try {
      const { text, lang, voicedMs = 0 } = await by.hear(sound.part(0, samples));
      if (lang !== undefined && text !== "") {
        const timing = {
          endpointMs: Math.max(0, Math.round((samples * 1_000) / LINK_SOUND_RATE - voicedMs)),
          sttMs: Math.round(nowMs() - from),
        };
        await heard({ text: withHints(text, lang, hints() ?? { phrases: [] }), lang, timing, endedMs: from, presses: before }, holder);
      }
      saw(over, "over");
    } catch (error) {
      log(`a turn was not heard: ${errorMessage(error)}`);
      saw(over, "lost");
    } finally {
      making -= 1;
    }
  };

  return {
    down: (board, button) => {
      if (muted()) {
        saw({}, "muted");
        return false;
      }
      if (turn !== undefined) {
        // Down again before its turn has closed is a finger that slipped. The board has stopped its microphone by itself.
        if (turn.holder === board && turn.button === button && turn.takes !== undefined) {
          clearTimeout(turn.ends);
          turn.takes = undefined;
          turn.ends = after(Math.max(0, turn.beganMs + TURN_MOST_MS - nowMs()), finish);
          turn.microphone.board.send({ type: "listen", on: true });
        }
        return true;
      }
      const with_ = microphone(board);
      const by = with_ === undefined ? undefined : speech();
      if (with_ === undefined || by === undefined) return false;
      turn = {
        holder: board,
        button,
        microphone: with_,
        speech: by,
        beganMs: nowMs(),
        sound: growingSound(LINK_SOUND_RATE),
        takes: undefined,
        talked: false,
        ends: after(TURN_MOST_MS, finish),
      };
      with_.board.send({ type: "listen", on: true });
      saw(turn, "listens");
      return true;
    },
    up: (board, button, talked) => {
      if (turn?.holder !== board || turn.button !== button || turn.takes !== undefined) return;
      turn.talked ||= talked;
      if (!turn.talked) return drop();
      clearTimeout(turn.ends);
      turn.takes = samplesIn(TAIL_MS);
      turn.ends = after(TAIL_WAIT_MS, finish);
    },
    frame: (board, { slot, last }, payload) => {
      if (turn?.microphone.board !== board || turn.microphone.slot !== slot) return;
      const most = samplesIn(nowMs() - turn.beganMs + AHEAD_MS) - turn.sound.length();
      const takes = Math.floor(Math.max(0, Math.min(payload.byteLength / 2, most, turn.takes ?? Number.POSITIVE_INFINITY)));
      // Copied one by one: what a frame came in may begin at an odd byte.
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      turn.sound.add(takes, (at) => view.getInt16(at * 2, true));
      if (turn.takes === undefined) return;
      turn.takes -= takes;
      if (turn.takes <= 0 || last) finish();
    },
    drop,
    left: (board) => {
      if (turn === undefined) return;
      // With its button down, or with the microphone, goes the end of what was being said.
      if (turn.microphone.board === board || (turn.holder === board && turn.takes === undefined)) drop();
    },
    listens: () => turn !== undefined,
  };
}

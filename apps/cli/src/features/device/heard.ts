/**
 * What a spoken device said of each Home turn's reply, and what the person heard of it before talking over it.
 * Each `speech.chunk` sent is noted with where it ends in its model call's text; the device reports how far it
 * has said it (`device spoken`, or an `interrupt`'s `heard`). A barge-in cuts the reply there:
 *
 * - the model's context keeps only what was heard: the next turn's admission rewrites each cut message
 *   (`assistant-<attemptId>`) to its heard part (`takeCorrection`);
 * - the chat's history keeps the whole text, marked heard to a number of characters (`TranscriptTurn.heard`);
 * - "repeat that" says again what was heard, not the words never said, read from that mark.
 *
 * Kept in memory for the owner's life, one turn per Home: a restart forgets it, and the reply stands whole.
 */

/** One chunk sent to the device, and where it ends in its model call's text and in the turn's text. */
export interface SpokenChunk {
  readonly attemptId: string;
  /** The words said. */
  readonly spoken: string;
  /** Where the chunk's words end in its model call's text. */
  readonly attemptEnd: number;
}

/** A place in a turn's speech: chunk `chunkIndex`, said to `chars` of its words (undefined: to its end). */
export interface SpokenPosition {
  readonly chunkIndex: number;
  readonly chars?: number | undefined;
}

/** What a cut reply leaves: each cut message's heard text, and the transcript's heard characters. */
export interface HeardCut {
  /** By model message id (`assistant-<attemptId>`): the text the person heard of it, `…` where a sentence was cut. */
  readonly messages: ReadonlyMap<string, string>;
  /** How many characters of the turn's text the person heard, its model calls' texts read in order. */
  readonly chars: number;
}

/** The turn a device subscription says: its chunks noted as they are sent, and its model calls' text as it streams. */
export interface SpokenTurn {
  /** A model call's text grew by `delta`. */
  text(attemptId: string, delta: string): void;
  /** A model call failed over: its text is not the reply's. Its chunks keep their places, as the device numbered them. */
  discard(attemptId: string): void;
  /** A chunk was sent: answers its `chunkIndex`. */
  chunk(chunk: SpokenChunk): number;
  /** The turn ended: every piece of it a voice can say was sent, so what follows its last chunk is not words. */
  end(): void;
}

export interface SpokenReplies {
  /** Starts noting the device turn `operationKey` admitted in `taskId` (Home): the one before it is let go. */
  begin(taskId: string, operationKey: string): SpokenTurn;
  /** The device said chunk `chunkIndex` to `chars` of it, or to its end (`done`). False for a turn or chunk it does not know. */
  played(taskId: string, position: SpokenPosition & { readonly done: boolean }): boolean;
  /**
   * The person talked over the reply at `at` (else where the device last said it stood): the reply is cut
   * there, its correction kept for the next admission. Undefined when nothing went unheard, or the turn is not known.
   */
  cut(taskId: string, at?: SpokenPosition): (HeardCut & { readonly operationKey: string }) | undefined;
  /** The cut messages' heard texts, once: what the next admission in `taskId` writes over them. */
  takeCorrection(taskId: string): ReadonlyMap<string, string> | undefined;
  /** The heard text of message `messageId` the next admission in `taskId` will write, left in place. */
  heardText(taskId: string, messageId: string): string | undefined;
  /** Lets go of `taskId`'s turn: one joined partway, whose start was not seen, stands whole. */
  forget(taskId: string): void;
  /** How many characters of the turn `operationKey` admitted were heard, when it was cut. */
  heardChars(taskId: string, operationKey: string): number | undefined;
}

/** The longest a cut moves back to a word's start, in characters. */
const WORD_BACKOFF_CHARS = 40;

interface TurnRecord {
  readonly operationKey: string;
  readonly chunks: SpokenChunk[];
  /** Each model call's text so far, in the order they began. */
  readonly texts: Map<string, string>;
  /** How far the device has said it, by its reports. */
  played: { chunkIndex: number; chars: number | undefined } | undefined;
  /** The turn ended, every chunk of it sent. */
  ended: boolean;
  cut: (HeardCut & { readonly operationKey: string }) | undefined;
}

/** `text` cut at `at`, moved back to the start of the word it falls in (by at most `WORD_BACKOFF_CHARS`). */
function atWord(text: string, at: number): number {
  if (at <= 0) return 0;
  if (at >= text.length || /\s/.test(text[at] ?? "")) return Math.min(at, text.length);
  for (let back = at; back > 0 && at - back <= WORD_BACKOFF_CHARS; back -= 1) if (/\s/.test(text[back - 1] ?? "")) return back;
  return at;
}

export function createSpokenReplies(): SpokenReplies {
  const turns = new Map<string, TurnRecord>();
  const corrections = new Map<string, ReadonlyMap<string, string>>();

  const heardOf = (turn: TurnRecord, at: SpokenPosition): HeardCut | undefined => {
    const { chunkIndex } = at;
    const chunk = turn.chunks[chunkIndex];
    if (chunk === undefined) return undefined;
    const whole = at.chars === undefined || at.chars >= chunk.spoken.length;
    // Heard whole, and the last chunk sent: nothing went unheard of what was said so far.
    const lastSent = chunkIndex === turn.chunks.length - 1;
    const attempts = [...turn.texts.keys()];
    const cutAttempt = attempts.indexOf(chunk.attemptId);
    // A chunk of a model call that failed over: that call's text is no longer the reply's, and nothing is cut.
    if (cutAttempt < 0) return undefined;
    const later = attempts.slice(cutAttempt + 1).some((attemptId) => (turn.texts.get(attemptId) ?? "").trim() !== "");
    const text = turn.texts.get(chunk.attemptId) ?? "";
    // Once the turn ended, what follows its last chunk (a code block, a table) was never to be said.
    if (whole && lastSent && (turn.ended || (chunk.attemptEnd >= text.trimEnd().length && !later))) return undefined;
    const previousEnd = turn.chunks.slice(0, chunkIndex).findLast((earlier) => earlier.attemptId === chunk.attemptId)?.attemptEnd ?? 0;
    const share = whole ? 1 : (at.chars ?? 0) / Math.max(1, chunk.spoken.length);
    const cutAt = whole ? chunk.attemptEnd : atWord(text, previousEnd + Math.round((chunk.attemptEnd - previousEnd) * share));
    const kept = text.slice(0, cutAt).trimEnd();
    const end = kept.length;
    const messages = new Map<string, string>();
    // A cut mid-sentence is marked, so the model reads it as cut; one at a sentence's end needs no mark.
    messages.set(`assistant-${chunk.attemptId}`, kept === "" || /[.!?…]["'”’»)\]]*$/u.test(kept) ? kept : `${kept}…`);
    for (const attemptId of attempts.slice(cutAttempt + 1)) messages.set(`assistant-${attemptId}`, "");
    const before = attempts.slice(0, cutAttempt).reduce((sum, attemptId) => sum + (turn.texts.get(attemptId) ?? "").length, 0);
    return { messages, chars: before + end };
  };

  return {
    begin(taskId, operationKey) {
      const turn: TurnRecord = { operationKey, chunks: [], texts: new Map(), played: undefined, ended: false, cut: undefined };
      turns.set(taskId, turn);
      return {
        text(attemptId, delta) {
          turn.texts.set(attemptId, (turn.texts.get(attemptId) ?? "") + delta);
        },
        discard(attemptId) {
          turn.texts.delete(attemptId);
        },
        chunk(chunk) {
          turn.chunks.push(chunk);
          return turn.chunks.length - 1;
        },
        end() {
          turn.ended = true;
        },
      };
    },
    played(taskId, position) {
      const turn = turns.get(taskId);
      if (turn === undefined || turn.chunks[position.chunkIndex] === undefined) return false;
      const chars = position.done ? undefined : (position.chars ?? 0);
      const previous = turn.played;
      // Reports may arrive out of order: the furthest one stands.
      if (
        previous === undefined ||
        position.chunkIndex > previous.chunkIndex ||
        (position.chunkIndex === previous.chunkIndex && previous.chars !== undefined && (chars === undefined || chars > previous.chars))
      )
        turn.played = { chunkIndex: position.chunkIndex, chars };
      return true;
    },
    cut(taskId, at) {
      const turn = turns.get(taskId);
      if (turn === undefined || turn.chunks.length === 0) return undefined;
      // Nothing reported: every chunk sent counts as said, as before the device could say how far it got.
      const position = at ?? turn.played ?? { chunkIndex: turn.chunks.length - 1 };
      const heard = heardOf(turn, position);
      if (heard === undefined) return undefined;
      turn.cut = { ...heard, operationKey: turn.operationKey };
      corrections.set(taskId, heard.messages);
      return turn.cut;
    },
    forget(taskId) {
      turns.delete(taskId);
      corrections.delete(taskId);
    },
    takeCorrection(taskId) {
      const correction = corrections.get(taskId);
      corrections.delete(taskId);
      return correction;
    },
    heardText(taskId, messageId) {
      return corrections.get(taskId)?.get(messageId);
    },
    heardChars(taskId, operationKey) {
      const cut = turns.get(taskId)?.cut;
      return cut?.operationKey === operationKey ? cut.chars : undefined;
    },
  };
}

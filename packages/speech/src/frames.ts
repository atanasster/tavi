/**
 * What the speech child and whoever runs it say to each other, over the child's standard input and output: frames of a
 * JSON message and the sound that goes with it. Shared by both ends, and imports nothing.
 *
 * A frame is the length of the message in bytes (4, little-endian), the length of the sound (4), the message as UTF-8
 * JSON, and the sound: 16-bit little-endian samples of one channel, at `SPEECH_RATE` unless its message names another
 * rate.
 */

/** The rate a sound here has when its message names none, as a board's microphone and speaker do. */
export const SPEECH_RATE = 16_000;
/** The longest message, in bytes: a sentence and its frame, with room to spare. */
const MAX_MESSAGE_BYTES = 64 * 1024;
/**
 * The longest sound, in bytes: about four minutes at `SPEECH_RATE`, more than the longest turn or clause makes; at a voice's
 * own rate, less by as much as that rate is higher, and a clause past it is refused.
 */
export const MAX_SOUND_BYTES = 8 * 1024 * 1024;
/** The longest text said at once, in characters. */
export const MAX_SAY_CHARS = 2_000;

/** The languages it hears and speaks. */
export type SpeechLanguage = "bg" | "en";

/** To the child. */
export type SpeechRequest =
  /** The sound of one turn, whole: answered by `heard`. */
  | { readonly t: "hear"; readonly id: number }
  /**
   * Answered by one `clause` or more, the last marked. `voice`: one of its own name that speaks `lang`, else the language's.
   * `ahead`: made before it is needed, after whatever is wanted now. `rate`: the sound as the voice makes it, at the rate
   * it was trained for, which each clause then names; without it, at `SPEECH_RATE`.
   */
  | {
      readonly t: "say";
      readonly id: number;
      readonly lang: SpeechLanguage;
      readonly voice?: string;
      readonly text: string;
      readonly ahead?: true;
      readonly rate?: "voice";
    }
  /** Nobody waits for this one any more: nothing is answered. */
  | { readonly t: "drop"; readonly id: number };

/** From the child. */
export type SpeechAnswer =
  /** It hears now, or has loaded all it has when it was given no recogniser. Sent once, first; its voices load when they are first asked for. */
  | { readonly t: "ready" }
  /** The words of a turn, empty when nobody spoke, and what they are written in, when they have a letter. */
  | { readonly t: "heard"; readonly id: number; readonly text: string; readonly lang?: SpeechLanguage; readonly voicedMs?: number }
  /** The sound of one clause, and how much of the text was said when it ends, in UTF-16 units. `rate`: its samples' rate, when the voice's own was asked for. */
  | { readonly t: "clause"; readonly id: number; readonly chars: number; readonly last: boolean; readonly rate?: number }
  /** It could not do what `id` asked, and why; it goes on. */
  | { readonly t: "refused"; readonly id: number; readonly message: string }
  /** It cannot start: what is missing. It ends after this. */
  | { readonly t: "failed"; readonly message: string };

const NO_SOUND = new Uint8Array(0);

export function encodeFrame(message: SpeechRequest | SpeechAnswer, sound: Uint8Array = NO_SOUND): Buffer {
  const text = Buffer.from(JSON.stringify(message), "utf8");
  if (text.length > MAX_MESSAGE_BYTES) throw new RangeError(`a message of ${String(text.length)} bytes is too long`);
  if (sound.length > MAX_SOUND_BYTES) throw new RangeError(`a sound of ${String(sound.length)} bytes is too long`);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(text.length, 0);
  head.writeUInt32LE(sound.length, 4);
  return Buffer.concat([head, text, sound]);
}

/** What went wrong, in a line that fits a frame. */
export const problemOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 1_000);

/** Reads frames out of a stream cut anywhere. Past a length that is no frame's, or a message that is no JSON, it reads no more. */
export class FrameReader {
  readonly #take: (message: unknown, sound: Buffer) => void;
  readonly #broken: (why: string) => void;
  #chunks: Buffer[] = [];
  #held = 0;
  #ended = false;

  constructor(take: (message: unknown, sound: Buffer) => void, broken: (why: string) => void) {
    this.#take = take;
    this.#broken = broken;
  }

  push(chunk: Buffer): void {
    if (this.#ended) return;
    this.#chunks.push(chunk);
    this.#held += chunk.length;
    for (;;) {
      if (this.#ended || this.#held < 8) return;
      const [first] = this.#chunks;
      const head = first !== undefined && first.length >= 8 ? first : this.#whole();
      const [text, sound] = [head.readUInt32LE(0), head.readUInt32LE(4)];
      if (text > MAX_MESSAGE_BYTES || sound > MAX_SOUND_BYTES || sound % 2 !== 0) return this.#end("a frame that is not one");
      const length = 8 + text + sound;
      if (this.#held < length) return;
      // Joined only now, once it is all there: a long sound comes in many pieces.
      const frame = this.#whole();
      const rest = frame.subarray(length);
      this.#chunks = rest.length === 0 ? [] : [rest];
      this.#held = rest.length;
      let message: unknown;
      try {
        message = JSON.parse(frame.toString("utf8", 8, 8 + text));
      } catch {
        return this.#end("a message that is not JSON");
      }
      this.#take(message, frame.subarray(8 + text, length));
    }
  }

  /** What is held, as one piece. */
  #whole(): Buffer {
    const [only] = this.#chunks;
    if (only !== undefined && this.#chunks.length === 1) return only;
    const whole = Buffer.concat(this.#chunks);
    this.#chunks = [whole];
    return whole;
  }

  #end(why: string): void {
    this.#ended = true;
    this.#chunks = [];
    this.#broken(why);
  }
}

/** 16-bit samples of a sound's bytes, whatever they are aligned to. */
export function samplesOf(sound: Uint8Array): Int16Array {
  const samples = new Int16Array(sound.length >> 1);
  const view = new DataView(sound.buffer, sound.byteOffset, samples.length * 2);
  for (let at = 0; at < samples.length; at += 1) samples[at] = view.getInt16(at * 2, true);
  return samples;
}

export function bytesOf(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let at = 0; at < samples.length; at += 1) view.setInt16(at * 2, samples[at] as number, true);
  return bytes;
}

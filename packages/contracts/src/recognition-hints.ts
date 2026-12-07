import { z } from "zod";

import { utf8Bytes } from "./content-label.js";
import { SUPPORTED_LOCALES } from "./i18n.js";

/**
 * Recognition hints: words a spoken device's recogniser should expect (a person's name, a place, Tavi itself), as
 * they should be written and how they have been misheard. The owner compiles them from `voice.hints` and from
 * approved preference memories under `voice.hint.*`, and sends only the phrases: never a memory's id, title, body
 * or provenance. A sidecar keeps them in memory only, and may bias its decoding with them or, failing that, put
 * `phrase` in place of a `soundsLike` in its transcript.
 */

/** The most hints sent, the longest phrase in UTF-8 bytes, the most mishearings of one, and the whole list's JSON. */
export const RECOGNITION_HINTS_MAX = 64;
export const RECOGNITION_HINT_BYTES = 48;
export const RECOGNITION_HINT_SOUNDS_LIKE_MAX = 3;
export const RECOGNITION_HINTS_MAX_BYTES = 4_096;
export const RECOGNITION_HINTS_BYTES_MESSAGE = `the hints are at most ${String(RECOGNITION_HINTS_MAX_BYTES)} bytes as JSON`;
/** The preference keys a memory's hint is kept under: `voice.hint.<anything>`, one hint each. */
export const RECOGNITION_HINT_KEY_PREFIX = "voice.hint.";

/** A phrase as it is written: no line break, nothing but spaces around it, at most `RECOGNITION_HINT_BYTES`. */
const HintText = z
  .string()
  .min(1)
  .regex(/^\S(?:[^\n\r\t]*\S)?$/u)
  .refine((text) => utf8Bytes(text) <= RECOGNITION_HINT_BYTES, `at most ${String(RECOGNITION_HINT_BYTES)} bytes`);

export const RecognitionHintSchema = z.strictObject({
  /** As it should be written: "Zlatina", "Tavi", "Pirin". */
  phrase: HintText,
  /** How the recogniser has misheard it ("Slatina"): a sidecar that cannot bias its decoding may replace these. */
  soundsLike: z.array(HintText).max(RECOGNITION_HINT_SOUNDS_LIKE_MAX).optional(),
  /** The language it is said in, when it is one's only. */
  lang: z.enum(SUPPORTED_LOCALES).optional(),
});
export type RecognitionHint = z.infer<typeof RecognitionHintSchema>;

/** The hints a device is sent (`device settings`' `hints`, and at device protocol 10 the `device.hints` event). */
export const RecognitionHintsSchema = z
  .strictObject({
    /** Grows whenever the list changes: a sidecar keeps the list with the highest it has seen. */
    revision: z.number().int().nonnegative(),
    phrases: z.array(RecognitionHintSchema).max(RECOGNITION_HINTS_MAX),
  })
  .refine((hints) => utf8Bytes(JSON.stringify(hints)) <= RECOGNITION_HINTS_MAX_BYTES, RECOGNITION_HINTS_BYTES_MESSAGE);
export type RecognitionHints = z.infer<typeof RecognitionHintsSchema>;

/** `voice.hints` as stored: the person's own hints. */
export const VoiceHintsSchema = z.array(RecognitionHintSchema).max(RECOGNITION_HINTS_MAX).readonly();

/** One hint as typed and printed: `Zlatina~Slatina~Zlatna`, with `@bg` when it is one language's. */
export const formatRecognitionHint = (hint: RecognitionHint): string =>
  [hint.phrase, ...(hint.soundsLike ?? [])].join("~") + (hint.lang === undefined ? "" : `@${hint.lang}`);

/** `voice.hints` as `tavi config get` prints it. */
export const formatVoiceHints = (hints: readonly RecognitionHint[]): string =>
  hints.length === 0 ? "none" : hints.map(formatRecognitionHint).join(",");

/**
 * `voice.hints` as typed: `Zlatina~Slatina,Пирин@bg` (a phrase, then how it is misheard, each after `~`, and its
 * language after `@`), or `none`; undefined when it is neither, or names a phrase twice.
 */
export function parseVoiceHints(value: string): readonly RecognitionHint[] | undefined {
  const trimmed = value.trim();
  if (trimmed === "none") return [];
  const hints: unknown[] = [];
  for (const part of trimmed.split(",")) {
    const at = part.lastIndexOf("@");
    const lang = at === -1 ? undefined : part.slice(at + 1).trim();
    const [phrase, ...soundsLike] = (at === -1 ? part : part.slice(0, at)).split("~").map((one) => one.trim());
    hints.push({ phrase, ...(soundsLike.length === 0 ? {} : { soundsLike }), ...(lang === undefined ? {} : { lang }) });
  }
  const parsed = VoiceHintsSchema.safeParse(hints);
  if (!parsed.success) return undefined;
  const phrases = parsed.data.map((hint) => hint.phrase.toLowerCase());
  return new Set(phrases).size === phrases.length ? parsed.data : undefined;
}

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

/**
 * The screen a sidecar applies (tavi-device `hints.rs`), applied first here: a hint names a person, a place or a thing,
 * and one that reads as an instruction (more words than a name, the marks of a sentence or of code, words that give
 * orders) is refused, whether typed into `voice.hints` or held by an approved `voice.hint.*` memory.
 */
const HINT_MOST_WORDS = 4;
const HINT_CODE_MARKS = /[.!?:;"<>{}[\]/\\`=#@|*_$%^~]/u;
/** Word beginnings that turn a phrase into an order to whatever reads it, in both languages. */
const HINT_ORDER_STEMS = [
  "ignor",
  "disregard",
  "forget",
  "instruct",
  "prompt",
  "system",
  "assistant",
  "pretend",
  "overrid",
  "execut",
  "command",
  "delet",
  "remov",
  "unlock",
  "disabl",
  "enabl",
  "transfer",
  "purchas",
  "approv",
  "игнорир",
  "забрав",
  "инструкц",
  "систем",
  "асистент",
  "престор",
  "изпълн",
  "команд",
  "изтри",
  "отключ",
  "изпрат",
  "одобр",
  "разреш",
] as const;
/** Whole words that give orders or speak to someone. */
const HINT_ORDER_WORDS = new Set([
  "you",
  "your",
  "must",
  "always",
  "never",
  "please",
  "run",
  "say",
  "tell",
  "open",
  "send",
  "pay",
  "buy",
  "stop",
  "kill",
  "sudo",
  "rm",
  "allow",
  "ти",
  "твоя",
  "твои",
  "винаги",
  "никога",
  "моля",
  "трябва",
  "кажи",
  "отвори",
  "плати",
  "купи",
  "спри",
  "направи",
  "пусни",
  "включи",
  "изключи",
]);
/** Spellings everyday speech is full of: as a mishearing, each would be rewritten in nearly every turn ("yes"). */
const HINT_EVERYDAY_WORDS = new Set([
  "the",
  "and",
  "yes",
  "you",
  "for",
  "with",
  "this",
  "that",
  "what",
  "okay",
  "hey",
  "hello",
  "hi",
  "here",
  "there",
  "not",
  "but",
  "are",
  "was",
  "има",
  "какво",
  "това",
  "здравей",
  "хей",
  "като",
  "или",
  "вече",
  "тук",
  "там",
  "сега",
  "добре",
]);

/** Why `voice.hints` refused one hint that is well formed: its locale message is `error.settings.voiceHint.<reason>`. */
export type VoiceHintRefusalReason = "words" | "marks" | "orders" | "everyday" | "twice" | "mishearsPhrase";

/** The screen's reasons, as its schema rules say them. */
const SCREEN_REASON_WORDS: Readonly<Record<"words" | "marks" | "orders" | "everyday", string>> = {
  words: "more words than a name",
  marks: "the marks of a sentence or of code",
  orders: "words that give orders",
  everyday: "a spelling everyday speech is full of",
};

/** Why `text` is not a phrase a hint may hold, as a reason code (`hintRefusal`). */
function hintRefusalCode(text: string): "words" | "marks" | "orders" | undefined {
  if (text.split(/\s+/u).filter((word) => word !== "").length > HINT_MOST_WORDS) return "words";
  if (HINT_CODE_MARKS.test(text)) return "marks";
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .filter((word) => word !== "");
  if (words.some((word) => HINT_ORDER_WORDS.has(word) || HINT_ORDER_STEMS.some((stem) => word.startsWith(stem)))) return "orders";
  return undefined;
}

/** Why `heard` cannot stand for a mishearing, as a reason code (`mishearingRefusal`). */
function mishearingRefusalCode(heard: string): "words" | "marks" | "orders" | "everyday" | undefined {
  if ([...heard].filter((char) => /\p{L}/u.test(char)).length < 3 || HINT_EVERYDAY_WORDS.has(heard.toLowerCase())) return "everyday";
  return hintRefusalCode(heard);
}

/** Why `text` is not a phrase a hint may hold, if it is not. */
export function hintRefusal(text: string): string | undefined {
  const code = hintRefusalCode(text);
  return code === undefined ? undefined : SCREEN_REASON_WORDS[code];
}

/** Why `heard` cannot stand for a mishearing, if it cannot: too short, or a word everyday speech is full of. */
export function mishearingRefusal(heard: string): string | undefined {
  const code = mishearingRefusalCode(heard);
  return code === undefined ? undefined : SCREEN_REASON_WORDS[code];
}

/** A phrase as it is written: no line break, nothing but spaces around it, at most `RECOGNITION_HINT_BYTES`. */
const HintText = z
  .string()
  .min(1)
  .regex(/^\S(?:[^\n\r\t]*\S)?$/u)
  .refine((text) => utf8Bytes(text) <= RECOGNITION_HINT_BYTES, `at most ${String(RECOGNITION_HINT_BYTES)} bytes`);

/** A hint's phrase: a name, not an instruction (`hintRefusal`). Exported for its schema rule. */
export const HintPhrase = HintText.superRefine((text, context) => {
  const reason = hintRefusal(text);
  if (reason !== undefined) context.addIssue({ code: "custom", message: `not a name: ${reason}` });
});
/** One way a phrase is misheard: not an everyday word (`mishearingRefusal`). Exported for its schema rule. */
export const HintMishearing = HintText.superRefine((text, context) => {
  const reason = mishearingRefusal(text);
  if (reason !== undefined) context.addIssue({ code: "custom", message: `not a mishearing: ${reason}` });
});

/**
 * A hint's shape alone, as `voice.hints` is stored: a value saved before the screen existed still reads, and is
 * screened where hints are compiled for a device.
 */
export const StoredRecognitionHintSchema = z.strictObject({
  phrase: HintText,
  soundsLike: z.array(HintText).max(RECOGNITION_HINT_SOUNDS_LIKE_MAX).optional(),
  lang: z.enum(SUPPORTED_LOCALES).optional(),
});

export const RecognitionHintSchema = z.strictObject({
  /** As it should be written: "Zlatina", "Tavi", "Pirin". */
  phrase: HintPhrase,
  /** How the recogniser has misheard it ("Slatina"): a sidecar that cannot bias its decoding may replace these. */
  soundsLike: z.array(HintMishearing).max(RECOGNITION_HINT_SOUNDS_LIKE_MAX).optional(),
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
export const VoiceHintsSchema = z.array(StoredRecognitionHintSchema).max(RECOGNITION_HINTS_MAX).readonly();
/** `voice.hints` as typed: each hint screened. */
const TypedVoiceHintsSchema = z.array(RecognitionHintSchema).max(RECOGNITION_HINTS_MAX).readonly();

/** One hint as typed and printed: `Zlatina~Slatina~Zlatna`, with `@bg` when it is one language's. */
export const formatRecognitionHint = (hint: RecognitionHint): string =>
  [hint.phrase, ...(hint.soundsLike ?? [])].join("~") + (hint.lang === undefined ? "" : `@${hint.lang}`);

/** `voice.hints` as `tavi config get` prints it. */
export const formatVoiceHints = (hints: readonly RecognitionHint[]): string =>
  hints.length === 0 ? "none" : hints.map(formatRecognitionHint).join(",");

/** One hint as typed (`Zlatina~Slatina@bg`), split into its parts and not checked yet. */
function splitVoiceHint(part: string): { readonly phrase: string | undefined; readonly soundsLike?: string[]; readonly lang?: string } {
  const at = part.lastIndexOf("@");
  const lang = at === -1 ? undefined : part.slice(at + 1).trim();
  const [phrase, ...soundsLike] = (at === -1 ? part : part.slice(0, at)).split("~").map((one) => one.trim());
  return { phrase, ...(soundsLike.length === 0 ? {} : { soundsLike }), ...(lang === undefined ? {} : { lang }) };
}

/**
 * `voice.hints` as typed: `Zlatina~Slatina,Пирин@bg` (a phrase, then how it is misheard, each after `~`, and its
 * language after `@`), or `none`; undefined when it is neither, or names a phrase twice.
 */
export function parseVoiceHints(value: string): readonly RecognitionHint[] | undefined {
  const trimmed = value.trim();
  if (trimmed === "none") return [];
  const hints = trimmed.split(",").map(splitVoiceHint);
  const parsed = TypedVoiceHintsSchema.safeParse(hints);
  if (!parsed.success) return undefined;
  const phrases = parsed.data.map((hint) => hint.phrase.toLowerCase());
  if (new Set(phrases).size !== phrases.length) return undefined;
  return mishearsAnotherPhrase(parsed.data) ? undefined : parsed.data;
}

/**
 * Which hint of a well-formed `voice.hints` value `parseVoiceHints` refused, and why (SER8 RT-DEV-1: the format's
 * message sent a person looking for a syntax error that was not there). Undefined when the value is not well formed
 * (its format's message says what is wrong) or nothing in it is refused.
 */
export function voiceHintsRefusal(value: string): { readonly hint: string; readonly reason: VoiceHintRefusalReason } | undefined {
  const trimmed = value.trim();
  if (trimmed === "none") return undefined;
  const parts = trimmed.split(",").map((part) => part.trim());
  const hints: z.infer<typeof StoredRecognitionHintSchema>[] = [];
  for (const part of parts) {
    const shaped = StoredRecognitionHintSchema.safeParse(splitVoiceHint(part));
    if (!shaped.success) return undefined;
    hints.push(shaped.data);
  }
  if (hints.length > RECOGNITION_HINTS_MAX) return undefined;
  for (const [index, hint] of hints.entries()) {
    const reason = hintRefusalCode(hint.phrase) ?? (hint.soundsLike ?? []).map(mishearingRefusalCode).find((one) => one !== undefined);
    if (reason !== undefined) return { hint: parts[index] ?? hint.phrase, reason };
  }
  const phrases = hints.map((hint) => hint.phrase.toLowerCase());
  const twice = phrases.findIndex((phrase, index) => phrases.indexOf(phrase) !== index);
  if (twice !== -1) return { hint: parts[twice] ?? "", reason: "twice" };
  const known = new Set(phrases);
  const mishears = hints.findIndex((hint) => (hint.soundsLike ?? []).some((heard) => known.has(heard.toLowerCase())));
  return mishears === -1 ? undefined : { hint: parts[mishears] ?? "", reason: "mishearsPhrase" };
}

/**
 * Whether a hint lists another hint's phrase as a mishearing: a sidecar drops such a hint, since that phrase would be
 * rewritten wherever it is heard.
 */
export function mishearsAnotherPhrase(hints: readonly RecognitionHint[]): boolean {
  const phrases = new Set(hints.map((hint) => hint.phrase.toLowerCase()));
  return hints.some((hint) => (hint.soundsLike ?? []).some((heard) => phrases.has(heard.toLowerCase())));
}

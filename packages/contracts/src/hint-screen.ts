/**
 * The words of the recognition-hint screen, apart from the schemas: the web canvas never screens a hint (the owner
 * does, where it compiles them and when `voice.hints` is set), so its build puts a stand-in in place of this module
 * (`apps/ui/vite.config.ts`) and these words, Bulgarian among them, stay out of its first load.
 */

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

/** Why `text` is not a phrase a hint may hold, as a reason code (`hintRefusal`). */
export function hintRefusalCode(text: string): "words" | "marks" | "orders" | undefined {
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
export function mishearingRefusalCode(heard: string): "words" | "marks" | "orders" | "everyday" | undefined {
  if ([...heard].filter((char) => /\p{L}/u.test(char)).length < 3 || HINT_EVERYDAY_WORDS.has(heard.toLowerCase())) return "everyday";
  return hintRefusalCode(heard);
}

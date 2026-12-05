/**
 * The mood a reply says it has, read off the front of the model's stream before
 * anything is spoken or shown. A reply may begin with one tag, one of the six
 * moods in exactly this form: `[happy]`. The reader takes it off and keeps the
 * mood; whatever else a model puts in a tag's place (`[Happy]`, `**[mood: sad]**`)
 * is taken off and keeps no mood, and a mood tag later in the reply is taken
 * out too. Text it is unsure of waits, a few characters at most, until it can
 * tell; nothing else is changed.
 */

/** The moods a tag may name: VRM's expression presets, as `EMBODIMENT_EXPRESSIONS` in `@tavi/contracts` has them. */
export const MOOD_TAG_MOODS = ["neutral", "happy", "sad", "angry", "relaxed", "surprised"] as const;
export type MoodTagMood = (typeof MOOD_TAG_MOODS)[number];

/** The line the voice prompt gains when its replies may carry a mood. */
export const MOOD_TAG_INSTRUCTION =
  "Begin every reply with one tag for the mood of your answer, exactly one of [neutral], [happy], [sad], [angry], [relaxed] or [surprised], in English and lower case whatever language you answer in. Write it once, first, and never anywhere else; never mention it, explain it or put any other word in square brackets.";

/** The most a tag's brackets may hold: longer, and the bracket is the reply's own. */
const TAG_INSIDE_MAX = 30;

/** Markdown and space a model may wrap around the tag at the front of its reply. */
const HEAD_TAG = /^[\s*_]*\[([^\]\n]{0,30})\][*_]*[ \t]*\n?[ \t]*/;
const HEAD_OPEN = /^[\s*_]*\[[^\]\n]{0,30}$/;
const HEAD_LEAD = /^[\s*_]*$/;
/** A first word, as a model that leaves the brackets off writes its tag: `neutral The time is…`. */
const HEAD_WORD = /^[\s*_]*(\p{L}{1,9})(?![\p{L}])/u;
/** What follows a bare mood word that makes it a tag: a colon, a full stop and the next sentence, a line's end, or the next word. */
const AFTER_BARE = /^[*_]*([:.]?)[ \t]*(\n|\S)/u;

function isMood(word: string): word is MoodTagMood {
  return (MOOD_TAG_MOODS as readonly string[]).includes(word);
}

/** The mood a tag names however it is written (`Happy`, `mood: happy`), or undefined. */
function namedMood(inside: string): MoodTagMood | undefined {
  const word = inside
    .trim()
    .toLowerCase()
    .replace(/^(mood|emotion|tone)\s*[:=]\s*/, "");
  return isMood(word) ? word : undefined;
}

/** Whether brackets hold a tag of any kind: a mood however written, or a model's own `[tag]` or `[mood]`. */
function isTagLabel(inside: string): boolean {
  return namedMood(inside) !== undefined || /^\s*(tag|mood|emotion)\s*$/i.test(inside);
}

/** Whether a tag cut off at the reply's end was on its way to naming a mood. */
function startsMood(inside: string): boolean {
  const word = inside
    .trimStart()
    .toLowerCase()
    .replace(/^(mood|emotion|tone)\s*[:=]\s*/, "");
  return word !== "" && MOOD_TAG_MOODS.some((mood) => mood.startsWith(word.trimEnd()));
}

/** Whether what is in the brackets at the front of a reply is a tag in a model's hand, not the reply's own words. */
function looksLikeTag(inside: string): boolean {
  return /^[\p{L}\s:=_-]{1,30}$/u.test(inside.trim());
}

export class MoodTagReader {
  /** Before the reply's first words, while a tag may still come. */
  #atHead = true;
  /** A tag was just taken off: the space after it is not spoken (any space at the front, only a line's within it). */
  #dropAfterTag: RegExp | undefined;
  /** Whether what was last spoken ended in a space. */
  #spokeSpace = false;
  #held = "";
  #mood: MoodTagMood | undefined;

  /** The mood the reply's tag named in its fixed form, once read. */
  get mood(): MoodTagMood | undefined {
    return this.#mood;
  }

  /** The text of `delta` that may be spoken now. */
  push(delta: string): string {
    this.#held += delta;
    return this.#atHead ? this.#head(false) : this.#body(false);
  }

  /** What is still held once the reply is over. */
  end(): string {
    return this.#atHead ? this.#head(true) : this.#body(true);
  }

  #head(ending: boolean): string {
    const tag = HEAD_TAG.exec(this.#held);
    if (tag !== null) {
      const inside = tag[1] ?? "";
      if (looksLikeTag(inside)) {
        this.#held = this.#held.slice(tag[0].length);
        this.#dropAfterTag = /^\s+/;
        if (isMood(inside)) this.#mood = inside;
        // A tag not in its form may be followed by more of it (`[tag]sad[tag]`): what comes next is still the front.
        else return this.#head(ending);
      }
      this.#atHead = false;
      return this.#body(ending);
    }
    const bare = this.#bare(ending);
    if (bare !== undefined) return bare;
    if (!ending && (HEAD_LEAD.test(this.#held) || HEAD_OPEN.test(this.#held))) return "";
    // A tag cut off by the reply's end is not spoken either.
    if (ending && HEAD_OPEN.test(this.#held) && looksLikeTag(this.#held.slice(this.#held.indexOf("[") + 1))) {
      this.#held = "";
      return "";
    }
    this.#atHead = false;
    return this.#body(ending);
  }

  /**
   * A tag without its brackets: a mood as the reply's first word, followed by a colon, a full stop and a next sentence (`Sad. I'm so sorry.`), a line's end, a bracket, a capital
   * (`Happy That is great.`), or anything when the mood is in lower case, as no sentence starts. It is taken off and
   * keeps no mood. `Happy to help` and `Sad news, …` are the reply's own. Undefined when the first word is no mood;
   * empty while it cannot tell yet.
   */
  #bare(ending: boolean): string | undefined {
    const word = HEAD_WORD.exec(this.#held);
    if (word === null) return undefined;
    const first = word[1] ?? "";
    const lower = first.toLowerCase();
    const rest = this.#held.slice(word[0].length);
    if (rest === "" && !ending) return MOOD_TAG_MOODS.some((mood) => mood.startsWith(lower)) ? "" : undefined;
    if (!isMood(lower)) return undefined;
    // A colon or full stop with nothing after it yet: what comes next decides.
    if (!ending && /^[*_]*[:.]?[ \t]*$/.test(rest)) return "";
    const after = AFTER_BARE.exec(rest);
    if (after === null) {
      if (!ending) return "";
      // The reply is the word alone.
      this.#held = "";
      this.#atHead = false;
      return "";
    }
    const next = after[2] ?? "";
    const tag =
      after[1] === ":" ||
      (after[1] === "." && /\s/.test(after[0])) ||
      next === "\n" ||
      next === "[" ||
      /\p{Lu}/u.test(next) ||
      (first === lower && /\p{L}/u.test(next));
    if (!tag) return undefined;
    this.#held = rest.slice(after[0].length - (next === "\n" ? 0 : next.length));
    this.#dropAfterTag = /^\s+/;
    // More of the tag may follow (`sad[tag]`): what comes next is still the front.
    return this.#head(ending);
  }

  #body(ending: boolean): string {
    let out = "";
    let rest = this.#held;
    for (;;) {
      if (this.#dropAfterTag !== undefined) {
        rest = rest.replace(this.#dropAfterTag, "");
        // The space after the tag may still be on its way: wait for the next word.
        if (rest === "" && !ending) break;
        this.#dropAfterTag = undefined;
      }
      const open = rest.indexOf("[");
      if (open < 0) {
        out += rest;
        rest = "";
        break;
      }
      out += rest.slice(0, open);
      rest = rest.slice(open);
      const close = rest.indexOf("]");
      if (close < 0) {
        if (!ending && rest.length <= TAG_INSIDE_MAX + 1 && !rest.includes("\n")) break;
        if (ending && startsMood(rest.slice(1))) rest = "";
        out += rest.slice(0, 1);
        rest = rest.slice(1);
        continue;
      }
      if (isTagLabel(rest.slice(1, close))) {
        rest = rest.slice(close + 1);
        // One space where the tag stood, not two.
        if (out === "" ? this.#spokeSpace : /\s$/.test(out)) this.#dropAfterTag = /^[ \t]+/;
        continue;
      }
      out += rest.slice(0, 1);
      rest = rest.slice(1);
    }
    this.#held = rest;
    if (out !== "") this.#spokeSpace = /\s$/.test(out);
    return out;
  }
}

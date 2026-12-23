/**
 * What a spoken device says, from the text a model streams: `SpeechChunker`
 * cuts the stream into chunks a voice can start on at once — a sentence, or a
 * long clause at a comma — and `speakable` (`spoken-numbers.ts`) turns each
 * into words a TTS engine reads as a person would: no markdown or code, and
 * numbers, dates, times, money and units written out in the device's language.
 */
import { speakable } from "./spoken-numbers.js";

export { MOOD_TAG_INSTRUCTION, MOOD_TAG_MOODS, MoodTagReader, type MoodTagMood } from "./mood-tag.js";
export { speakable } from "./spoken-numbers.js";

/** A clause this long closes at its next comma or semicolon, so a long sentence does not hold the voice back. */
export const CLAUSE_CHUNK_MIN_CHARS = 60;

/**
 * The first chunk's clause length with a short first chunk (`firstClauseMinChars`, `voice.shortFirstChunk`): the
 * first synthesis is a second or two of audio rather than five, so the reply starts sooner.
 */
export const SHORT_FIRST_CLAUSE_CHARS = 20;

/**
 * Whether a spoken piece asks something: it ends with a question mark, before
 * any closing quote or bracket. After the device has said one, the person is
 * answering, and the silence that ends their utterance is shorter
 * (`VoiceTurnTaking.questionEndpointMs`).
 */
export function asksQuestion(chunk: string): boolean {
  // "Really?!" and "Is it five?…" ask too.
  return /[?？][?？!…]*["'”’»“)\]]*$/u.test(chunk.trimEnd());
}

/** An open `[` this far back is not a link after all: cuts are allowed again past it. */
const MAX_LINK_TEXT_CHARS = 300;

/** What may follow a sentence's last mark before the space that closes it: quotes, brackets, emphasis. */
const CLOSERS = /[”“"'’»)\]*_]/;

/**
 * Words whose full stop is not a sentence's end, lower-cased: English and
 * Bulgarian abbreviations a reply uses mid-sentence.
 */
const ABBREVIATIONS = new Set([
  "e.g.",
  "i.e.",
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "st.",
  "vs.",
  "no.",
  "approx.",
  "a.m.",
  "p.m.",
  "т.е.",
  "напр.",
  "лв.",
  "г.",
  "гр.",
  "ул.",
  "д-р",
  "проф.",
  "стр.",
  "мин.",
  "ч.",
  "сек.",
  "бр.",
  "год.",
  "хил.",
  "млн.",
  "млрд.",
  "т.нар.",
  "др.",
]);

/** A fence line: three backticks or tildes, at any indentation (a list item's code is indented). */
const FENCE = /^\s*(```|~~~)/;

/** A chunk to say, the language it is said in, and where it ends in the text pushed so far (after carriage returns are dropped). */
export interface SpeechPiece {
  readonly text: string;
  readonly end: number;
  readonly language: string;
}

/**
 * The language `text` is written in, by its script: Cyrillic words are Bulgarian, Latin ones English. Undefined
 * for text with no words ("21 °C.") or with words of both ("Пусни Bohemian Rhapsody от Queen."), which keeps the
 * language already in use: a name in the other script does not change what the sentence is in.
 */
export function scriptLanguage(text: string): "en" | "bg" | undefined {
  // Words only: a unit's lone letter ("°C") says nothing of the language around it.
  const words = text.match(/\p{L}{2,}/gu) ?? [];
  const cyrillic = words.some((word) => /^\p{Script=Cyrillic}/u.test(word));
  const latin = words.some((word) => /^\p{Script=Latin}/u.test(word));
  if (cyrillic === latin) return undefined;
  return cyrillic ? "bg" : "en";
}

/** Where a scan of the current line stopped, and what it was inside: carried between deltas so a line is read once. */
interface ScanState {
  pos: number;
  code: boolean;
  bracket: number;
  bracketAt: number;
  paren: number;
  url: boolean;
}

const freshScan = (): ScanState => ({ pos: 0, code: false, bracket: 0, bracketAt: 0, paren: 0, url: false });

/**
 * Cuts streamed reply text into speakable chunks. `push` takes each delta and
 * answers the chunks it closed; `end` answers what is left. A chunk closes at
 * a sentence end (`.`, `!`, `?`, `…`, then any closing quote, bracket or
 * emphasis, then a space), at a comma or semicolon once it is 60 characters
 * long, and at the end of a line. A cut is never made inside a number
 * (`1,234`, `3.5`), a URL, inline code or a link, nor after an abbreviation
 * ("e.g.", „лв.“). Fenced code blocks are dropped whole.
 */
export class SpeechChunker {
  /** The language a chunk is said in: the reply's, by script, when `detect` is on; else the one it was made with. */
  #language: string;
  readonly #detect: boolean;
  /** The clause length the first chunk closes at a comma or semicolon from; `CLAUSE_CHUNK_MIN_CHARS` after it. */
  readonly #firstClauseMinChars: number;
  /** Whether a chunk was emitted yet. */
  #emittedAny = false;
  /** The current line, raw: what has not been spoken of it yet. */
  #line = "";
  /** Whether nothing of the current line has been spoken yet: its leading list or heading marker is still there. */
  #lineStart = true;
  #fenced = false;
  #scan = freshScan();
  /** How much of the text pushed so far comes before `#line`. */
  #consumed = 0;

  /**
   * `language` is what numbers are read in; with `detect`, each chunk is read in the language its own script says
   * (`scriptLanguage`), so a Bulgarian reply in an English workspace is read as Bulgarian, and a chunk with no
   * letters in the language of the one before it. With `firstClauseMinChars`, the first chunk closes at a comma or
   * semicolon once it is that long (`SHORT_FIRST_CLAUSE_CHARS`), the rest at `CLAUSE_CHUNK_MIN_CHARS`.
   */
  constructor(language: string, options: { readonly detect?: boolean; readonly firstClauseMinChars?: number } = {}) {
    this.#language = language;
    this.#detect = options.detect === true;
    this.#firstClauseMinChars = options.firstClauseMinChars ?? CLAUSE_CHUNK_MIN_CHARS;
  }

  push(delta: string): string[] {
    return this.pushPieces(delta).map((piece) => piece.text);
  }

  end(): string[] {
    return this.endPieces().map((piece) => piece.text);
  }

  /** As `push`, each chunk with where it ends in the text pushed so far. */
  pushPieces(delta: string): SpeechPiece[] {
    const chunks: SpeechPiece[] = [];
    this.#line += delta.replace(/\r/g, "");
    for (let newline = this.#line.indexOf("\n"); newline >= 0; newline = this.#line.indexOf("\n")) {
      const rest = this.#line.slice(newline + 1);
      this.#line = this.#line.slice(0, newline);
      this.#endLine(chunks);
      this.#consumed += 1;
      this.#line = rest;
    }
    if (!this.#fenced && !this.#mayOpenFence()) this.#cut(chunks);
    return chunks;
  }

  /** As `end`, each chunk with where it ends in the text pushed. */
  endPieces(): SpeechPiece[] {
    const chunks: SpeechPiece[] = [];
    this.#endLine(chunks);
    this.#fenced = false;
    return chunks;
  }

  /** Ends the current line: a fence marker toggles the fence, anything else outside one is spoken to its end. */
  #endLine(chunks: SpeechPiece[]): void {
    if (this.#lineStart && isFence(this.#line)) this.#fenced = !this.#fenced;
    else if (!this.#fenced) {
      this.#cut(chunks);
      this.#emit(this.#line, chunks);
    }
    this.#consumed += this.#line.length;
    this.#line = "";
    this.#lineStart = true;
    this.#scan = freshScan();
  }

  /** A line that so far is only backticks or tildes, or a fence marker, waits for its end. */
  #mayOpenFence(): boolean {
    return this.#lineStart && (/^\s*(`{1,3}|~{1,3})$/.test(this.#line) || FENCE.test(this.#line));
  }

  /** Emits every closed piece of the current line, keeping the open rest. */
  #cut(chunks: SpeechPiece[]): void {
    for (let cut = this.#nextCut(); cut > 0; cut = this.#nextCut()) {
      this.#emit(this.#line.slice(0, cut), chunks);
      this.#consumed += cut;
      this.#line = this.#line.slice(cut);
      this.#scan = freshScan();
    }
  }

  /**
   * Where the first closed piece of the line ends, or 0, scanning on from
   * where the last scan stopped. A cut is only ever made where nothing is
   * open, so the scan after it starts fresh.
   */
  #nextCut(): number {
    const line = this.#line;
    const scan = this.#scan;
    if (scan.pos === 0 && this.#lineStart) scan.pos = /^\s{0,3}\d{1,3}[.)]\s/.exec(line)?.[0].length ?? 0;
    for (; scan.pos < line.length - 1; scan.pos += 1) {
      const i = scan.pos;
      const char = line[i] ?? "";
      // A URL runs to the next space; punctuation just before that space is the sentence's, not the URL's.
      if (scan.url && !/\s/.test(char) && !(/[.!?,;]/.test(char) && /\s/.test(line[i + 1] ?? ""))) continue;
      scan.url = false;
      if (char === "`") scan.code = !scan.code;
      if (scan.code) continue;
      if (char === "[") {
        if (scan.bracket === 0) scan.bracketAt = i;
        scan.bracket += 1;
      } else if (char === "]") scan.bracket = Math.max(0, scan.bracket - 1);
      else if (char === "(" && line[i - 1] === "]") scan.paren += 1;
      else if (char === ")" && scan.paren > 0) scan.paren -= 1;
      else if (/^https?:\/\//.test(line.slice(i, i + 8))) scan.url = true;
      if (scan.bracket > 0 && i - scan.bracketAt > MAX_LINK_TEXT_CHARS) scan.bracket = 0;
      if (scan.bracket > 0 || scan.paren > 0 || scan.url) continue;
      if (/[.!?…]/.test(char)) {
        let end = i + 1;
        while (end < line.length && CLOSERS.test(line[end] ?? "")) end += 1;
        if (end >= line.length) return 0;
        if (!/\s/.test(line[end] ?? "")) continue;
        if (char === "." && isAbbreviation(line.slice(0, i + 1))) continue;
        return end;
      }
      const clauseMin = this.#emittedAny ? CLAUSE_CHUNK_MIN_CHARS : this.#firstClauseMinChars;
      if (/[,;]/.test(char) && /\s/.test(line[i + 1] ?? "") && i + 1 >= clauseMin) return i + 1;
    }
    return 0;
  }

  /** Emits `raw`, which starts where `#line` does. */
  #emit(raw: string, chunks: SpeechPiece[]): void {
    const lineStart = this.#lineStart;
    this.#lineStart = false;
    const clean = cleanMarkdown(raw, lineStart);
    if (this.#detect) this.#language = scriptLanguage(clean) ?? this.#language;
    const spoken = speakable(clean, this.#language);
    if (/[\p{L}\p{N}]/u.test(spoken)) {
      chunks.push({ text: spoken, end: this.#consumed + raw.length, language: this.#language });
      this.#emittedAny = true;
    }
  }
}

/** A fence line, and not a line that opens and closes inline code with three backticks (```js x``` …). */
function isFence(line: string): boolean {
  const marker = FENCE.exec(line);
  return marker !== null && !line.slice(marker[0].length).includes(marker[1] ?? "```");
}

/** Whether the text before a full stop ends in an abbreviation or an initial ("J."), not a sentence. */
function isAbbreviation(before: string): boolean {
  const word =
    /(\S+)$/
      .exec(before)?.[1]
      ?.replace(/^[(["“„'*_]+/, "")
      .toLowerCase() ?? "";
  return ABBREVIATIONS.has(word) || /^\p{Lu}\.$/u.test(/(\S+)$/.exec(before)?.[1] ?? "");
}

/** The text of a piece of markdown as it is read aloud: markers, code and URLs out. */
export function cleanMarkdown(raw: string, lineStart = true): string {
  let text = raw;
  if (lineStart) {
    // A table's separator row says nothing; its other rows are read cell by cell.
    if (/^\s*\|?[\s|:-]+\|[\s|:-]*$/.test(text) && text.includes("-")) return "";
    if (/^\s*\|/.test(text))
      text = text
        .split("|")
        .map((cell) => cell.trim())
        .filter((cell) => cell !== "")
        .join(", ");
    text = text.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d{1,3}[.)]\s+|>\s?)/, "");
  }
  return (
    text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/`{1,3}([^`]*)`{1,3}/g, "$1")
      .replace(/https?:\/\/(?:www\.)?([^/\s)]+?)(?:[/?#][^\s)]*?)?(?=[.!?,;]*(?:\s|\)|$))/g, "$1")
      // A star between two numbers multiplies them.
      .replace(/(?<=\d)\s*(?<!\*)\*(?!\*)\s*(?=\d)/g, " × ")
      .replace(/\*{1,3}|~~/g, "")
      .replace(/(^|[^\p{L}\p{N}])_{1,3}(?=\S)|(?<=\S)_{1,3}(?=[^\p{L}\p{N}]|$)/gu, "$1")
      .replace(/<\/?[a-z][^>]*>/gi, "")
      // A space no line breaks at stays between digits, where it groups thousands ("6 871"): `speakable` reads it.
      .replace(/(?<!\d)[\u00a0\u2009\u202f]|[\u00a0\u2009\u202f](?!\d)/gu, " ")
      .replace(/[^\S\u00a0\u2009\u202f]+/gu, " ")
      .trim()
  );
}

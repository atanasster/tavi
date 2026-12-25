import type { SpeechLanguage } from "./frames.js";

/** What a recogniser's words are written in, and how a text is cut to be said: rules a board hears the same way everywhere. */

/** By its letters, since the recogniser writes Bulgarian in Cyrillic and English in Latin and names neither. */
export function languageOf(text: string): SpeechLanguage | undefined {
  const cyrillic = text.match(/[\u0400-\u04ff]/gu)?.length ?? 0;
  const latin = text.match(/[a-z]/giu)?.length ?? 0;
  if (cyrillic === 0 && latin === 0) return undefined;
  return cyrillic >= latin ? "bg" : "en";
}

export interface Clause {
  readonly text: string;
  /** The mark that ends it, which a voice takes for its pause or its rising question. */
  readonly mark: string;
  /** Where it ends in the text, past its mark, in UTF-16 units. */
  readonly end: number;
}

/** What is not said by itself: a clause of these alone ends with the one before it. A symbol that is read aloud ("%") is not one. */
const SILENT = /^[\s()[\]{}"'«»„“”‘’\-–—…]*$/u;

/** A mark a voice pauses at. One between two digits is part of a number or a time: "3.5", "1,000", "8:30". */
const CUTS = /[?!;]|(?<!\d)[,.:]|[,.:](?!\d)/gu;

/** The clauses of `text`, each phonemised alone, since the phonemiser drops the marks between them. The last ends with the text. */
export function clausesOf(text: string): Clause[] {
  const clauses: Clause[] = [];
  let from = 0;
  const push = (end: number, mark: string): void => {
    const clause = text.slice(from, end - mark.length);
    from = end;
    if (!SILENT.test(clause)) clauses.push({ text: clause.trim(), mark, end });
    else {
      const before = clauses.pop();
      if (before !== undefined) clauses.push({ ...before, end });
    }
  };
  for (const { index, 0: mark } of text.matchAll(CUTS)) push(index + 1, mark);
  if (from < text.length) push(text.length, "");
  return clauses;
}

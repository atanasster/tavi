/** What reading numbers aloud needs to know of a language (`spoken-numbers.ts`), and what its languages share. */

export type Gender = "m" | "f" | "n";

/** A counted word: its gender (Bulgarian agreement) and its forms after one and after more. */
export interface Counted {
  readonly gender: Gender;
  readonly one: string;
  readonly many: string;
}

export interface Currency extends Counted {
  /** Its hundredth (cent, penny), spoken after the whole amount when there are two decimal digits. */
  readonly minor?: Counted;
  /** How it is written before an amount: a sign or a code. */
  readonly before: RegExp;
  /** How it is written after one: a sign, a code or a word. */
  readonly after: RegExp;
}

/** A word that scales an amount ("$2.5 billion"): how it is written, how it is said, and its gender. */
export interface Magnitude {
  readonly written: RegExp;
  readonly said: string;
  readonly gender: Gender;
}

export interface Language {
  /** A number in this language's format: its thousands grouping and decimal mark. */
  readonly number: string;
  /** The whole part's digits and the fraction's, from a match of `number`. */
  readonly parse: (raw: string) => { readonly whole: string; readonly fraction?: string };
  readonly integer: (n: number, gender?: Gender) => string;
  /** Whether a count of `n` takes a counted word's singular. */
  readonly takesOne: (n: number) => boolean;
  readonly decimal: (whole: string, fraction: string) => string;
  readonly and: string;
  readonly minus: string;
  readonly plus: string;
  readonly about: string;
  /** What joins the parts of a version or an address: 1.2.3, 192.168.0.1. */
  readonly dot: string;
  /** What joins a range's ends ("5–7") and a score's sides ("3-1", "1:3"). */
  readonly to: string;
  readonly score: string;
  /** Words that say a pair of numbers is a score, where the language says the two differently. */
  readonly scoring?: RegExp;
  /** The signs of a sum: `×`, `÷` and `=`. */
  readonly times: string;
  readonly dividedBy: string;
  readonly equals: string;
  /** What two numbers with a slash between them are ("4/5", "120/80"); a common fraction is in `fractions`. */
  readonly slash: (left: number, right: number) => string;
  /** The common fractions by how they are written ("1/2"), and one after a whole number ("2 1/2"). */
  readonly fractions: Readonly<Record<string, readonly [alone: string, after: string]>>;
  /** `№ 5`. */
  readonly numbered: string;
  readonly date: (year: number, month: number, day: number) => string | undefined;
  /** `text` with its dates in words, its years, times and ordinals said: what only the language can tell. */
  readonly phrases: (text: string) => string;
  /** The gender of what a plain number counts, from the text after it. */
  readonly genderOf?: (after: string, n: number) => Gender;
  /** Words that scale an amount after it ($2.5 billion, $5k). */
  readonly magnitudes: readonly Magnitude[];
  readonly units: ReadonlyArray<readonly [RegExp, Counted]>;
  readonly currencies: readonly Currency[];
  /** What a price or a speed is for each of ("€1.29/L"): the word before it, and the words themselves by how they are written. */
  readonly per: string;
  readonly each: Readonly<Record<string, string>>;
}

/** Digits said one by one, as a phone number is. */
export function digitByDigit(lang: Pick<Language, "integer">, digits: string): string {
  return [...digits].map((digit) => lang.integer(Number(digit))).join(" ");
}

/**
 * The full stop of an abbreviation that was written out ("28 мин.", "1989 г."): kept when it ends the sentence too,
 * which it does before nothing or a capital letter.
 */
export function keptStop(written: string, after: string): string {
  return written.endsWith(".") && /^\s*$|^\s+["'“”„«(]*\p{Lu}/u.test(after) ? "." : "";
}

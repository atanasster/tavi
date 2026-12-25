import type { RecognitionHints } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

/**
 * `text` with each listed mishearing written as the name it stands for, as whole words, whatever their case, where the
 * hint is for any language or for `lang`. One pass: the longest spelling heard at a place wins, and what is written is
 * not read again, so no hint works on another's. A letter and its accent count as one sign, however they were typed.
 */
export function withHints(text: string, lang: Locale, { phrases }: Pick<RecognitionHints, "phrases">): string {
  const spellings = phrases
    .filter((hint) => hint.lang === undefined || hint.lang === lang)
    .flatMap(({ phrase, soundsLike = [] }) => soundsLike.map((heard) => ({ heard: lowered(heard), phrase })))
    .sort((left, right) => right.heard.length - left.heard.length);
  const signs = Array.from(text.normalize());
  const low = signs.map((sign) => lowered(sign).join(""));
  let written = "";
  for (let at = 0; at < signs.length; ) {
    const found = isWord(signs[at - 1])
      ? undefined
      : spellings.find(({ heard }) => heard.every((sign, index) => low[at + index] === sign) && !isWord(signs[at + heard.length]));
    written += found?.phrase ?? signs[at] ?? "";
    at += found?.heard.length ?? 1;
  }
  return written;
}

const lowered = (text: string): readonly string[] => Array.from(text.normalize().toLowerCase());
const isWord = (sign: string | undefined): boolean => sign !== undefined && /[\p{L}\p{N}]/u.test(sign);

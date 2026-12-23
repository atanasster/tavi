/**
 * Whether a text a model wrote is only what a person said. A chat that read a page keeps asking about what outlasts
 * it, since the page may be steering the model; a reminder in the person's own words, just said, carries nothing of
 * the page's (`GateEvaluationInput.deviceWords`). It errs towards no: a no only asks.
 */

/** The longest thing said that is read: past it, it is more likely a pasted text than a person's own request. */
export const OWN_WORDS_MAX_SAID = 500;

/** Words a model adds or changes as it turns "my" into "your": they say nothing of their own. */
const SMALL_WORDS: ReadonlySet<string> = new Set(
  (
    "a an the your yours you my mine me i it its is are s " +
    "да се си ти твой твоя твоят твоето твоите мой моя моят моето моите ми ви ваш вашия вашата вашето вашите го я ги е"
  ).split(" "),
);

/** Words that say nothing alone, and turn a text around when they are changed: "from Ana" is not "to Ana". */
const PREPOSITIONS: ReadonlySet<string> = new Set("to at in on of for from and with на във в за и от с със до".split(" "));

/** Said, and not in the text, one of these may make it say the opposite. `t` ends every "don't". */
const NEGATIONS: ReadonlySet<string> = new Set(
  (
    "not no t dont cant wont never without cannot nothing nobody none neither nor except unless instead avoid skip stop cancel " +
    "не няма нямам недей недейте без никога нито ни нищо никой спри спрете престани освен вместо"
  ).split(" "),
);

/**
 * All a text may be made of besides its words: a character that is not seen, or a link's, would be kept with it, and is
 * in nothing that was said.
 */
const PLAIN = /^(?:[\p{L}\p{N} .…,!?;:'’"„“”()]|(?<=\p{L})-(?=\p{L}))+$/u;

/** Its words, a number or an address as one: "1.5" is not a 1 and a 5. */
function wordsOf(text: string): readonly string[] {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+(?:[.,:][\p{L}\p{N}]+)*/gu);
  return (words ?? []).filter((word) => !SMALL_WORDS.has(word));
}

const isNumber = (word: string | undefined): boolean => word !== undefined && /\p{N}/u.test(word);

/**
 * The same word, or the form of it a reminder takes: "pill" and "pills", and of the first word, which says what to do,
 * "изведа" and "изведи". No more than that, for "eight" and "eighty", or "Петя" and "Петър", are not one word.
 */
function sameWord(written: string, heard: string, first: boolean): boolean {
  if (written === heard) return true;
  if (Math.min(written.length, heard.length) < 4 || isNumber(written) || isNumber(heard)) return false;
  if (/^[a-z]+$/.test(written + heard)) return written === `${heard}s` || heard === `${written}s`;
  return (
    first &&
    written.length === heard.length &&
    written.slice(0, -1) === heard.slice(0, -1) &&
    /[аяие]$/.test(written) &&
    /[аяие]$/.test(heard)
  );
}

/** Whether `text` is a run of the words of `said`, none left out or put in between, and leaves no "not" of it behind. */
export function isOwnWords(text: string, said: string): boolean {
  if (said.length > OWN_WORDS_MAX_SAID || !PLAIN.test(text)) return false;
  const heard = wordsOf(said);
  const written = wordsOf(text);
  if (written.every((word) => PREPOSITIONS.has(word))) return false;
  return heard.some((_, start) => {
    const end = start + written.length;
    return (
      written.every((word, index) => sameWord(word, heard[start + index] ?? "", index === 0)) &&
      !heard.some((word, at) => (at < start || at >= end) && NEGATIONS.has(word)) &&
      // Not a part of a longer number, as a telephone's is said.
      !(isNumber(heard[start - 1]) && isNumber(heard[start])) &&
      !(isNumber(heard[end - 1]) && isNumber(heard[end]))
    );
  });
}

/**
 * Numbers as a voice says them, in English and Bulgarian: dates and years,
 * times, money (with its cents), units, ranges and scores, signs, ordinals and
 * plain numbers. The voice prompt has the model write digits, which it copies
 * right where it misspells words, so this is where a reply's figures become
 * words. Each language reads its own number format — `1,234.5` in English,
 * `1 234,5` in Bulgarian — and agrees counted words with their number the way
 * the language does („двадесет и един градус“, „два долара“, „две евро“).
 */
import { BULGARIAN } from "./spoken-bulgarian.js";
import { ENGLISH } from "./spoken-english.js";
import { type Counted, type Currency, digitByDigit, type Gender, keptStop, type Language } from "./spoken-language.js";

/** Up to this many digits a whole number is read as a number; a longer run (a phone number, an id) digit by digit. */
const MAX_NUMBER_DIGITS = 9;

/** Fewer digits than this, in groups after a 0 or a +, are not taken for a phone number. */
const MIN_PHONE_DIGITS = 7;

/**
 * `text` with its numbers, dates, times, money and units written out in
 * `language` (en or bg); another language's text is returned as it is, for
 * its TTS engine to read.
 */
export function speakable(text: string, language: string): string {
  const lang = language === "bg" ? BULGARIAN : language === "en" ? ENGLISH : undefined;
  if (lang === undefined || !/\p{N}/u.test(text)) return text;
  return [plainSigns, isoDates, phones, versions, fractions, sums, ranges, lang.phrases, ratios, signs, money, units, plainNumbers].reduce(
    (said, step) => step(said, lang),
    text,
  );
}

/** A whole number's words. */
function whole(lang: Language, digits: string, gender: Gender = "n"): string {
  // "0888" is a number to dial, not eight hundred.
  return digits.length > MAX_NUMBER_DIGITS || (digits.length > 1 && digits.startsWith("0"))
    ? digitByDigit(lang, digits)
    : lang.integer(Number(digits), gender);
}

/** An amount, and whether what it counts takes its singular. */
function amount(lang: Language, raw: string, gender: Gender = "n"): { readonly spoken: string; readonly one: boolean } {
  const { whole: digits, fraction } = lang.parse(raw);
  return fraction === undefined
    ? { spoken: whole(lang, digits, gender), one: lang.takesOne(Number(digits)) }
    : { spoken: lang.decimal(whole(lang, digits), fraction), one: false };
}

function counted(lang: Language, raw: string, word: Counted): string {
  const { spoken, one } = amount(lang, raw, word.gender);
  return `${spoken} ${one ? word.one : word.many}`;
}

/** One kind of space and dash about the figures: a model writes narrow spaces ("26 °C"), and U+2011 for a minus. */
function plainSigns(text: string): string {
  return (
    text
      // Thousands grouped by a space no line breaks at, in any language's text.
      .replace(/(?<![\d.,])\d{1,3}(?:[\u00a0\u2009\u202f]\d{3}){1,5}(?!\d)/gu, (match) => match.replace(/\D/gu, ""))
      // "15 30" for 15:30, as gpt-oss writes a time now and then: no thousands have two digits after the space.
      .replace(/(?<![\p{N}.,:]|\d[\u00a0\u2009\u202f])([01]?\d|2[0-3])[\u2009\u202f]([0-5]\d)(?![\p{N}.,:]\d|\d)/gu, "$1:$2")
      .replace(/[\u00a0\u2007\u2009\u202f]/gu, " ")
      .replace(/[\u2010\u2011\u2212]/gu, "-")
      .replace(/℃/gu, "°C")
      .replace(/º(?=\s?[CFС])/gu, "°")
  );
}

/** 2026-12-02. */
function isoDates(text: string, lang: Language): string {
  return text.replace(
    /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    (match, y: string, m: string, d: string) => lang.date(Number(y), Number(m), Number(d)) ?? match,
  );
}

/** A phone number in groups ("0888 123 456", "+359 2 123 4567", "555-1234"): digit by digit, with a pause between the groups. */
function phones(text: string, lang: Language): string {
  return text.replace(
    /(?<![\p{N}.,-])(?:\+\d{1,3}|0\d{1,4}|\(?\d{3}\)?(?=[ -]\d{3}-\d{4})|\d{3}(?=-\d{4}))(?:[ -]\d{1,4}){1,5}(?![\p{N}:])/gu,
    (match) =>
      match.replace(/\D/gu, "").length < MIN_PHONE_DIGITS
        ? match
        : `${match.startsWith("+") ? `${lang.plus} ` : ""}${(match.match(/\d+/gu) ?? []).map((group) => digitByDigit(lang, group)).join(", ")}`,
  );
}

/** Versions and addresses: 1.2.3, 192.168.0.1. A date with full stops is Bulgarian's own (`phrases`). */
function versions(text: string, lang: Language): string {
  return text.replace(/(?<![\p{N}.])\d+(?:\.\d+){2,}(?![\p{N}])/gu, (match) =>
    /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(match) && lang === BULGARIAN
      ? match
      : match
          .split(".")
          .map((part) => whole(lang, part))
          .join(` ${lang.dot} `),
  );
}

const FRACTION_SIGNS: Readonly<Record<string, string>> = { "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4" };

/** 1/2, 2 ½. */
function fractions(text: string, lang: Language): string {
  return text
    .replace(/(\d)?([½⅓⅔¼¾])/gu, (_match, before: string | undefined, sign: string) =>
      before === undefined ? (FRACTION_SIGNS[sign] ?? sign) : `${before} ${FRACTION_SIGNS[sign] ?? sign}`,
    )
    .replace(/(?<![\p{N}.,/])(?:(\d+)\s)?([1-3]\/[2-4])(?![\p{N}/])/gu, (match, before: string | undefined, fraction: string) => {
      const said = lang.fractions[fraction];
      if (said === undefined) return match;
      return before === undefined ? said[0] : `${before} ${lang.and} ${said[1]}`;
    });
}

/** The signs of a sum: "7 × 8 = 56". A dash or a colon between two numbers is one only beside an equals sign. */
function sums(text: string, lang: Language): string {
  const times = text
    .replace(/(?<=[\d)])\s?[×⋅·]\s?(?=[\d(])/gu, ` ${lang.times} `)
    .replace(/(?<=[\d)])\s?÷\s?(?=[\d(])/gu, ` ${lang.dividedBy} `);
  if (!/\d[%€]?\s?=\s?[$€£¥-]?\d/u.test(times)) return times;
  return times
    .replace(/(?<=[\d)])\s?\*\s?(?=[\d(])|(?<=\d)\s[xх]\s(?=\d)/gu, ` ${lang.times} `)
    .replace(/(?<=[\d)])\s?[/:]\s?(?=[\d(])/gu, ` ${lang.dividedBy} `)
    .replace(/(?<=[\d)%])\s?\+\s?(?=[\d($€£¥])/gu, ` ${lang.plus} `)
    .replace(/(?<=[\d)%])(\s?)[-–]\1(?=[\d($€£¥])/gu, ` ${lang.minus} `)
    .replace(/\s?=\s?/gu, ` ${lang.equals} `);
}

/** A dash between two numbers: a range ("5–7 °C") or a score ("3-1"). Times and dates keep theirs for `phrases`. */
function ranges(text: string, lang: Language): string {
  const scored = lang.scoring?.test(text) === true;
  return text.replace(
    /(?<![\p{L}\p{N}.,/:]|[\p{L}\p{N}]-)((?:\d+[ ,.]){0,5}\d+)(\s?(?:[%€£$]|°\s?[CFС]?))?(\s?)[-–—]\3(?=(-?)[$€£]?(\d+)(?!\d*[-–:/]\d))/gu,
    (match, left: string, unit: string | undefined, _space: string, minus: string, right: string, offset: number, line: string) => {
      // "Лудогорец 0 - 1 Славия": a name after the second number.
      const named = /^\d+\s\p{Lu}/u.test(line.slice(offset + match.length));
      const rising = !named && (unit !== undefined || minus !== "" || /[ ,.]/u.test(left) || Number(left) < Number(right));
      return `${left}${unit ?? ""} ${rising && !scored ? lang.to : lang.score} `;
    },
  );
}

/** What is left between two numbers once the times and dates are said: a score or a ratio ("1:3"), or a slash ("4/5"). */
function ratios(text: string, lang: Language): string {
  return text
    .replace(/(?<![\p{L}\p{N}.,/:-])(\d{1,3})(\s?):\2(\d{1,3})(?![\p{N}:/-]|[.,]\d)/gu, `$1 ${lang.score} $3`)
    .replace(/(?<![\p{L}\p{N}.,/:-])(\d{1,3})\/(\d{1,3})(?![\p{L}\p{N}/]|[.,]\d)/gu, (_match, left: string, right: string) =>
      [left, lang.slash(Number(left), Number(right)), right].filter((part) => part !== "").join(" "),
    );
}

/** A sign before a number at a word's start: the number itself is written out by a later step. */
function signs(text: string, lang: Language): string {
  return text
    .replace(/(^|[\s(])[-–](?=[$€£¥]?\d)/g, (_match, before: string) => `${before}${lang.minus} `)
    .replace(/(^|[\s(])\+\s?(?=[$€£¥]?\d)/g, (_match, before: string) => `${before}${lang.plus} `)
    .replace(/[~≈]\s?(?=[$€£¥]?\d)/gu, `${lang.about} `)
    .replace(/№\s?(?=\d)/gu, `${lang.numbered} `);
}

/** Money: a currency sign, code or word, the amount, a scale after it ($2.5 billion, $5k) and what it is for (€1.29/L). */
function money(text: string, lang: Language): string {
  const scale = lang.magnitudes.map(({ written }) => written.source).join("|");
  const said = (currency: Currency, raw: string, scaled: string | undefined): string => {
    if (scaled !== undefined) {
      const word = lang.magnitudes.find(({ written }) => new RegExp(`^(?:${written.source})$`, "u").test(scaled));
      return `${amount(lang, raw, word?.gender).spoken} ${word?.said ?? scaled} ${currency.many}`;
    }
    const { whole: digits, fraction } = lang.parse(raw);
    if (fraction?.length !== 2 || currency.minor === undefined) return counted(lang, raw, currency);
    const cents = Number(fraction);
    const units = Number(digits) === 0 ? "" : counted(lang, digits, currency);
    const minor = cents === 0 ? "" : counted(lang, String(cents), currency.minor);
    return [units, minor].filter((part) => part !== "").join(` ${lang.and} `) || counted(lang, "0", currency);
  };
  const each = (unit: string | undefined): string => (unit === undefined ? "" : ` ${lang.per} ${lang.each[unit] ?? unit}`);
  const per = "(?:\\s?/\\s?(\\p{L}+))?(?![\\p{L}\\p{N}])";
  let out = text;
  for (const currency of lang.currencies)
    out = out
      .replace(
        new RegExp(`(?<![\\p{L}\\p{N}/])(?:${currency.before.source})\\s?(${lang.number})(?:\\s?(${scale}))?${per}`, "gu"),
        (_match, raw: string, scaled: string | undefined, unit: string | undefined) => `${said(currency, raw, scaled)}${each(unit)}`,
      )
      .replace(
        new RegExp(`(?<![\\p{L}\\p{N}])(${lang.number})(?:\\s?(${scale}))?\\s?(${currency.after.source})${per}`, "gu"),
        (_match, raw: string, scaled: string | undefined, written: string, unit: string | undefined, offset: number, line: string) =>
          `${said(currency, raw, scaled)}${each(unit)}${unit === undefined ? keptStop(written, line.slice(offset + _match.length)) : ""}`,
      );
  return out;
}

/** Units after a number: 20%, 21 °C, 50 km/h. */
function units(text: string, lang: Language): string {
  let out = text;
  for (const [unit, word] of lang.units)
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])(${lang.number})\\s?(?:${unit.source})(?![\\p{L}\\p{N}²³])`, "gu"),
      (match, raw: string, offset: number, line: string) =>
        `${counted(lang, raw, word)}${keptStop(match, line.slice(offset + match.length))}`,
    );
  return out;
}

/** Plain numbers; one run into a letter ("5G", "x2") is a name, left for the TTS engine. */
function plainNumbers(text: string, lang: Language): string {
  return text.replace(
    new RegExp(`(?<![\\p{L}\\p{N}])(${lang.number})(?![\\p{L}\\p{N}])`, "gu"),
    (match, raw: string, offset: number, line: string) =>
      amount(lang, raw, lang.genderOf?.(line.slice(offset + match.length), Number(lang.parse(raw).whole))).spoken,
  );
}

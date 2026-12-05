/**
 * Numbers as a voice says them, in English and Bulgarian: dates, versions and
 * addresses, times, money (with its cents), units, ordinals and plain
 * numbers. Each language reads its own number format — `1,234.5` in English,
 * `1 234,5` in Bulgarian — and agrees counted words with their number the way
 * the language does („двадесет и един градус“, „два долара“, „две евро“).
 */

type Gender = "m" | "f" | "n";

/** A counted word: its gender (Bulgarian agreement) and its forms after one and after more. */
interface Counted {
  readonly gender: Gender;
  readonly one: string;
  readonly many: string;
}

interface Currency extends Counted {
  /** Its hundredth (cent, penny), spoken after the whole amount when there are two decimal digits. */
  readonly minor: Counted;
}

interface Language {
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
  /** What joins the parts of a version or an address: 1.2.3, 192.168.0.1. */
  readonly dot: string;
  readonly date: (year: number, month: number, day: number) => string | undefined;
  readonly time: (hours: number, minutes: number, seconds?: number) => string;
  readonly ordinal?: (n: number) => string;
  /** Words that scale an amount after it ($2.5 billion, $5k), with the spoken word. */
  readonly magnitudes: ReadonlyArray<readonly [RegExp, string]>;
  readonly units: ReadonlyArray<readonly [RegExp, Counted]>;
  readonly currencies: Readonly<Record<string, Currency>>;
}

/** Up to this many digits a whole number is read as a number; a longer run (a phone number, an id) digit by digit. */
const MAX_NUMBER_DIGITS = 9;

/**
 * `text` with its numbers, dates, times, money and units written out in
 * `language` (en or bg); another language's text is returned as it is, for
 * its TTS engine to read.
 */
export function speakable(text: string, language: string): string {
  const lang = language === "bg" ? BG : language === "en" ? EN : undefined;
  if (lang === undefined) return text;
  const n = lang.number;
  const whole = (digits: string, gender: Gender = "n"): string =>
    digits.length > MAX_NUMBER_DIGITS ? digitByDigit(lang, digits) : lang.integer(Number(digits), gender);
  /** An amount, and whether what it counts takes its singular. */
  const amount = (raw: string, gender: Gender = "n"): { spoken: string; one: boolean } => {
    const parsed = lang.parse(raw);
    if (parsed.fraction === undefined) return { spoken: whole(parsed.whole, gender), one: lang.takesOne(Number(parsed.whole)) };
    return { spoken: lang.decimal(whole(parsed.whole), parsed.fraction), one: false };
  };
  const counted = (raw: string, word: Counted): string => {
    const { spoken, one } = amount(raw, word.gender);
    return `${spoken} ${one ? word.one : word.many}`;
  };
  let out = text;
  // Dates: 2026-12-02.
  out = out.replace(
    /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    (match, y: string, m: string, d: string) => lang.date(Number(y), Number(m), Number(d)) ?? match,
  );
  // Versions and addresses: 1.2.3, 192.168.0.1.
  out = out.replace(/(?<![\p{N}.])\d+(?:\.\d+){2,}(?![\p{N}])/gu, (match) =>
    match
      .split(".")
      .map((part) => whole(part))
      .join(` ${lang.dot} `),
  );
  // Times of day: 9:05, 15:30, 24:00, 12:30:45.
  out = out.replace(/\b([01]?\d|2[0-4]):([0-5]\d)(?::([0-5]\d))?\b/g, (_match, h: string, m: string, s: string | undefined) =>
    lang.time(Number(h), Number(m), s === undefined ? undefined : Number(s)),
  );
  // A minus sign before a number at a word's start: the number itself is written out below.
  out = out.replace(/(^|[\s(])[-−](?=\d)/g, (_match, before: string) => `${before}${lang.minus} `);
  // Money: a currency sign, the amount, and a scale after it ($2.5 billion, $5k).
  const magnitude = lang.magnitudes.map(([pattern]) => pattern.source).join("|");
  out = out.replace(
    // The euro sign as an escape: no bundler may escape a raw template, and the built file stays one byte a character.
    new RegExp(String.raw`([$\u20AC£])\s?(${n})(?:\s?(${magnitude}))?(?![\p{L}\p{N}])`, "gu"),
    (match, sign: string, raw: string, scale: string | undefined) => {
      const currency = lang.currencies[sign];
      if (currency === undefined) return match;
      if (scale !== undefined) {
        const word = lang.magnitudes.find(([pattern]) => new RegExp(`^(?:${pattern.source})$`, "u").test(scale))?.[1] ?? scale;
        return `${amount(raw).spoken} ${word} ${currency.many}`;
      }
      const parsed = lang.parse(raw);
      if (parsed.fraction?.length !== 2) return counted(raw, currency);
      const cents = Number(parsed.fraction);
      const units = Number(parsed.whole) === 0 ? "" : counted(parsed.whole, currency);
      const minor = cents === 0 ? "" : counted(String(cents), currency.minor);
      return [units, minor].filter((part) => part !== "").join(` ${lang.and} `) || counted("0", currency);
    },
  );
  // Units after a number: 20%, 21 °C, 50 km/h.
  for (const [unit, word] of lang.units)
    out = out.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(${n})\s?(?:${unit.source})(?![\p{L}])`, "gu"), (_match, raw: string) =>
      counted(raw, word),
    );
  // English ordinals: 1st, 22nd.
  const ordinal = lang.ordinal;
  if (ordinal !== undefined)
    out = out.replace(/\b(\d+)(st|nd|rd|th)\b/g, (match, digits: string) =>
      digits.length > MAX_NUMBER_DIGITS ? match : ordinal(Number(digits)),
    );
  // Plain numbers; one run into a letter ("5G", "x2") is a name, left for the TTS engine.
  return out.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(${n})(?![\p{L}\p{N}])`, "gu"), (_match, raw: string) => amount(raw).spoken);
}

function digitByDigit(lang: Language, digits: string): string {
  return [...digits].map((digit) => lang.integer(Number(digit))).join(" ");
}

const EN_ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const EN_SCALES = [
  [1_000_000_000, "billion"],
  [1_000_000, "million"],
  [1000, "thousand"],
] as const;
const EN_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function enInteger(n: number): string {
  if (n < 20) return EN_ONES[n] ?? String(n);
  if (n < 100) return `${EN_TENS[Math.floor(n / 10)]}${n % 10 === 0 ? "" : `-${EN_ONES[n % 10]}`}`;
  if (n < 1000) return `${EN_ONES[Math.floor(n / 100)]} hundred${n % 100 === 0 ? "" : ` ${enInteger(n % 100)}`}`;
  for (const [size, name] of EN_SCALES)
    if (n >= size) return `${enInteger(Math.floor(n / size))} ${name}${n % size === 0 ? "" : ` ${enInteger(n % size)}`}`;
  return String(n);
}

const EN_IRREGULAR_ORDINALS: Readonly<Record<string, string>> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

function enOrdinal(n: number): string {
  const words = enInteger(n);
  const last = /[a-z]+$/.exec(words)?.[0] ?? "";
  const head = words.slice(0, words.length - last.length);
  const irregular = EN_IRREGULAR_ORDINALS[last];
  if (irregular !== undefined) return `${head}${irregular}`;
  if (last.endsWith("y")) return `${head}${last.slice(0, -1)}ieth`;
  return `${words}th`;
}

const EN: Language = {
  number: String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`,
  parse: (raw) => {
    const [whole = "0", fraction] = raw.replace(/,/g, "").split(".");
    return fraction === undefined ? { whole } : { whole, fraction };
  },
  integer: (n) => enInteger(n),
  takesOne: (n) => n === 1,
  decimal: (whole, fraction) => `${whole} point ${digitByDigit(EN, fraction)}`,
  and: "and",
  minus: "minus",
  dot: "dot",
  date: (year, month, day) => {
    const name = EN_MONTHS[month - 1];
    if (name === undefined || day < 1 || day > 31) return undefined;
    return `${name} ${enOrdinal(day)}, ${enInteger(year)}`;
  },
  time: (hours, minutes, seconds) => {
    if (hours === 24 && minutes === 0) return "midnight";
    const hour = enInteger(hours);
    const clock = minutes === 0 ? `${hour} o'clock` : `${hour} ${minutes < 10 ? `oh ${enInteger(minutes)}` : enInteger(minutes)}`;
    if (seconds === undefined) return clock;
    return `${clock} and ${enInteger(seconds)} ${seconds === 1 ? "second" : "seconds"}`;
  },
  ordinal: enOrdinal,
  magnitudes: [
    [/thousand|k\b/, "thousand"],
    [/million|M\b/, "million"],
    [/billion|bn\b|B\b/, "billion"],
    [/trillion/, "trillion"],
  ],
  units: [
    [/%/, { gender: "n", one: "percent", many: "percent" }],
    [/°\s?C/, { gender: "n", one: "degree Celsius", many: "degrees Celsius" }],
    [/°\s?F/, { gender: "n", one: "degree Fahrenheit", many: "degrees Fahrenheit" }],
    // An angle: what a device that moves says it turned.
    [/°/, { gender: "n", one: "degree", many: "degrees" }],
    [/km\/h/, { gender: "n", one: "kilometer per hour", many: "kilometers per hour" }],
    [/km/, { gender: "n", one: "kilometer", many: "kilometers" }],
    [/kg/, { gender: "n", one: "kilogram", many: "kilograms" }],
    [/cm/, { gender: "n", one: "centimeter", many: "centimeters" }],
  ],
  currencies: {
    $: { gender: "n", one: "dollar", many: "dollars", minor: { gender: "n", one: "cent", many: "cents" } },
    "€": { gender: "n", one: "euro", many: "euros", minor: { gender: "n", one: "cent", many: "cents" } },
    "£": { gender: "n", one: "pound", many: "pounds", minor: { gender: "n", one: "penny", many: "pence" } },
  },
};

const BG_ONES = ["нула", "едно", "две", "три", "четири", "пет", "шест", "седем", "осем", "девет"];
const BG_TEENS = [
  "десет",
  "единадесет",
  "дванадесет",
  "тринадесет",
  "четиринадесет",
  "петнадесет",
  "шестнадесет",
  "седемнадесет",
  "осемнадесет",
  "деветнадесет",
];
const BG_TENS = ["", "", "двадесет", "тридесет", "четиридесет", "петдесет", "шестдесет", "седемдесет", "осемдесет", "деветдесет"];
const BG_HUNDREDS = ["", "сто", "двеста", "триста", "четиристотин", "петстотин", "шестстотин", "седемстотин", "осемстотин", "деветстотин"];
const BG_MONTHS = ["януари", "февруари", "март", "април", "май", "юни", "юли", "август", "септември", "октомври", "ноември", "декември"];
/** Ordinals of 1–9, masculine: първи, втори …; the feminine ends in -а (първа, втора). */
const BG_ORDINAL_ONES = ["", "първи", "втори", "трети", "четвърти", "пети", "шести", "седми", "осми", "девети"];

/** 1 and 2 agree with what they count: един/два (masculine), една/две (feminine), едно/две (neuter). */
function bgOne(n: number, gender: Gender): string {
  if (n === 1) return gender === "m" ? "един" : gender === "f" ? "една" : "едно";
  if (n === 2) return gender === "m" ? "два" : "две";
  return BG_ONES[n] ?? String(n);
}

/** The parts of 1–999, in order: hundreds, tens, ones (a teen is one part). */
function bgParts(n: number, gender: Gender): string[] {
  const parts: string[] = [];
  if (n >= 100) parts.push(BG_HUNDREDS[Math.floor(n / 100)] ?? "");
  const rest = n % 100;
  if (rest >= 20) {
    parts.push(BG_TENS[Math.floor(rest / 10)] ?? "");
    if (rest % 10 !== 0) parts.push(bgOne(rest % 10, gender));
  } else if (rest >= 10) parts.push(BG_TEENS[rest - 10] ?? "");
  else if (rest > 0) parts.push(bgOne(rest, gender));
  return parts;
}

/** Bulgarian puts „и“ before the last part: двадесет и едно, сто и пет, хиляда сто и двадесет. */
function bgJoin(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(" ")} и ${parts.at(-1)}`;
}

function bgIntegerParts(n: number, gender: Gender): string[] {
  const parts: string[] = [];
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  if (millions > 0) parts.push(millions === 1 ? "един милион" : `${bgJoin(bgParts(millions, "m"))} милиона`);
  if (thousands > 0) parts.push(thousands === 1 ? "хиляда" : `${bgJoin(bgParts(thousands, "f"))} хиляди`);
  parts.push(...bgParts(n % 1000, gender));
  return parts;
}

function bgInteger(n: number, gender: Gender = "n"): string {
  if (n === 0) return "нула";
  if (n >= 1_000_000_000) return digitByDigit(BG, String(n));
  return bgJoin(bgIntegerParts(n, gender));
}

/**
 * The ordinal of `n` (masculine, or feminine for „година“): only its last part
 * changes — двадесет и първи, две хиляди двадесет и шеста. Undefined when the
 * last part is a round hundred or thousand, whose ordinal fuses with what is
 * before it.
 */
function bgOrdinal(n: number, gender: "m" | "f"): string | undefined {
  if (n <= 0 || n % 100 === 0) return undefined;
  const parts = bgIntegerParts(n, "m");
  const rest = n % 100;
  const last = rest < 10 ? BG_ORDINAL_ONES[rest] : rest % 10 === 0 || rest < 20 ? `${parts.at(-1)}и` : BG_ORDINAL_ONES[rest % 10];
  if (last === undefined) return undefined;
  const word = gender === "f" ? `${last.slice(0, -1)}а` : last;
  return bgJoin([...parts.slice(0, -1), word]);
}

const BG: Language = {
  // Bulgarian groups thousands with a space and marks decimals with a comma (a point is read as one too).
  number: String.raw`\d{1,3}(?:[  ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`,
  parse: (raw) => {
    const [whole = "0", fraction] = raw.replace(/[  ]/g, "").split(/[.,]/);
    return fraction === undefined ? { whole } : { whole, fraction };
  },
  integer: bgInteger,
  // A masculine count ending in one takes the singular (двадесет и един градус), except eleven.
  takesOne: (n) => n % 10 === 1 && n % 100 !== 11,
  // Up to two digits with no leading zero are read as a number („три цяло и двадесет и пет“), others digit by digit.
  decimal: (whole, fraction) =>
    /^[1-9]\d?$/.test(fraction) ? `${whole} цяло и ${bgInteger(Number(fraction))}` : `${whole} цяло ${digitByDigit(BG, fraction)}`,
  and: "и",
  minus: "минус",
  dot: "точка",
  date: (year, month, day) => {
    const name = BG_MONTHS[month - 1];
    const dayWord = day >= 1 && day <= 31 ? bgOrdinal(day, "m") : undefined;
    if (name === undefined || dayWord === undefined) return undefined;
    const yearWord = bgOrdinal(year, "f");
    return `${dayWord} ${name} ${yearWord === undefined ? `${bgInteger(year)} година` : `${yearWord} година`}`;
  },
  time: (hours, minutes, seconds) => {
    if (hours === 24 && minutes === 0) return "полунощ";
    const clock =
      minutes === 0 ? `${bgInteger(hours, "m")} ${hours === 1 ? "час" : "часа"}` : `${bgInteger(hours, "m")} и ${bgInteger(minutes, "f")}`;
    if (seconds === undefined) return clock;
    return `${clock} и ${bgInteger(seconds, "f")} ${seconds === 1 ? "секунда" : "секунди"}`;
  },
  magnitudes: [
    [/хиляди|хил\./, "хиляди"],
    [/милиона|млн\./, "милиона"],
    [/милиарда|млрд\./, "милиарда"],
  ],
  units: [
    [/%/, { gender: "m", one: "процент", many: "процента" }],
    [/°\s?C/, { gender: "m", one: "градус по Целзий", many: "градуса по Целзий" }],
    [/°/, { gender: "m", one: "градус", many: "градуса" }],
    [/км\/ч|km\/h/, { gender: "m", one: "километър в час", many: "километра в час" }],
    [/км|km/, { gender: "m", one: "километър", many: "километра" }],
    [/кг|kg/, { gender: "m", one: "килограм", many: "килограма" }],
    [/см|cm/, { gender: "m", one: "сантиметър", many: "сантиметра" }],
    [/лв\.?/, { gender: "m", one: "лев", many: "лева" }],
  ],
  currencies: {
    $: { gender: "m", one: "долар", many: "долара", minor: { gender: "m", one: "цент", many: "цента" } },
    "€": { gender: "n", one: "евро", many: "евро", minor: { gender: "m", one: "цент", many: "цента" } },
    "£": { gender: "m", one: "паунд", many: "паунда", minor: { gender: "n", one: "пени", many: "пенса" } },
  },
};

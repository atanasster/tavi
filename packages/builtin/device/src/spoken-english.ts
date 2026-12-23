/** How English says numbers, dates, times and money. */
import { type Counted, digitByDigit, keptStop, type Language } from "./spoken-language.js";

const ONES = [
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
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = [
  [1_000_000_000, "billion"],
  [1_000_000, "million"],
  [1000, "thousand"],
] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function integer(n: number): string {
  if (n < 20) return ONES[n] ?? String(n);
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 === 0 ? "" : `-${ONES[n % 10]}`}`;
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 === 0 ? "" : ` ${integer(n % 100)}`}`;
  for (const [size, name] of SCALES)
    if (n >= size) return `${integer(Math.floor(n / size))} ${name}${n % size === 0 ? "" : ` ${integer(n % size)}`}`;
  return String(n);
}

const IRREGULAR_ORDINALS: Readonly<Record<string, string>> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

function ordinal(n: number): string {
  const words = integer(n);
  const last = /[a-z]+$/.exec(words)?.[0] ?? "";
  const head = words.slice(0, words.length - last.length);
  const irregular = IRREGULAR_ORDINALS[last];
  if (irregular !== undefined) return `${head}${irregular}`;
  if (last.endsWith("y")) return `${head}${last.slice(0, -1)}ieth`;
  return `${words}th`;
}

/** A year of the 1100s to the 1900s in its two halves ("nineteen eighty-nine"), any other as a number. */
function year(n: number): string {
  if (n < 1100 || n > 1999) return integer(n);
  const rest = n % 100;
  return `${integer(Math.floor(n / 100))} ${rest === 0 ? "hundred" : rest < 10 ? `oh ${integer(rest)}` : integer(rest)}`;
}

function date(yearOf: number, month: number, day: number): string | undefined {
  const name = MONTHS[month - 1];
  if (name === undefined || day < 1 || day > 31) return undefined;
  return `${name} ${ordinal(day)}, ${year(yearOf)}`;
}

/** A time on the clock; an afternoon hour of a 24-hour one is said as people say it ("two thirty PM"). */
function time(hours: number, minutes: number, seconds: number | undefined, half: string | undefined): string {
  if (half === undefined && minutes === 0 && seconds === undefined && hours % 24 === 0) return "midnight";
  const said = half?.toUpperCase() ?? (hours === 0 || hours === 24 ? "AM" : hours > 12 ? "PM" : undefined);
  const hour = integer(hours % 12 === 0 ? 12 : hours % 12);
  const clock =
    minutes === 0
      ? `${hour}${said === undefined && seconds === undefined ? " o'clock" : ""}`
      : `${hour} ${minutes < 10 ? `oh ${integer(minutes)}` : integer(minutes)}`;
  const to = seconds === undefined ? clock : `${clock} and ${integer(seconds)} ${seconds === 1 ? "second" : "seconds"}`;
  return said === undefined ? to : `${to} ${said}`;
}

const MONTH =
  "(Jan(?:uary|\\.)?|Feb(?:ruary|\\.)?|Mar(?:ch|\\.)?|Apr(?:il|\\.)?|May|June?|July?|Aug(?:ust|\\.)?|Sept?(?:ember|\\.)?|Oct(?:ober|\\.)?|Nov(?:ember|\\.)?|Dec(?:ember|\\.)?)";
const DAY = "(?:[12]\\d|3[01]|0?[1-9])(?:st|nd|rd|th)?";
const monthOf = (written: string): string => MONTHS.find((name) => name.startsWith(written.slice(0, 3))) ?? written;
/** The days in `list` ("24, 25 and 26") each as an ordinal. */
const days = (list: string): string => list.replace(/(\d+)(?:st|nd|rd|th)?/g, (_match, day: string) => ordinal(Number(day)));
/** What a four-digit number is not a year before. */
const NOT_A_YEAR =
  "(?![\\d:]|[.,]\\d|\\s?[%°$€£¥]|\\s(?:dollars?|euros?|pounds?|cents?|points?|percent|degrees|people|miles?|feet|calories|k?m|kg|g|ml)\\b)";

function dates(text: string): string {
  return (
    text
      // 12/24/2026 or 24/12/2026: which is the month is known only when the other cannot be one.
      .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, (match, a: string, b: string, y: string) => {
        const [first, second] = [Number(a), Number(b)];
        if (first <= 12 && second <= 12 && first !== second) return match;
        return (first > 12 ? date(Number(y), second, first) : date(Number(y), first, second)) ?? match;
      })
      // December 23, December 24 to 26, December 23, 2026
      .replace(
        new RegExp(
          `\\b${MONTH}\\s(${DAY}(?:(?:,\\s${DAY})*,?\\s(?:and|to|or)\\s${DAY})?)(?:,?\\s(\\d{4}))?(?![\\d:%°/]|[.,]\\d|\\s?[ap]\\.?m\\b)`,
          "g",
        ),
        (_match, month: string, list: string, y: string | undefined) =>
          `${monthOf(month)} ${days(list)}${y === undefined ? "" : `, ${year(Number(y))}`}`,
      )
      // 23 December, the 23rd of December 2026, 24, 25 and 26 December
      .replace(
        new RegExp(
          `(?<![\\d.,:/$€£-])(the\\s)?(${DAY}(?:(?:,\\s${DAY})*,?\\s(?:and|to|or)\\s${DAY})?)\\s(?:of\\s)?${MONTH}(?![a-z])(?:,?\\s(\\d{4})(?![\\d:.,]\\d))?`,
          "g",
        ),
        (_match, _the: string | undefined, list: string, month: string, y: string | undefined) =>
          `the ${days(list)} of ${monthOf(month)}${y === undefined ? "" : `, ${year(Number(y))}`}`,
      )
  );
}

function years(text: string): string {
  return (
    text
      // the 2000s, the 1990s, the 90s
      .replace(/(?<![\d.,])([1-9])000['’]?s\b/g, (_match, thousands: string) => `${integer(Number(thousands))} thousands`)
      .replace(/(?<![\d.,'’])(1[1-9]|20)?['’]?([1-9]0)['’]?s\b/g, (_match, century: string | undefined, tens: string) => {
        const decade = `${integer(Number(tens)).slice(0, -1)}ies`;
        return century === undefined ? decade : `${integer(Number(century))} ${decade}`;
      })
      .replace(
        new RegExp(
          `(?<=(?:^|\\b(?:in|since|from|until|till|by|before|after|during|around|about|to|of|and|or|year|the|early|late|mid|was|is|${MONTHS.join("|")})\\s|\\())(1[1-9]\\d\\d)${NOT_A_YEAR}`,
          "gi",
        ),
        (_match, y: string) => year(Number(y)),
      )
  );
}

function times(text: string): string {
  const half = "(?:\\s?([ap])\\.?m(?:\\.|\\b))?";
  return text
    .replace(/(\d:[0-5]\d(?:\s?[ap]\.?m\.?)?)\s?[-–—]\s?(?=\d{1,2}:[0-5]\d)/gi, "$1 to ")
    .replace(
      new RegExp(`(?<![\\d:.,])([01]?\\d|2[0-4]):([0-5]\\d)(?::([0-5]\\d))?${half}(?![\\d:])`, "gi"),
      (match, h: string, m: string, s: string | undefined, half: string | undefined, offset: number, line: string) =>
        time(Number(h), Number(m), s === undefined ? undefined : Number(s), half === undefined ? undefined : `${half}m`) +
        keptStop(match, line.slice(offset + match.length)),
    )
    .replace(
      /(?<![\d:.,])(1[0-2]|[1-9])\s?([ap])\.?m(?:\.|\b)/gi,
      (match, h: string, half: string, offset: number, line: string) =>
        time(Number(h), 0, undefined, `${half}m`) + keptStop(match, line.slice(offset + match.length)),
    );
}

const unit = (one: string, many = `${one}s`): Counted => ({ gender: "n", one, many });

export const ENGLISH: Language = {
  number: "\\d{1,3}(?:,\\d{3}){1,5}(?:\\.\\d+)?|\\d+(?:\\.\\d+)?",
  parse: (raw) => {
    const [whole = "0", fraction] = raw.replace(/,/g, "").split(".");
    return fraction === undefined ? { whole } : { whole, fraction };
  },
  integer: (n) => integer(n),
  takesOne: (n) => n === 1,
  decimal: (whole, fraction) => `${whole} point ${digitByDigit(ENGLISH, fraction)}`,
  and: "and",
  minus: "minus",
  plus: "plus",
  about: "about",
  dot: "dot",
  to: "to",
  score: "to",
  times: "times",
  dividedBy: "divided by",
  equals: "equals",
  slash: (left, right) =>
    left === 24 && right === 7 ? "" : left <= right && [5, 10, 100].includes(right) ? "out of" : left > right ? "over" : "slash",
  fractions: {
    "1/2": ["one half", "a half"],
    "1/3": ["one third", "a third"],
    "2/3": ["two thirds", "two thirds"],
    "1/4": ["one quarter", "a quarter"],
    "3/4": ["three quarters", "three quarters"],
  },
  numbered: "number",
  date,
  phrases: (text) => years(dates(times(text))).replace(/\b(\d{1,9})(st|nd|rd|th)\b/g, (_match, digits: string) => ordinal(Number(digits))),
  magnitudes: [
    { written: /thousand|k\b/, said: "thousand", gender: "n" },
    { written: /million|M\b/, said: "million", gender: "n" },
    { written: /billion|bn\b|B\b/, said: "billion", gender: "n" },
    { written: /trillion|T\b/, said: "trillion", gender: "n" },
  ],
  units: [
    [/%/, unit("percent", "percent")],
    [/°\s?C|(?<=\s)C\b/, unit("degree Celsius", "degrees Celsius")],
    [/°\s?F|(?<=\s)F\b/, unit("degree Fahrenheit", "degrees Fahrenheit")],
    // An angle: what a device that moves says it turned.
    [/°/, unit("degree")],
    [/km\/h|kph|kmh/, unit("kilometer per hour", "kilometers per hour")],
    [/mph/, unit("mile per hour", "miles per hour")],
    [/m\/s/, unit("meter per second", "meters per second")],
    [/km²/, unit("square kilometer")],
    [/m²/, unit("square meter")],
    [/m³/, unit("cubic meter")],
    [/km/, unit("kilometer")],
    [/kg/, unit("kilogram")],
    [/cm/, unit("centimeter")],
    [/mm/, unit("millimeter")],
    [/mg/, unit("milligram")],
    [/ml|mL/, unit("milliliter")],
    [/min\b\.?/, unit("minute")],
    [/mi/, unit("mile")],
    [/hrs?\b\.?|h/, unit("hour")],
    [/secs?\b\.?/, unit("second")],
    [/lbs?\b\.?/, unit("pound")],
    [/oz\b\.?/, unit("ounce")],
    [/ft\b\.?/, unit("foot", "feet")],
    [/kWh/, unit("kilowatt hour")],
    [/kW/, unit("kilowatt")],
    [/hPa/, unit("hectopascal")],
    [/GB/, unit("gigabyte")],
    [/MB/, unit("megabyte")],
    [/TB/, unit("terabyte")],
    [/m/, unit("meter")],
    [/g/, unit("gram")],
    [/[lL]/, unit("liter")],
  ],
  currencies: [
    { before: /(?:US)?\$|USD/, after: /\$|USD|(?:US\s)?dollars?/, ...unit("dollar"), minor: unit("cent") },
    { before: /€|EUR/, after: /€|EUR|euros?/, ...unit("euro"), minor: unit("cent") },
    { before: /£|GBP/, after: /£|GBP/, ...unit("pound"), minor: { gender: "n", one: "penny", many: "pence" } },
    { before: /¥|JPY/, after: /¥|JPY/, ...unit("yen", "yen") },
    { before: /BGN/, after: /BGN/, ...unit("lev", "leva"), minor: unit("stotinka", "stotinki") },
  ],
  per: "per",
  each: {
    l: "liter",
    L: "liter",
    kg: "kilogram",
    g: "gram",
    oz: "ounce",
    lb: "pound",
    h: "hour",
    hr: "hour",
    mo: "month",
    yr: "year",
    kWh: "kilowatt hour",
  },
};

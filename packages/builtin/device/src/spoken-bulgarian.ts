/** How Bulgarian says numbers, dates, times and money, and how a number agrees with what it counts. */
import { type Counted, digitByDigit, type Gender, keptStop, type Language } from "./spoken-language.js";

const ONES = ["нула", "едно", "две", "три", "четири", "пет", "шест", "седем", "осем", "девет"];
const TEENS = [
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
const TENS = ["", "", "двадесет", "тридесет", "четиридесет", "петдесет", "шестдесет", "седемдесет", "осемдесет", "деветдесет"];
const HUNDREDS = ["", "сто", "двеста", "триста", "четиристотин", "петстотин", "шестстотин", "седемстотин", "осемстотин", "деветстотин"];
const MONTHS = ["януари", "февруари", "март", "април", "май", "юни", "юли", "август", "септември", "октомври", "ноември", "декември"];
/** Ordinals of 1–9, masculine: първи, втори …; the feminine ends in -а (първа, втора), the neuter in -о. */
const ORDINAL_ONES = ["", "първи", "втори", "трети", "четвърти", "пети", "шести", "седми", "осми", "девети"];
/** A round hundred's ordinal and a round thousand's, without the ending: хиляда и деветстотна, двехилядна. */
const ORDINAL_HUNDREDS = ["", "стот", "двестот", "тристот", "четиристот", "петстот", "шестстот", "седемстот", "осемстот", "деветстот"];
const ORDINAL_THOUSANDS = ["", "хиляд", "двехиляд", "трихиляд"];

/** 1 and 2 agree with what they count: един/два (masculine), една/две (feminine), едно/две (neuter). */
function one(n: number, gender: Gender): string {
  if (n === 1) return gender === "m" ? "един" : gender === "f" ? "една" : "едно";
  if (n === 2) return gender === "m" ? "два" : "две";
  return ONES[n] ?? String(n);
}

/** The parts of 1–999, in order: hundreds, tens, ones (a teen is one part). */
function parts(n: number, gender: Gender): string[] {
  const said: string[] = [];
  if (n >= 100) said.push(HUNDREDS[Math.floor(n / 100)] ?? "");
  const rest = n % 100;
  if (rest >= 20) {
    said.push(TENS[Math.floor(rest / 10)] ?? "");
    if (rest % 10 !== 0) said.push(one(rest % 10, gender));
  } else if (rest >= 10) said.push(TEENS[rest - 10] ?? "");
  else if (rest > 0) said.push(one(rest, gender));
  return said;
}

/** Bulgarian puts „и“ before the last part: двадесет и едно, сто и пет, хиляда сто и двадесет. */
function join(said: readonly string[]): string {
  if (said.length <= 1) return said[0] ?? "";
  return `${said.slice(0, -1).join(" ")} и ${said.at(-1)}`;
}

function integerParts(n: number, gender: Gender): string[] {
  const said: string[] = [];
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  if (millions > 0) said.push(millions === 1 ? "един милион" : `${join(parts(millions, "m"))} милиона`);
  if (thousands > 0) said.push(thousands === 1 ? "хиляда" : `${join(parts(thousands, "f"))} хиляди`);
  said.push(...parts(n % 1000, gender));
  return said;
}

function integer(n: number, gender: Gender = "n"): string {
  if (n === 0) return "нула";
  if (n >= 1_000_000_000) return digitByDigit(BULGARIAN, String(n));
  return join(integerParts(n, gender));
}

/**
 * The ordinal of `n`: only its last part changes — двадесет и първи, две хиляди двадесет и шеста, хиляда и
 * деветстотна. Undefined for zero and a round thousand past the few that years need.
 */
function ordinal(n: number, gender: Gender): string | undefined {
  if (n <= 0) return undefined;
  const ending = gender === "f" ? "а" : gender === "n" ? "о" : "и";
  if (n % 100 === 0) {
    const round = n % 1000 === 0 ? ORDINAL_THOUSANDS[n / 1000] : ORDINAL_HUNDREDS[(n % 1000) / 100];
    if (round === undefined) return undefined;
    const word = gender === "m" ? `${round}ен` : `${round}н${ending}`;
    return n % 1000 === 0 ? word : join([...integerParts(n - (n % 1000), "m"), word]);
  }
  const said = integerParts(n, "m");
  const rest = n % 100;
  const last = rest < 10 ? ORDINAL_ONES[rest] : rest % 10 === 0 || rest < 20 ? `${said.at(-1)}и` : ORDINAL_ONES[rest % 10];
  return last === undefined ? undefined : join([...said.slice(0, -1), `${last.slice(0, -1)}${ending}`]);
}

const year = (n: number): string => `${ordinal(n, "f") ?? integer(n)} година`;

function date(yearOf: number, month: number, day: number): string | undefined {
  const name = MONTHS[month - 1];
  const said = day >= 1 && day <= 31 ? ordinal(day, "m") : undefined;
  return name === undefined || said === undefined ? undefined : `${said} ${name} ${year(yearOf)}`;
}

function time(hours: number, minutes: number, seconds: number | undefined, marked: boolean): string {
  if (seconds === undefined && minutes === 0 && hours % 24 === 0) return "полунощ";
  const oclock = hours === 1 && minutes === 0 ? "час" : "часа";
  const clock =
    minutes === 0 ? `${integer(hours, "m")} ${oclock}` : `${integer(hours, "m")} и ${integer(minutes, "f")}${marked ? ` ${oclock}` : ""}`;
  if (seconds === undefined) return clock;
  return `${clock} и ${integer(seconds, "f")} ${seconds === 1 ? "секунда" : "секунди"}`;
}

const MONTH = `(${MONTHS.join("|")})(?!\\p{L})`;
const DAY = "(?:[12]\\d|3[01]|0?[1-9])(?:-(?:ви|ри|ти|ми))?";
/** The mark of a year: „1989 г.“, „1989 година“. */
const YEAR_MARK = "(?:г\\.?|год\\.?|година(?:та)?)(?!\\p{L})";

function dates(text: string): string {
  return (
    text
      // 23.12.2026 г.
      .replace(
        new RegExp(`(?<![\\d./])(\\d{1,2})[./](\\d{1,2})[./](\\d{4})(?![\\d/])(\\s?${YEAR_MARK})?`, "gu"),
        (match, d: string, m: string, y: string, mark: string | undefined, offset: number, line: string) => {
          const said = date(Number(y), Number(m), Number(d));
          return said === undefined ? match : `${said}${keptStop(mark ?? "", line.slice(offset + match.length))}`;
        },
      )
      // 23 декември, 24, 25 и 26 декември, 23 декември 2026 г.
      .replace(
        new RegExp(
          `(?<![\\p{L}\\p{N}.,:/$€-])(${DAY}(?:(?:,\\s${DAY})*\\s(?:и|до|или|към|срещу)\\s${DAY})?)\\s${MONTH}(?:\\s(\\d{3,4})(?![\\d:]|[.,]\\d)(\\s?${YEAR_MARK})?)?`,
          "giu",
        ),
        (match, list: string, month: string, y: string | undefined, mark: string | undefined, offset: number, line: string) => {
          const days = list.replace(/(\d+)(?:-\p{L}+)?/gu, (day, digits: string) => ordinal(Number(digits), "m") ?? day);
          return `${days} ${month}${y === undefined ? "" : ` ${year(Number(y))}`}${keptStop(mark ?? "", line.slice(offset + match.length))}`;
        },
      )
      // през декември 2026
      .replace(
        new RegExp(`(?<!\\p{L})${MONTH}\\s(\\d{4})(?![\\d:]|[.,]\\d)(\\s?${YEAR_MARK})?`, "giu"),
        (match, month: string, y: string, mark: string | undefined, offset: number, line: string) =>
          `${month} ${year(Number(y))}${keptStop(mark ?? "", line.slice(offset + match.length))}`,
      )
  );
}

function years(text: string): string {
  return (
    text
      // 1989 г., 1969 до 1989 г.: „г.“ after a small number is years, and „200 г брашно“ is grams.
      .replace(
        new RegExp(`(?<![\\p{N}.,:/-])(?:(\\d{3,4})(\\s(?:до|и|или)\\s))?(\\d{1,4})\\s?(${YEAR_MARK})`, "gu"),
        (match, from: string | undefined, joins: string, y: string, mark: string, offset: number, line: string) => {
          const n = Number(y);
          const after = keptStop(mark, line.slice(offset + match.length));
          const start = from === undefined ? "" : `${ordinal(Number(from), "f") ?? integer(Number(from))}${joins}`;
          // „1500 г захар“, „от 500 г. брашно“: a round weight, where no „през“ says it is a year.
          const dated = mark.startsWith("год") || /през\s$/iu.test(line.slice(0, offset));
          if (n >= 1000) return !dated && mark === "г" && n % 100 === 0 && n < 1900 ? match : `${start}${year(n)}${after}`;
          if (n >= 100) {
            const from = n % 10 !== 0 && /(?:към|след|преди|до|от)\s$/iu.test(line.slice(0, offset));
            return dated || from ? `${start}${year(n)}${after}` : match;
          }
          return mark === "г." || mark === "год." ? `${start}${integer(n, "f")} ${n === 1 ? "година" : "години"}${after}` : match;
        },
      )
      // през 1989, от 1945 до 1989.
      .replace(/(?<=(?:^|\P{L})през\s)(1[1-9]\d\d|20\d\d)(?![\p{N}:-]|[.,]\d|\s\p{L}+а(?!\p{L}))/giu, (y) => ordinal(Number(y), "f") ?? y)
      .replace(
        /(?<=(?:^|\P{L})(?:от|до|след|преди|към)\s)(1[89]\d\d|20\d\d)(?=\s(?:до|и)\s\d{4}(?!\d)|[.,;!?)]*(?:\s*$|\s+\p{Lu})|[;)]|,\s)/giu,
        (y) => ordinal(Number(y), "f") ?? y,
      )
  );
}

function times(text: string): string {
  const mark = "(?:\\s?(ч\\.?|часа?)(?!\\p{L}))?";
  return (
    text
      .replace(/(\d:[0-5]\d(?:\s?(?:ч\.?|часа?))?)\s?[-–—]\s?(?=\d{1,2}:[0-5]\d)/gu, "$1 до ")
      // 14.30 ч.: a full stop between hours and minutes only where the mark says it is a time.
      .replace(/(?<![\d.,:])([01]?\d|2[0-3])\.([0-5]\d)(?=\s?(?:ч\.?|часа)(?!\p{L}))/gu, "$1:$2")
      .replace(
        new RegExp(`(?<![\\d:.,])([01]?\\d|2[0-4]):([0-5]\\d)(?::([0-5]\\d))?${mark}(?![\\d:])`, "gu"),
        (match, h: string, m: string, s: string | undefined, hour: string | undefined, offset: number, line: string) =>
          `${time(Number(h), Number(m), s === undefined ? undefined : Number(s), hour !== undefined)}${keptStop(hour ?? "", line.slice(offset + match.length))}`,
      )
      // половин ч.: the fraction is said by now
      .replace(/(?<=(?:половин|половина|четвърт|четвърти)\s)ч(?:\.(?=\s+\p{Ll}|[,;:)]))?(?!\p{L})/gu, "час")
      // 14 ч., 2 часа
      .replace(
        /(?<![\p{N}.,:])(\d{1,2})\s?(ч\.?|часа?)(?!\p{L})/gu,
        (match, h: string, hour: string, offset: number, line: string) =>
          `${integer(Number(h), "m")} ${Number(h) === 1 ? "час" : "часа"}${keptStop(hour, line.slice(offset + match.length))}`,
      )
  );
}

/** „3-ти“, „21-ва“, „1-во“ and „20-те“, „1969-а“; „3-ма“ is three people. */
function ordinals(text: string): string {
  return text
    .replace(
      /(?<![\p{L}\p{N}.,-])(\d{1,4})-([вртм]?(?:и(?:ят|я)?|а(?:та)?|о(?:то)?)|те)(?!\p{L})/gu,
      (match, digits: string, ending: string) => {
        const n = Number(digits);
        if (ending === "те") return n === 2 ? "двете" : `${integer(n)}те`;
        const people = ["двама", "трима", "четирима", "петима", "шестима"][n - 2];
        if (ending === "ма" && people !== undefined) return people;
        // The article: първият, първата, първото. „5-та“ and „1-то“ are the word's own ending, not one.
        const article =
          /^[вртм]?и(ят|я)$/u.exec(ending)?.[1] ?? /^[вртм]?а(та)$/u.exec(ending)?.[1] ?? /^[вртм]?о(то)$/u.exec(ending)?.[1] ?? "";
        const said = ordinal(n, /^[вртм]?а/u.test(ending) ? "f" : /^[вртм]?о/u.test(ending) ? "n" : "m");
        return said === undefined ? match : `${said}${article}`;
      },
    )
    .replace(/(?<![\p{L}\p{N}.,-])(\d{1,2})\s(век)(?!\p{L})/gu, (match, digits: string, word: string) =>
      digits === "1" ? match : `${ordinal(Number(digits), "m") ?? digits} ${word}`,
    );
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));
/** Masculine words whose form after two does not end as most do („два дни“), or ends as a neuter plural's does („два месеца“). */
const MASCULINE = words("дни дена души пъти билета пакета куплета магнита месеца танца конеца палеца");
/** Neuter plurals that end as a masculine word's form after two does („две места“, „два града“). */
const NEUTER = words(
  "места писма села неща числа правила легла колела крила стъкла имена семена времена племена тела дела чувства средства агентства хапчета братя крака ръце платна петна блата вина масла кресла ведра пера животни насекоми",
);
/**
 * Feminine words that end as a masculine one does („една вечер“), and those that may stand in the singular after 21,
 * where most words in -а are masculine („двадесет и една минута“, „двадесет и един часа“).
 */
const FEMININE = /(?:ост|част|нощ|вечер|песен|степен|есен|пролет|сол|минута|секунда|година|седмица|миля|стотинка|унция|страница|точка)$/u;
/** Words after a number that say nothing of what it counts. */
const NOT_COUNTED = words("без към над под при през след пред като или най още беше има това този тази общо процентни");
const NUMBER_WORDS = new Set([...ONES, ...TEENS, ...TENS, ...HUNDREDS, "един", "една", "два", "и", "до", "или", "хиляда", "хиляди"]);

/**
 * The gender of what `n` counts, told from the word after it as it stands there: „1 минута“, „2 часа“, „21 дни“. Only
 * 1 and 2 show it. A word it cannot tell is taken as neuter, as a number that counts nothing is.
 */
function genderOf(after: string, n: number): Gender {
  // A name after a number is not what it counts: „1 Славия“.
  const next = /^\s\p{Lu}/u.test(after) ? [] : (/^(?:\s[\p{L}\p{N}]+){1,8}/u.exec(after)?.[0] ?? "").trim().toLowerCase().split(" ");
  // "2 до 3 часа": the noun after the second number is the first one's too.
  const paired = /^(?:до|или|и)$/u.test(next[0] ?? "") && (/^\d/u.test(next[1] ?? "") || NUMBER_WORDS.has(next[1] ?? ""));
  const single = n === 1 && !paired;
  const word = (paired ? next.find((one) => !NUMBER_WORDS.has(one) && !/^\d/u.test(one)) : next[0]) ?? "";
  if (word.length < 3 || NOT_COUNTED.has(word) || NEUTER.has(word)) return "n";
  if (MASCULINE.has(word)) return "m";
  if (FEMININE.test(word)) return "f";
  // „една минута“, but „два часа“ and „двадесет и един часа“.
  if (/[ая]$/u.test(word)) return single ? "f" : /(?:йца|дца|рца|ща|ия|ета)$/u.test(word) ? "n" : "m";
  // „двадесет и една минути“; a neuter word after one ends so too („едно такси“).
  if (word.endsWith("и")) return single ? "n" : "f";
  return /[^аеиоуъюя]$/u.test(word) ? "m" : "n";
}

const m = (singular: string, plural = `${singular}а`): Counted => ({ gender: "m", one: singular, many: plural });
const f = (singular: string, plural = `${singular.slice(0, -1)}и`): Counted => ({ gender: "f", one: singular, many: plural });
const STOTINKA: Counted = f("стотинка");

/** 1,234.50 and 4.212,30: grouped as English or as German groups, told by both marks being there. */
const ENGLISH_GROUPS = /^\d{1,3}(?:,\d{3})+\.\d+$|^\d{1,3}(?:,\d{3}){2,}$/;
const GERMAN_GROUPS = /^\d{1,3}(?:\.\d{3})+,\d+$/;

export const BULGARIAN: Language = {
  // Bulgarian groups thousands with a space and marks decimals with a comma (a point is read as one too). A figure
  // copied from an English page keeps its own marks: "4,212.30".
  number:
    "\\d{1,3}(?:,\\d{3}){1,5}\\.\\d+|\\d{1,3}(?:,\\d{3}){2,5}(?!\\d)|\\d{1,3}(?:\\.\\d{3}){1,5},\\d+|\\d{1,3}(?: \\d{3}){1,5}(?!\\d)(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?",
  parse: (raw) => {
    const plain = ENGLISH_GROUPS.test(raw)
      ? raw.replace(/,/g, "")
      : GERMAN_GROUPS.test(raw)
        ? raw.replace(/\./g, "")
        : raw.replace(/ /g, "");
    const [whole = "0", fraction] = plain.split(/[.,]/);
    return fraction === undefined || (/^0+$/.test(fraction) && fraction.length !== 2) ? { whole } : { whole, fraction };
  },
  integer,
  // A masculine count ending in one takes the singular (двадесет и един градус), except eleven.
  takesOne: (n) => n % 10 === 1 && n % 100 !== 11,
  // Up to two digits with no leading zero are read as a number („три цяло и двадесет и пет“), others digit by digit.
  decimal: (whole, fraction) =>
    /^[1-9]\d?$/.test(fraction) ? `${whole} цяло и ${integer(Number(fraction))}` : `${whole} цяло ${digitByDigit(BULGARIAN, fraction)}`,
  and: "и",
  minus: "минус",
  plus: "плюс",
  about: "около",
  dot: "точка",
  to: "до",
  score: "на",
  scoring: /резултат|мач|побед|побежд|победи|спечел|загуб|завърш|равен|гол|срещу|би |сет/iu,
  times: "по",
  dividedBy: "делено на",
  equals: "е",
  slash: (left, right) =>
    left === 24 && right === 7 ? "" : left <= right && [5, 6, 10, 100].includes(right) ? "от" : left > right ? "на" : "наклонена черта",
  fractions: {
    "1/2": ["половин", "половина"],
    "1/3": ["една трета", "една трета"],
    "2/3": ["две трети", "две трети"],
    "1/4": ["една четвърт", "една четвърт"],
    "3/4": ["три четвърти", "три четвърти"],
  },
  numbered: "номер",
  date,
  phrases: (text) => ordinals(years(dates(times(text)))),
  genderOf,
  magnitudes: [
    { written: /хиляди|хил\./, said: "хиляди", gender: "f" },
    { written: /милиона|млн\.?/, said: "милиона", gender: "m" },
    { written: /милион/, said: "милион", gender: "m" },
    { written: /милиарда|млрд\.?/, said: "милиарда", gender: "m" },
    { written: /милиард/, said: "милиард", gender: "m" },
  ],
  units: [
    [/%/, m("процент")],
    [/°\s?[CС]|(?<=\s)[CС]\b/, m("градус по Целзий", "градуса по Целзий")],
    [/°\s?F/, m("градус по Фаренхайт", "градуса по Фаренхайт")],
    [/°/, m("градус")],
    [/хил\.?/, f("хиляда", "хиляди")],
    [/млн\.?/, m("милион")],
    [/млрд\.?/, m("милиард")],
    [/км\/ч|km\/h/, m("километър в час", "километра в час")],
    [/м\/с|m\/s/, m("метър в секунда", "метра в секунда")],
    [/км²|km²/, m("квадратен километър", "квадратни километра")],
    [/м²|m²|кв\.\s?м/, m("квадратен метър", "квадратни метра")],
    [/м³|m³|куб\.\s?м/, m("кубичен метър", "кубични метра")],
    [/км|km/, m("километър", "километра")],
    [/кг|kg/, m("килограм")],
    [/см|cm/, m("сантиметър", "сантиметра")],
    [/мм|mm/, m("милиметър", "милиметра")],
    [/мг|mg/, m("милиграм")],
    [/мл|ml/, m("милилитър", "милилитра")],
    [/мин\.?|min/, f("минута")],
    [/сек\.?/, f("секунда")],
    [/кВтч|kWh/, m("киловатчас")],
    [/кВт|kW/, m("киловат")],
    [/хПа|hPa/, m("хектопаскал")],
    [/бр\.?/, m("брой", "броя")],
    [/м|m/, m("метър", "метра")],
    [/г\.?|g/, m("грам")],
    [/л|l|L/, m("литър", "литра")],
  ],
  currencies: [
    { before: /(?:US)?\$|USD/, after: /\$|USD|(?:щатски )?долара?/, ...m("долар"), minor: m("цент") },
    { before: /€|EUR/, after: /€|EUR|евро/, gender: "n", one: "евро", many: "евро", minor: m("цент") },
    { before: /£|GBP/, after: /£|GBP|паунда?/, ...m("паунд"), minor: { gender: "n", one: "пени", many: "пенса" } },
    { before: /¥|JPY/, after: /¥|JPY/, ...f("йена", "йени") },
    { before: /BGN/, after: /BGN|лв\.?|лева?/, ...m("лев", "лева"), minor: STOTINKA },
  ],
  per: "за",
  each: {
    л: "литър",
    l: "литър",
    L: "литър",
    кг: "килограм",
    kg: "килограм",
    г: "грам",
    g: "грам",
    бр: "брой",
    ч: "час",
    кВтч: "киловатчас",
    kWh: "киловатчас",
  },
};

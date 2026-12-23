/**
 * The numbers a text names, by value, written in digits or said in words ("two hundred seventy-three dollars and forty
 * cents", "двеста седемдесет и три"): what a figure on a device's screen is checked against (`brief.ts`). A text that
 * can be read two ways ("2,925") gives both readings, since a figure is only refused when no reading holds it.
 */

/** One number a text names: its size, and whether it was below zero. */
export interface NamedNumber {
  readonly size: number;
  readonly below: boolean;
}

type Word = readonly [kind: "small" | "hundreds" | "hundred" | "thousand" | "million", value: number];

const WORDS: ReadonlyMap<string, Word> = new Map([
  ...listed(
    "small",
    0,
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen",
  ),
  ...listed(
    "small",
    1,
    "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth",
  ),
  ...listed(
    "small",
    0,
    "нула едно две три четири пет шест седем осем девет десет единадесет дванадесет тринадесет четиринадесет петнадесет шестнадесет седемнадесет осемнадесет деветнадесет",
  ),
  ...listed("small", 11, "единайсет дванайсет тринайсет четиринайсет петнайсет шестнайсет седемнайсет осемнайсет деветнайсет"),
  ...listed("small", 1, "първи втори трети четвърти пети шести седми осми девети десети"),
  ...listed("small", 1, "един два"),
  ...listed("small", 1, "една"),
  ...tens("twenty thirty forty fifty sixty seventy eighty ninety"),
  ...tens("двадесет тридесет четиридесет петдесет шестдесет седемдесет осемдесет деветдесет"),
  ...tens("двайсет трийсет четирийсет петдесет шейсет седемдесет осемдесет деветдесет"),
  ["thirtieth", ["small", 30]],
  ...["сто", "двеста", "триста", "четиристотин", "петстотин", "шестстотин", "седемстотин", "осемстотин", "деветстотин"].map(
    (word, at) => [word, ["hundreds", (at + 1) * 100]] as [string, Word],
  ),
  ["hundred", ["hundred", 100]],
  ...["thousand", "хиляда", "хиляди"].map((word) => [word, ["thousand", 1_000]] as [string, Word]),
  ...["million", "милион", "милиона"].map((word) => [word, ["million", 1_000_000]] as [string, Word]),
]);

function listed(kind: Word[0], from: number, words: string): [string, Word][] {
  return words.split(" ").map((word, at) => [word, [kind, from + at]]);
}
function tens(words: string): [string, Word][] {
  return words.split(" ").map((word, at) => [word, ["small", (at + 2) * 10]]);
}

const MONTHS: readonly RegExp[] = [
  /^(jan|януари)/u,
  /^(feb|февруари)/u,
  /^(march|mar$|март)/u,
  /^(apr|април)/u,
  /^(may$|май$)/u,
  /^(jun|юни)/u,
  /^(jul|юли)/u,
  /^(aug|август)/u,
  /^(sep|септември)/u,
  /^(oct|октомври)/u,
  /^(nov|ноември)/u,
  /^(dec|декември)/u,
];
const AND = new Set(["and", "и"]);
const POINT = new Set(["point", "цяло"]);
const MINUS = new Set(["minus", "минус"]);
/** A sum in two coins: what stands between "eleven dollars and fifty-two cents"'s two numbers. */
const COIN = /^(dollar|euro|pound|долар|евро|лев|лир)/u;
const HALF_COIN = /^(cent|pence|penny|цент|стотинк|пени)/u;
const BELOW_ZERO = /below zero|под нулата/iu;

/** The numbers `text` names, each once for every way it can be read. */
export function namedNumbers(text: string): readonly NamedNumber[] {
  const plain = plainDashes(text);
  const below = BELOW_ZERO.test(plain);
  const found = [...digitsIn(plain), ...wordsIn(plain)];
  return below ? found.flatMap((one) => [one, { ...one, below: true }]) : found;
}

/** `text` with one kind of dash and space, and a date's figures set apart ("24.12.2026" is three numbers). */
export function plainDashes(text: string): string {
  return text
    .replace(/[\u2010-\u2015\u2212]/gu, "-")
    .replace(/[\u00a0\u2009\u202f]/gu, " ")
    .replace(/\b(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})\b/gu, "$1 / $2 / $3");
}

function digitsIn(text: string): NamedNumber[] {
  const found: NamedNumber[] = [];
  for (const match of text.matchAll(/\d+(?:[ ,.]\d{3}(?!\d))*(?:[.,]\d+)?/gu)) {
    const before = text.slice(0, match.index);
    // A dash with a figure before it is a score or a range ("3-1", "3 - 1"), not a minus.
    const below = /(^|[^\d\s])\s*-\s?$/u.test(before) || /(^|\s)-$/u.test(before.replace(/\d\s+-$/u, ""));
    for (const size of readings(match[0])) found.push({ size, below });
  }
  return found;
}

/** Each way a written number can be read: its marks as thousands, or the last as the decimal one. */
function readings(written: string): ReadonlySet<number> {
  const joined = written.replaceAll(" ", "");
  const last = Math.max(joined.lastIndexOf("."), joined.lastIndexOf(","));
  const whole = Number(joined.replace(/[.,]/gu, ""));
  const all = new Set<number>(written.includes(" ") ? written.split(" ").map((part) => Number(part.replace(",", "."))) : []);
  if (last === -1) all.add(whole);
  else {
    all.add(Number(`${joined.slice(0, last).replace(/[.,]/gu, "")}.${joined.slice(last + 1)}`));
    if (joined.length - last === 4) all.add(whole);
  }
  return new Set([...all].filter(Number.isFinite));
}

interface Said {
  readonly value: number;
  readonly below: boolean;
  /** Its first token, and the one after its last. */
  readonly from: number;
  readonly to: number;
}

function wordsIn(text: string): NamedNumber[] {
  const tokens = text.toLowerCase().match(/\p{L}+|\d+(?:[.,]\d+)?/gu) ?? [];
  const said: Said[] = [];
  let at = 0;
  while (at < tokens.length) {
    const one = saidAt(tokens, at);
    if (one === undefined) {
      const token = tokens[at] ?? "";
      // Digits take part in a sum of coins ("11 dollars and 52 cents").
      if (/^\d/u.test(token)) said.push({ value: Number(token.replace(",", ".")), below: false, from: at, to: at + 1 });
      at += 1;
    } else {
      said.push(one);
      at = one.to;
    }
  }
  const found: NamedNumber[] = said.map(({ value, below }) => ({ size: value, below }));
  for (const [index, one] of said.entries()) {
    const next = said[index + 1];
    if (next === undefined) continue;
    const between = tokens.slice(one.to, next.from);
    // "nineteen twelve", "twenty twenty-six"
    if (between.length === 0 && one.value >= 10 && one.value <= 20 && next.value >= 10 && next.value < 100)
      found.push({ size: one.value * 100 + next.value, below: false });
    if (
      next.value < 100 &&
      COIN.test(between[0] ?? "") &&
      between.length <= 2 &&
      (HALF_COIN.test(tokens[next.to] ?? "") || between.length === 2)
    )
      found.push({ size: one.value + next.value / 100, below: one.below });
  }
  for (const token of tokens) {
    const month = MONTHS.findIndex((pattern) => pattern.test(token));
    if (month !== -1) found.push({ size: month + 1, below: false });
  }
  return found;
}

/** The number said from `tokens[from]` on, if one begins there. */
function saidAt(tokens: readonly string[], from: number): Said | undefined {
  let [total, current, at] = [0, 0, from];
  let last: Word | undefined;
  while (at < tokens.length) {
    // "one hundred and twelve", "двадесет и пет"; never "three and five".
    const joins = last !== undefined && AND.has(tokens[at] ?? "") && !(last[0] === "small" && last[1] < 20);
    const word = WORDS.get(tokens[joins ? at + 1 : at] ?? "");
    if (word === undefined || !follows(last, word, current)) break;
    const [kind, value] = word;
    if (kind === "small" || kind === "hundreds") current += value;
    else if (kind === "hundred") current = (last === undefined ? 1 : current) * 100;
    else {
      total += (last === undefined ? 1 : current) * value;
      current = 0;
    }
    last = word;
    at += joins ? 2 : 1;
  }
  if (last === undefined) return undefined;
  const below = MINUS.has(tokens[from - 1] ?? "");
  const whole = total + current;
  if (!POINT.has(tokens[at] ?? "")) return { value: whole, below, from, to: at };
  // "one point two", "две цяло и три"
  let decimals = "";
  let next = AND.has(tokens[at + 1] ?? "") ? at + 2 : at + 1;
  for (; next < tokens.length; next += 1) {
    const word = WORDS.get(tokens[next] ?? "");
    if (word?.[0] !== "small" || (decimals !== "" && word[1] >= 10)) break;
    decimals += String(word[1]);
  }
  return decimals === "" ? { value: whole, below, from, to: at } : { value: Number(`${String(whole)}.${decimals}`), below, from, to: next };
}

/** Whether `word` goes on the number `last` ended with, rather than beginning another. */
function follows(last: Word | undefined, word: Word, current: number): boolean {
  if (last === undefined) return true;
  const [kind, value] = word;
  if (kind === "small") return last[0] !== "small" || (last[1] >= 20 && value > 0 && value < 10);
  if (kind === "hundreds") return last[0] === "thousand" || last[0] === "million";
  if (kind === "hundred") return last[0] === "small" && current < 100;
  return last[0] !== "thousand" && last[0] !== kind;
}

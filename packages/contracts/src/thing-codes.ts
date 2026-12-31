/**
 * The code that a new thing is let in by, as it is printed on it or shown by an app that has it: eleven digits (twenty-one
 * where its maker says more in them), or what its QR code says.
 */

/** Verhoeff's check: the last digit of a typed code follows from the others, so one that was mistyped is known before anybody waits. */
const TURNS = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
] as const;
const PLACES = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
] as const;
const checks = (digits: string): boolean =>
  [...digits].reverse().reduce((sum, digit, at) => TURNS[sum]?.[PLACES[at % 8]?.[Number(digit)] ?? 0] ?? 0, 0) === 0;

const DIGITS = /^(?:\d{11}|\d{21})$/;
/** The longest that is taken for a code: that of a pack is as long as all that are in it. */
export const THING_CODE_MAX = 1_024;
const QR = /^MT:[0-9A-Z.-]{19,200}(?:\*[0-9A-Z.*-]*)?$/;

/** The code in what somebody typed, pasted or scanned; undefined for anything else, and for digits of which one is wrong. */
export function readThingCode(said: string): string | undefined {
  const text = said.trim();
  if (/^mt:/i.test(text)) {
    const qr = text.toUpperCase();
    return qr.length <= THING_CODE_MAX && QR.test(qr) ? qr : undefined;
  }
  const digits = text.replace(/[\s.\-\u2010-\u2015]/gu, "");
  return DIGITS.test(digits) && checks(digits) ? digits : undefined;
}

/** The codes of each thing that a square code is of: the one on a pack is of all that are in it. */
export function thingCodesIn(code: string): readonly string[] {
  if (!code.startsWith("MT:")) return [code];
  return code
    .slice(3)
    .split("*")
    .flatMap((one) => (one === "" ? [] : [`MT:${one}`]));
}

/** The apps a thing may be in already, those that a home is likely to have first; and how many minutes a code of theirs lives, where they say. */
export const THING_APPS = [
  { id: "apple", minutes: 5 },
  { id: "google", minutes: 3 },
  { id: "alexa", minutes: 15 },
  { id: "smartthings", minutes: 15 },
  { id: "govee" },
  { id: "tapo", minutes: 15 },
  { id: "aqara" },
  { id: "ikea" },
  { id: "other" },
] as const satisfies readonly { readonly id: string; readonly minutes?: number }[];
export type ThingApp = (typeof THING_APPS)[number]["id"];

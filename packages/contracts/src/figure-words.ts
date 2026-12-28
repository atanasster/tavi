import { makersFigure } from "./device-manifest.js";
import { INTL_LOCALE, type Locale } from "./i18n.js";

/**
 * A figure with its unit as a person reads it: a manifest writes `600` and `s`, `-2.7` and `Cel`, and a person is told
 * "10 minutes" and "-2.7 °C". For every reading and setting of every device, in tavi's page and in the phone app alike.
 */

const SECOND = 1;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The units of time that UCUM has and a device may count in, in seconds. */
const TIMES: Readonly<Record<string, number>> = { s: SECOND, min: MINUTE, h: HOUR, d: DAY };
/** Those that a length of time is said in, the longest first. */
const SAID_IN = [
  ["day", DAY],
  ["hour", HOUR],
  ["minute", MINUTE],
  ["second", SECOND],
] as const;

/** How a unit is written for a person, where UCUM writes it otherwise. */
const WRITTEN: Readonly<Record<string, string>> = {
  Cel: "°C",
  "[degF]": "°F",
  "[ppm]": "ppm",
  "[ppb]": "ppb",
  "dB[SPL]": "dB",
  "dB(A)": "dB",
  dBA: "dB",
  deg: "°",
  Ohm: "Ω",
  kOhm: "kΩ",
  MOhm: "MΩ",
  um: "µm",
  "ug/m3": "µg/m³",
  "mg/m3": "mg/m³",
  "m/s2": "m/s²",
};
/** Written with nothing between the figure and it. */
const CLOSE: readonly string[] = ["%", "°"];

/** `unit` as a person reads it beside a figure; undefined for none. */
export function unitWords(unit: string | undefined): string | undefined {
  if (unit === undefined || unit === "" || unit === "1") return undefined;
  return Object.hasOwn(WRITTEN, unit) ? WRITTEN[unit] : unit;
}

/** `value` in `unit`, in words: "10 minutes", "-2.7 °C", "45%". */
export function figureWords(locale: Locale, value: number, unit: string | undefined): string {
  const tag = INTL_LOCALE[locale];
  const second = unit === undefined || !Object.hasOwn(TIMES, unit) ? undefined : TIMES[unit];
  if (second !== undefined) {
    const seconds = value * second;
    // The longest that it is a whole number of: 90 seconds are no "1.5 minutes".
    const [name, length] = SAID_IN.find(([, one]) => seconds !== 0 && Number.isInteger(seconds / one)) ?? ["second", SECOND];
    return new Intl.NumberFormat(tag, { style: "unit", unit: name, unitDisplay: "long", maximumFractionDigits: 3 }).format(
      seconds / length,
    );
  }
  const figure = makersFigure(value, unit);
  // Never minus nothing, which nobody measures.
  const written = new Intl.NumberFormat(tag, { maximumFractionDigits: 6 }).format(figure.value + 0);
  const said = unitWords(figure.unit);
  return said === undefined ? written : `${written}${CLOSE.includes(said) ? "" : "\u00a0"}${said}`;
}

/** What a person typed as a figure: a comma is a point to many. Undefined for none. */
export function figureTyped(typed: string): number | undefined {
  const figure = Number(typed.trim().replace(",", "."));
  return typed.trim() === "" || !Number.isFinite(figure) ? undefined : figure;
}

/** Lengths of time that people choose among, in seconds. */
const LENGTHS = [
  ...[1, 2, 5, 10, 15, 30].map((many) => many * SECOND),
  ...[1, 2, 5, 10, 15, 20, 30].map((many) => many * MINUTE),
  ...[1, 2, 3, 6, 12].map((many) => many * HOUR),
  ...[1, 2, 7].map((many) => many * DAY),
];
/** A number that somebody may choose, as a setting of a device has it. */
export interface NumberToChoose {
  /** An `integer` is a whole number of its unit. */
  readonly type?: string | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
  readonly unit?: string | undefined;
}
/** How far a value may be from a step, as a share of it: what sums of fractions leave. */
const STEP_SLACK = 1e-6;
/**
 * The lengths of time to choose from for a setting that is one, in its own unit, with its ends and `now` among them: nobody
 * thinks of how often in seconds. They are not all that it takes, so whoever offers them leaves a way to type another.
 * Undefined for a setting that is none, or one with too few to choose from: a person types it.
 */
export function lengthsToChoose(
  { type, min, max, step = type === "integer" ? 1 : undefined, unit }: NumberToChoose,
  now: number | undefined,
): readonly number[] | undefined {
  const second = unit === undefined || !Object.hasOwn(TIMES, unit) ? undefined : TIMES[unit];
  if (second === undefined || min === undefined || max === undefined) return undefined;
  const isStep = (value: number): boolean => {
    const steps = step === undefined ? 0 : (value - min) / step;
    return value === max || Math.abs(steps - Math.round(steps)) <= STEP_SLACK;
  };
  const lengths = LENGTHS.map((seconds) => seconds / second).filter((value) => value >= min && value <= max && isStep(value));
  if (lengths.length < 2) return undefined;
  return [...new Set([min, ...lengths, max, ...(now === undefined ? [] : [now])])].toSorted((one, other) => one - other);
}

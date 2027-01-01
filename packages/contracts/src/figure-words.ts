import { makersFigure } from "./device-manifest.js";
import {
  HOME_TITLE_MAX,
  homeQuantityOf,
  isReadingKind,
  readingsInOrder,
  showsInOrder,
  type HomeReadingKind,
  type HomeShow,
} from "./home-sensors.js";
import { INTL_LOCALE, type Locale } from "./i18n.js";
import type { ENV_QUANTITIES } from "./sensor-kinds.js";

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

/** How many seconds one of `unit` is; undefined of a unit that counts no time. */
const secondsIn = (unit: string | undefined): number | undefined =>
  unit !== undefined && Object.hasOwn(TIMES, unit) ? TIMES[unit] : undefined;
/** Whether `unit` counts a length of time. */
export const isTimeUnit = (unit: string | undefined): boolean => secondsIn(unit) !== undefined;

/** What bytes are counted in as they grow, each 1,024 of the one before. */
const BYTES = ["B", "kB", "MB", "GB"] as const;
const BYTE_STEP = 1_024;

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

/**
 * A figure as it is said, wherever it is said: to four digits that count, and whole from a thousand. A page, a chat's card,
 * a terminal and what a model is told of the home all say this one, so that no two of them say 2,000 and 2000.4 of the same
 * kettle.
 */
export function saidFigure(value: number): number {
  // Never minus nothing, which nobody measures.
  return makersFigure(value, undefined).value + 0;
}

/** `unit` as a person reads it beside a figure; undefined for none. */
export function unitWords(unit: string | undefined): string | undefined {
  if (unit === undefined || unit === "" || unit === "1") return undefined;
  return Object.hasOwn(WRITTEN, unit) ? WRITTEN[unit] : unit;
}

/** `value` in `unit`, in words: "10 minutes", "-2.7 °C", "45%". */
export function figureWords(locale: Locale, value: number, unit: string | undefined): string {
  const tag = INTL_LOCALE[locale];
  const second = secondsIn(unit);
  if (second !== undefined) {
    const seconds = value * second;
    // The longest that it is a whole number of: 90 seconds are no "1.5 minutes".
    const [name, length] = SAID_IN.find(([, one]) => seconds !== 0 && Number.isInteger(seconds / one)) ?? ["second", SECOND];
    return new Intl.NumberFormat(tag, { style: "unit", unit: name, unitDisplay: "long", maximumFractionDigits: 3 }).format(
      seconds / length,
    );
  }
  if (unit === "By") {
    // In the largest that it is one of at the least: nobody reads memory in bytes.
    const at = Math.min(BYTES.length - 1, Math.max(0, Math.floor(Math.log(Math.abs(value)) / Math.log(BYTE_STEP))));
    const scaled = value / BYTE_STEP ** at;
    // To three digits, and never fewer than the whole ones: 1,023 bytes are no "1,020".
    const digits = Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2;
    const written = new Intl.NumberFormat(tag, { maximumFractionDigits: digits }).format(scaled);
    return `${written}\u00a0${BYTES[at] ?? "B"}`;
  }
  const figure = makersFigure(value, unit);
  const written = new Intl.NumberFormat(tag, { maximumFractionDigits: 6 }).format(saidFigure(value));
  const said = unitWords(figure.unit);
  return said === undefined ? written : `${written}${CLOSE.includes(said) ? "" : "\u00a0"}${said}`;
}

/**
 * About how long `value` in `unit` is, as a person says how long something has run: "3 days" of 262,143 seconds. In the
 * longest that it is one of at the least, and whole; what is under a minute, and what is less than nothing, as it is.
 * Undefined for a unit that counts no time.
 */
export function aboutHowLong(locale: Locale, value: number, unit: string | undefined): string | undefined {
  const second = secondsIn(unit);
  if (second === undefined) return undefined;
  const seconds = value * second;
  if (seconds < MINUTE) return figureWords(locale, value, unit);
  const [name, length] = SAID_IN.find(([, one]) => seconds >= one) ?? ["second", SECOND];
  const options = { style: "unit", unit: name, unitDisplay: "long", maximumFractionDigits: 0 } as const;
  return new Intl.NumberFormat(INTL_LOCALE[locale], options).format(Math.floor(seconds / length));
}

/** What is measured, as a page and a screen call it, of what Tavi has words for. */
const QUANTITIES = {
  temperatureC: { en: "Temperature", bg: "Температура" },
  humidityPct: { en: "Humidity", bg: "Влажност" },
  illuminanceLux: { en: "Light", bg: "Светлина" },
  co2Ppm: { en: "CO₂", bg: "CO₂" },
  airQualityIndex: { en: "Air quality", bg: "Качество на въздуха" },
  noiseDb: { en: "Noise", bg: "Шум" },
  pressureHpa: { en: "Air pressure", bg: "Налягане" },
  homePower: { en: "Power", bg: "Ток" },
} as const satisfies Record<(typeof ENV_QUANTITIES)[number] | "homePower", Record<Locale, string>>;

/** What a reading is called: by Tavi where it knows the quantity, else as its maker has it (`title`), and with neither the quantity in words, "Soil moisture" of `soilMoisture`. */
export function readingTitle(locale: Locale, quantity: string, title?: string): string {
  if (Object.hasOwn(QUANTITIES, quantity)) return QUANTITIES[quantity as keyof typeof QUANTITIES][locale];
  if (title !== undefined) return title;
  const words = quantity.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, " ").toLowerCase();
  // Of a long one the spaces are more than a title takes.
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`.slice(0, HOME_TITLE_MAX).trimEnd();
}

/** What a person typed as a figure: a comma is a point to many. Undefined for none. */
export function figureTyped(typed: string): number | undefined {
  const figure = Number(typed.trim().replace(",", "."));
  return typed.trim() === "" || !Number.isFinite(figure) ? undefined : figure;
}

/** By how much a reading will show more once it is put right, or with less than nothing less: as fine as anybody reads one. */
export const correctionToCome = (shows: number, says: number): number => Number((shows - says).toFixed(2)) + 0;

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
  const second = secondsIn(unit);
  if (second === undefined || min === undefined || max === undefined) return undefined;
  const isStep = (value: number): boolean => {
    const steps = step === undefined ? 0 : (value - min) / step;
    return value === max || Math.abs(steps - Math.round(steps)) <= STEP_SLACK;
  };
  const lengths = LENGTHS.map((seconds) => seconds / second).filter((value) => value >= min && value <= max && isStep(value));
  if (lengths.length < 2) return undefined;
  return [...new Set([min, ...lengths, max, ...(now === undefined ? [] : [now])])].toSorted((one, other) => one - other);
}

/** What one of a device's readings is called; where its board has another that is called the same, with its own name beside it. */
export function readingName(locale: Locale, one: NamedReading, all: readonly NamedReading[]): string {
  const nameOf = ({ quantity, title }: NamedReading): string => readingTitle(locale, quantity, title);
  const name = nameOf(one);
  return all.some((other) => other.id !== one.id && other.board === one.board && nameOf(other) === name) ? `${name} (${one.id})` : name;
}
interface NamedReading {
  readonly board: string | null;
  readonly id: string;
  readonly quantity: string;
  readonly title?: string | undefined;
}

/** The kinds that a device's readings are to a room, each once and in the order that a room says them, with what each is called: two that their maker calls the same are told apart by the quantity. */
export function kindsMeasured(
  locale: Locale,
  readings: readonly { readonly is?: HomeReadingKind | undefined; readonly quantity: string; readonly title?: string | undefined }[],
): readonly { readonly kind: HomeReadingKind; readonly name: string }[] {
  const kinds = readingsInOrder(readings.flatMap(({ is }) => is ?? [])).flatMap((kind) => {
    const one = readings.find(({ is }) => is === kind);
    return one === undefined ? [] : [{ kind, quantity: one.quantity, name: readingTitle(locale, one.quantity, one.title) }];
  });
  return kinds.map(({ kind, quantity, name }) => ({
    kind,
    name: kinds.filter((other) => other.name === name).length === 1 ? name : `${name} (${quantity})`,
  }));
}

/**
 * What a screen can be let show, each once and in order: what the home has, and what the screen shows already. A reading has
 * its name with it; what is no number is for whoever shows it to call.
 */
export function kindsToShow(
  locale: Locale,
  has: readonly { readonly kind: HomeShow; readonly title?: string | undefined }[],
  already: readonly HomeShow[],
): readonly { readonly kind: HomeShow; readonly name?: string }[] {
  const kinds = showsInOrder([...has.map(({ kind }) => kind), ...already]);
  const named = kindsMeasured(
    locale,
    kinds.filter(isReadingKind).map((is) => ({ is, quantity: homeQuantityOf(is), title: has.find(({ kind }) => kind === is)?.title })),
  );
  return kinds.map((kind) => {
    const name = named.find((one) => one.kind === kind)?.name;
    return name === undefined ? { kind } : { kind, name };
  });
}

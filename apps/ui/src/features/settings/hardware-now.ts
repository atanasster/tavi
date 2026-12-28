import { figureWords, gatewayOf, readingName, type DeviceButton, type HardwareReport } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";

import { formatCount } from "../../lib/format.js";
import type { useT } from "../../lib/i18n.js";
import { when } from "../../lib/time.js";

export type Translate = ReturnType<typeof useT>;

/** Each of a room's quantities, in words with its unit. */
const READINGS = {
  temperatureC: "settings.hardware.reading.temperatureC",
  humidityPct: "settings.hardware.reading.humidityPct",
  illuminanceLux: "settings.hardware.reading.illuminanceLux",
  co2Ppm: "settings.hardware.reading.co2Ppm",
  airQualityIndex: "settings.hardware.reading.airQualityIndex",
  noiseDb: "settings.hardware.reading.noiseDb",
  pressureHpa: "settings.hardware.reading.pressureHpa",
} as const;

/** Where a board is plugged in: a port of Tavi's own computer, or another board that carries its lines. */
export function pluggedWords(t: Translate, port: string): string {
  const gateway = gatewayOf(port);
  return gateway === undefined
    ? t("settings.hardware.onCable", { port })
    : t("settings.hardware.carried", { board: `${gateway.deviceId}/${gateway.part}`, client: gateway.client });
}

/** What a board told of itself, or of what is before it, in words. */
function noticedWords(t: Translate, { kind, distanceMm, edge, upright }: NonNullable<HardwareReport["noticed"]>[number]): string {
  switch (kind) {
    case "range.distance":
      return distanceMm === undefined
        ? t("settings.hardware.noticed.nothingNear")
        : t("settings.hardware.noticed.near", { value: formatCount(Math.round(distanceMm / 10)) });
    case "range.cliff":
      return t(edge === true ? "settings.hardware.noticed.edge" : "settings.hardware.noticed.floor");
    case "motion.tilt":
      return t(upright === true ? "settings.hardware.noticed.upright" : "settings.hardware.noticed.leaning");
    case "motion.pickup":
      return t("settings.hardware.noticed.pickedUp");
    case "motion.tap":
      return t("settings.hardware.noticed.tapped");
    case "motion.fall":
      return t("settings.hardware.noticed.fell");
  }
}

interface NamedReading {
  readonly id: string;
  readonly quantity: string;
  readonly title?: string | undefined;
}
/** What tells `one` from another reading of the same quantity: its title, or its id where another has that title too. */
function toldApart({ id, quantity, title }: NamedReading, all: readonly NamedReading[]): readonly string[] {
  const alike = all.filter((other) => other.quantity === quantity && other.id !== id);
  if (alike.length === 0) return [];
  return [title === undefined || alike.some((other) => other.title === title) ? id : title];
}

/**
 * What a board last measured and how it is: "21.5 °C · humidity 41% · measured 14:02 · battery 80%". The time is the oldest
 * figure's; one too old to go by, and the battery of a board that is away, say their own.
 */
export function nowWords(
  t: Translate,
  locale: Locale,
  timeZone: string | undefined,
  { readings, noticed = [], pressed, battery, lists = [], health }: HardwareReport,
): readonly string[] {
  const named = readings.map(({ quantity, id = quantity, title }) => ({ board: null, id, quantity, title }));
  const shown = readings.map(
    ({ quantity, id = quantity, unit, title, value, at, stale }): { readonly words: string; readonly at?: string } => {
      const words = Object.hasOwn(READINGS, quantity)
        ? [
            // Two of the same are told apart by what its manifest calls them.
            ...toldApart({ id, quantity, title }, named),
            t(READINGS[quantity as keyof typeof READINGS], { value: formatCount(Math.round(value * 10) / 10) }),
          ].join(" ")
        : `${readingName(locale, { board: null, id, quantity, title }, named)} ${figureWords(locale, value, unit)}`;
      return stale ? { words: t("settings.hardware.tooOld", { reading: words, when: when(at, timeZone) }) } : { at, words };
    },
  );
  const oldest = shown.flatMap(({ at }) => at ?? []).toSorted()[0];
  const charge = health?.batteryPct === undefined ? battery : { pct: health.batteryPct, ...definedOnly({ charging: health.charging }) };
  const charged = (now: { readonly pct: number; readonly charging?: boolean | undefined; readonly at?: string }): string => {
    const words = t(now.charging === true ? "settings.hardware.charging" : "settings.hardware.battery", { value: formatCount(now.pct) });
    return now.at === undefined ? words : t("settings.hardware.saidAt", { what: words, when: when(now.at, timeZone) });
  };
  return [
    ...shown.map(({ words }) => words),
    ...(oldest === undefined ? [] : [t("settings.hardware.measured", { when: when(oldest, timeZone) })]),
    ...noticed.map((one) => t("settings.hardware.saidAt", { what: noticedWords(t, one), when: when(one.at, timeZone) })),
    ...(charge === undefined ? [] : [charged(charge)]),
    ...(pressed === undefined ? [] : [t("settings.hardware.pressed", { button: pressed.button, when: when(pressed.at, timeZone) })]),
    ...lists.map(({ name, entries, added, changedAt }) => {
      const held = `${name}: ${entries.join(", ") || "–"}`;
      if (changedAt === undefined) return held;
      const what = added.length === 0 ? held : t("settings.hardware.listNew", { list: held, added: added.join(", ") });
      return t("settings.hardware.saidAt", { what, when: when(changedAt, timeZone) });
    }),
    ...(health?.rssi === undefined ? [] : [t("settings.hardware.signal", { value: formatCount(health.rssi) })]),
  ];
}

export const buttonWords = (t: Translate, { button, say, on }: DeviceButton): string =>
  t(on === "tap" ? "settings.hardware.asksTapped" : "settings.hardware.asksHeld", { button, say });

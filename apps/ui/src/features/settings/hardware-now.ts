import type { DeviceButton, HardwareReport } from "@tavi/contracts";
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

/**
 * What a board last measured and how it is: "21.5 °C · humidity 41% · measured 14:02 · battery 80%". The time is the oldest
 * figure's; one too old to go by, and the battery of a board that is away, say their own.
 */
export function nowWords(
  t: Translate,
  timeZone: string | undefined,
  { readings, pressed, battery, health }: HardwareReport,
): readonly string[] {
  const shown = readings.flatMap(({ quantity, value, at, stale }): { readonly words: string; readonly at?: string }[] => {
    if (!Object.hasOwn(READINGS, quantity)) return [];
    const words = t(READINGS[quantity as keyof typeof READINGS], { value: formatCount(Math.round(value * 10) / 10) });
    return stale ? [{ words: t("settings.hardware.tooOld", { reading: words, when: when(at, timeZone) }) }] : [{ at, words }];
  });
  const oldest = shown.flatMap(({ at }) => at ?? []).toSorted()[0];
  const charge = health?.batteryPct === undefined ? battery : { pct: health.batteryPct, ...definedOnly({ charging: health.charging }) };
  const charged = (now: { readonly pct: number; readonly charging?: boolean | undefined; readonly at?: string }): string => {
    const words = t(now.charging === true ? "settings.hardware.charging" : "settings.hardware.battery", { value: formatCount(now.pct) });
    return now.at === undefined ? words : t("settings.hardware.saidAt", { what: words, when: when(now.at, timeZone) });
  };
  return [
    ...shown.map(({ words }) => words),
    ...(oldest === undefined ? [] : [t("settings.hardware.measured", { when: when(oldest, timeZone) })]),
    ...(charge === undefined ? [] : [charged(charge)]),
    ...(pressed === undefined ? [] : [t("settings.hardware.pressed", { button: pressed.button, when: when(pressed.at, timeZone) })]),
    ...(health?.rssi === undefined ? [] : [t("settings.hardware.signal", { value: formatCount(health.rssi) })]),
  ];
}

export const buttonWords = (t: Translate, { button, say, on }: DeviceButton): string =>
  t(on === "tap" ? "settings.hardware.asksTapped" : "settings.hardware.asksHeld", { button, say });

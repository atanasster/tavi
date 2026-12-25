import type { DeviceButton, HardwareReport } from "@tavi/contracts";

import { formatCount } from "../../lib/format.js";
import type { useT } from "../../lib/i18n.js";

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

/** What a board measures and how it is, now: "21.5 °C · humidity 41% · battery 80%". */
export function nowWords(t: Translate, { readings, health }: Pick<HardwareReport, "readings" | "health">): readonly string[] {
  return [
    ...readings.flatMap(({ quantity, value }) =>
      Object.hasOwn(READINGS, quantity)
        ? [t(READINGS[quantity as keyof typeof READINGS], { value: formatCount(Math.round(value * 10) / 10) })]
        : [],
    ),
    ...(health?.batteryPct === undefined
      ? []
      : [
          t(health.charging === true ? "settings.hardware.charging" : "settings.hardware.battery", {
            value: formatCount(health.batteryPct),
          }),
        ]),
    ...(health?.rssi === undefined ? [] : [t("settings.hardware.signal", { value: formatCount(health.rssi) })]),
  ];
}

export const buttonWords = (t: Translate, { button, say, on }: DeviceButton): string =>
  t(on === "tap" ? "settings.hardware.asksTapped" : "settings.hardware.asksHeld", { button, say });

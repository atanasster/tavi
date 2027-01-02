import {
  deviceEntryId,
  figureWords,
  gatewayOf,
  readingName,
  viewOf,
  type ControlView,
  type DeviceButton,
  type HardwareReport,
  type ServedDeviceInfo,
} from "@tavi/contracts";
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

/** The unit of a room's quantity, for a reading that says none. */
const UNITS: Readonly<Record<string, string | undefined>> = {
  temperatureC: "Cel",
  humidityPct: "%",
  illuminanceLux: "lx",
  co2Ppm: "ppm",
  noiseDb: "dB",
  pressureHpa: "hPa",
};

type Shown = HardwareReport["readings"][number] & { readonly id: string };
const withIds = ({ readings }: HardwareReport): readonly Shown[] => readings.map((one) => ({ ...one, id: one.id ?? one.quantity }));
const namedOf = (all: readonly Shown[]) => all.map(({ id, quantity, title }) => ({ board: null, id, quantity, title }));

/** One reading in words, with its unit: "21.5 °C", "humidity 41%". */
function readingWords(t: Translate, locale: Locale, { id, quantity, title, unit, value }: Shown, all: readonly Shown[]): string {
  const named = namedOf(all);
  return Object.hasOwn(READINGS, quantity)
    ? [
        // Two of the same are told apart by what its manifest calls them.
        ...toldApart({ id, quantity, title }, named),
        t(READINGS[quantity as keyof typeof READINGS], { value: formatCount(Math.round(value * 10) / 10) }),
      ].join(" ")
    : `${readingName(locale, { board: null, id, quantity, title }, named)} ${figureWords(locale, value, unit)}`;
}

/**
 * The few readings that say most of a device, for its line in a list: the first of those that are not too old to go by. While
 * it `isOut`, the last of a board that comes and goes are said all the same, beside since when it is away.
 */
export const mainReadings = (t: Translate, locale: Locale, reports: readonly HardwareReport[], isOut = false): readonly string[] =>
  reports
    .flatMap((report) => {
      const all = withIds(report);
      return all.filter(({ stale }) => !stale || (isOut && report.comes === true)).map((one) => readingWords(t, locale, one, all));
    })
    .slice(0, 2);

interface Charge {
  readonly pct: number;
  readonly charging?: boolean | undefined;
  /** When it was said, of a board that does not say how it is now. */
  readonly at?: string;
}
const chargeOf = ({ battery, health }: HardwareReport): Charge | undefined =>
  health?.batteryPct === undefined ? battery : { pct: health.batteryPct, ...definedOnly({ charging: health.charging }) };

/** A reading as the control that the owner's rule gives a figure that is read. */
function readingOf(
  device: string,
  { board }: Pick<HardwareReport, "board">,
  { id, quantity, unit }: { readonly id: string; readonly quantity: string; readonly unit: string | undefined },
  value: number,
): { readonly view: ControlView; readonly value: number } {
  const capability = { name: id, sort: "read", type: "number", of: quantity, ...(unit === undefined ? {} : { unit }) } as const;
  const view = viewOf({ id: deviceEntryId(device, board) }, capability);
  if (view === undefined) throw new Error(`a figure that is read is a reading: ${id}`);
  return { view, value };
}

/** One thing that a board says: in words, or what it measures as a control of the home shows a figure. */
export type NowRow = { readonly key: string; readonly label: string; readonly help?: string } & (
  | { readonly value: string }
  | {
      readonly reading: { readonly view: ControlView; readonly value: number };
      /** Measured too long ago to go by. */
      readonly isOld: boolean;
    }
);

/** What a board measured last and how it is, a row for each with when that was. */
export function nowRows(
  t: Translate,
  locale: Locale,
  timeZone: string | undefined,
  device: string,
  report: HardwareReport,
): readonly NowRow[] {
  // What one that comes and goes measured before it left is told as what was so then.
  const { comes = false, noticed = [], pressed, lists = [], health } = report;
  const all = withIds(report);
  const named = namedOf(all);
  const charge = chargeOf(report);
  const told = (at: string): string => t("settings.hardware.toldAt", { when: when(at, timeZone) });
  return [
    ...all.map(({ id, quantity, title, unit = UNITS[quantity], value, at, stale }) => ({
      key: `reading ${id}`,
      label: readingName(locale, { board: null, id, quantity, title }, named),
      reading: readingOf(device, report, { id, quantity, unit }, Math.round(value * 100) / 100),
      help: t(!stale ? "settings.hardware.measuredAt" : comes ? "settings.hardware.measuredThen" : "settings.hardware.measuredLong", {
        when: when(at, timeZone),
      }),
      isOld: stale && !comes,
    })),
    ...noticed.map((one) => ({
      key: `noticed ${one.kind}`,
      label: t("settings.hardware.noticedIs"),
      value: noticedWords(t, one),
      help: told(one.at),
    })),
    ...(pressed === undefined
      ? []
      : [{ key: "pressed", label: t("settings.hardware.lastPress"), value: pressed.button, help: told(pressed.at) }]),
    ...lists.map(({ name, entries, added, changedAt }) => ({
      key: `list ${name}`,
      label: name,
      value: entries.join(", ") || "–",
      ...(changedAt === undefined
        ? {}
        : {
            help:
              added.length === 0
                ? told(changedAt)
                : t("settings.hardware.listAdded", { added: added.join(", "), when: when(changedAt, timeZone) }),
          }),
    })),
    ...(charge === undefined
      ? []
      : [
          {
            key: "battery",
            label: t("settings.hardware.batteryIs"),
            value: t(charge.charging === true ? "settings.hardware.pctCharging" : "settings.hardware.pct", {
              value: formatCount(charge.pct),
            }),
            ...(charge.at === undefined ? {} : { help: told(charge.at) }),
          },
        ]),
    ...(health?.rssi === undefined
      ? []
      : [{ key: "signal", label: t("settings.hardware.signalIs"), value: `${formatCount(health.rssi)}\u00a0dBm` }]),
  ];
}

/** When a device was last heard, by whatever it said: undefined of one that never was. */
export const lastHeard = ({ parts, reports }: Pick<ServedDeviceInfo, "parts" | "reports">): string | undefined =>
  [
    ...parts.flatMap(({ seenAt }) => seenAt ?? []),
    ...reports.flatMap(({ readings, noticed = [], pressed, battery, health }) => [
      ...readings.map(({ at, saidAt }) => saidAt ?? at),
      ...noticed.map(({ at }) => at),
      ...[pressed, battery, health].flatMap((one) => one?.at ?? []),
    ]),
  ]
    .toSorted()
    .at(-1);

/** Since when a device that comes and goes is away, in words; undefined of any other, and while it is here. */
export const awaySinceWords = (
  t: Translate,
  timeZone: string | undefined,
  { awaySince }: { readonly awaySince?: string | undefined } = {},
): string | undefined => (awaySince === undefined ? undefined : t("settings.hardware.awaySince", { when: when(awaySince, timeZone) }));

/**
 * Whether this Tavi cannot read what a board of the device says it is: its program and this Tavi are of different
 * releases, and until one of them is updated nothing that the board does is used.
 */
export const isUnread = ({ manifests }: Pick<ServedDeviceInfo, "manifests">): boolean =>
  manifests.some(({ declares }) => declares === undefined);

/** Whether a board of the device waits for a yes that can be given: one that cannot be read cannot be approved. */
export const isApprovable = ({ manifests }: Pick<ServedDeviceInfo, "manifests">): boolean =>
  manifests.some(({ state, declares }) => state !== "approved" && declares !== undefined);

/** Whether a review on the device's page says already that a board of it cannot be read. */
export const isUnreadInReview = ({ manifests }: Pick<ServedDeviceInfo, "manifests">): boolean =>
  manifests.some(({ state, declares }) => state !== "approved" && declares === undefined);

/** Whether a device is connected now; `new` while nothing of it ever was. */
export function presenceOf(device: ServedDeviceInfo): "online" | "away" | "new" {
  if (device.connected) return "online";
  return device.parts.length === 0 && device.manifests.length === 0 ? "new" : "away";
}

export const buttonWords = (t: Translate, { button, say, on }: DeviceButton): string =>
  t(on === "tap" ? "settings.hardware.asksTapped" : "settings.hardware.asksHeld", { button, say });

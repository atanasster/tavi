import { figureWords, readingName, type DeviceCan, type DeviceFacts } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import { formatCount, listed } from "../../lib/format.js";
import { durationText, localDayWithYear, monthYear } from "../../lib/time.js";
import type { Translate } from "../settings/hardware-now.js";

/** A device's facts in words, a row for each: worked out without a DOM. What it does not say has no row. */
export interface FactRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly help?: string | undefined;
}

/** From how many dBm on a signal is called so, the best first. */
const SIGNALS = [
  [-60, "device.signal.strong"],
  [-70, "device.signal.good"],
  [-80, "device.signal.weak"],
] as const;
const signalWords = (t: Translate, rssi: number): string => t(SIGNALS.find(([from]) => rssi >= from)?.[1] ?? "device.signal.veryWeak");

/** What the kinds of a device's events come to, by the first part of their names; any other is shown as its maker wrote it. */
const NOTICES = {
  presence: "device.notices.presence",
  motion: "device.notices.motion",
  range: "device.notices.range",
  audio: "device.notices.audio",
  // Its buttons and its battery have rows of their own.
  button: undefined,
  power: undefined,
} as const;
const isNoticed = (word: string): word is keyof typeof NOTICES => Object.hasOwn(NOTICES, word);

function noticeWords(t: Translate, kinds: readonly string[]): readonly string[] {
  const words = kinds.flatMap((kind) => {
    const first = kind.split(".")[0] ?? kind;
    if (!isNoticed(first)) return [kind];
    const key = NOTICES[first];
    return key === undefined ? [] : [t(key)];
  });
  return [...new Set(words)];
}

const WATCHED = {
  "contact.door": "settings.watches.is.door",
  "contact.window": "settings.watches.is.window",
  "safety.water": "settings.watches.is.water",
  "safety.smoke": "settings.watches.is.smoke",
  "safety.co": "settings.watches.is.co",
  "presence.room": "settings.watches.is.presence",
} as const;
const watchWords = (t: Translate, kind: string): string => (Object.hasOwn(WATCHED, kind) ? t(WATCHED[kind as keyof typeof WATCHED]) : kind);

/** From where to where a sensor measures and how often it says so. */
function measureWords(t: Translate, locale: Locale, { unit, min, max, everyS }: NonNullable<DeviceCan["measures"]>[number]): string {
  const figure = (value: number): string => figureWords(locale, value, unit);
  const range =
    min !== undefined && max !== undefined
      ? t("device.measures.between", { min: figure(min), max: figure(max) })
      : min !== undefined
        ? t("device.measures.from", { min: figure(min) })
        : max !== undefined
          ? t("device.measures.upTo", { max: figure(max) })
          : undefined;
  const often = everyS === undefined ? undefined : t("device.measures.every", { time: figureWords(locale, everyS, "s") });
  return [range, often].filter((words) => words !== undefined).join(" · ");
}

/** What a device can do, as its maker says it. */
export function canRows(t: Translate, locale: Locale, { can, boards }: Pick<DeviceFacts, "can" | "boards">): readonly FactRow[] {
  const { hears, shows, sees, moves, buttons, measures = [], notices, watches, tools, sleeps } = can;
  const row = (key: string, label: string, value: string | undefined): FactRow[] =>
    value === undefined || value === "" ? [] : [{ key, label, value }];
  const isOfSeveral = boards.length > 1;
  const said = hears?.map(({ mics, trigger }) => [t("device.hears.mics", { count: mics }), t(`device.hears.${trigger}`)].join(", "));
  return [
    ...row("hears", t("device.can.hears"), said?.join("; ")),
    ...row("speaks", t("device.can.speaks"), can.speaks === undefined ? undefined : t("device.yes")),
    ...row(
      "shows",
      t("device.can.shows"),
      shows
        ?.map(({ width, height, shape, touch }) =>
          [
            t("device.shows.size", { width: formatCount(width), height: formatCount(height) }),
            ...(shape === "round" ? [t("device.shows.round")] : []),
            ...(touch ? [t("device.shows.touch")] : []),
          ].join(", "),
        )
        .join("; "),
    ),
    ...row("sees", t("device.can.sees"), sees === undefined ? undefined : t("device.sees.cameras", { count: sees })),
    ...row("moves", t("device.can.moves"), moves === undefined ? undefined : listed(moves.map((kind) => t(`device.moves.${kind}`)))),
    ...row("buttons", t("device.can.buttons"), buttons?.join(", ")),
    ...row("lights", t("device.can.lights"), can.lights === undefined ? undefined : t("device.yes")),
    ...measures.map((one) => {
      const name = readingName(locale, one, measures);
      return {
        key: `measures ${one.board ?? ""}/${one.id}`,
        label: t("device.can.measures"),
        value: isOfSeveral && one.board !== null ? t("settings.device.ofBoard", { name, board: one.board }) : name,
        help: measureWords(t, locale, one) || undefined,
      };
    }),
    ...row(
      "notices",
      t("device.can.notices"),
      listed([...new Set([...(watches ?? []).map(({ kind }) => watchWords(t, kind)), ...noticeWords(t, notices ?? [])])]) || undefined,
    ),
    ...row("tools", t("device.can.tools"), tools?.map(({ name, title }) => title ?? name).join(", ")),
    ...row(
      "sleeps",
      t("device.can.sleeps"),
      sleeps === undefined
        ? undefined
        : sleeps.everyS === undefined
          ? t("device.yes")
          : t("device.sleeps.every", { time: figureWords(locale, sleeps.everyS, "s") }),
    ),
    ...row("comes", t("device.can.comes"), can.comes === undefined ? undefined : t("device.yes")),
  ];
}

/** What each of its boards is: `board` over its rows where it has several. */
export function hardwareGroups(
  t: Translate,
  timeZone: string | undefined,
  { boards, now }: Pick<DeviceFacts, "boards" | "now">,
): readonly { readonly board: string | null; readonly rows: readonly FactRow[] }[] {
  return boards.map(({ board, made = {}, since }) => {
    const health = now?.reports.find((report) => report.board === board)?.health;
    const { title, model, maker, firmware, support } = made;
    const [year = 0, month = 1] = (support?.until ?? "").split("-").map(Number);
    const rows: readonly (readonly [key: string, label: string, value: string | undefined])[] = [
      ["model", t("device.is.model"), title !== undefined && model !== undefined ? `${title} (${model})` : (title ?? model)],
      ["maker", t("device.is.maker"), maker],
      ["board", t("device.is.board"), made.board],
      ["firmware", t("settings.hardware.firmware"), firmware],
      ["support", t("device.is.support"), support === undefined ? undefined : monthYear(year, month)],
      [
        "signal",
        t("settings.hardware.signalIs"),
        health?.rssi === undefined
          ? undefined
          : t("device.signal", { words: signalWords(t, health.rssi), value: formatCount(health.rssi) }),
      ],
      ["running", t("device.is.running"), health === undefined ? undefined : durationText(health.uptime * 1_000, { days: true })],
      ["since", t("device.is.since"), since === undefined ? undefined : localDayWithYear(since, timeZone)],
    ];
    return { board, rows: rows.flatMap(([key, label, value]) => (value === undefined ? [] : [{ key, label, value }])) };
  });
}

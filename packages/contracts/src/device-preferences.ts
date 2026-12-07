import { DISPLAY_NIGHT_FLOOR_PCT } from "./display.js";
import {
  sectorWidthDeg,
  VOICE_IGNORE_SECTORS_MAX,
  type VoiceDirectionRules,
  type VoiceSector,
  VoiceSectorSchema,
} from "./voice-directions.js";

/**
 * Device preferences kept as memories: an approved preference memory under one of `DEVICE_PREFERENCE_KEYS` is read
 * as an overlay on a workspace setting, within a floor in code it cannot cross. The list is closed: a preference
 * under any other key is an ordinary memory and changes nothing on the device. The person's own setting comes first,
 * and setting it by hand revokes what was learned for it (the owner does that, as the person saves the setting).
 *
 * The first is a sector whose speech the device does not act on (`voice.ignoreDirections`), which the owner learns
 * from the person dismissing turns that speech from there started, and proposes for them to approve. The display's
 * two overlay no setting: the smallest text a screen draws (`display.text.minPx`) and the most of its light a screen
 * keeps at night (`display.night.maxBacklightPct`), proposed when the person asks the device for larger text or a
 * dimmer night screen.
 */

/** A learned sector's key: `voice.ignoreDirection.130..160`, the sector itself after the prefix. */
export const VOICE_IGNORE_DIRECTION_KEY_PREFIX = "voice.ignoreDirection.";
/** How wide a sector the owner proposes, centred on the dismissals. */
export const LEARNED_SECTOR_WIDTH_DEG = 30;
/** The floor: an approved sector wider than this is not applied, however it was corrected. */
export const LEARNED_SECTOR_MAX_DEG = 60;
/** What a proposal takes: dismissals in one sector within the window, and their share of that sector's turns. */
export const VOICE_DISMISSALS_TO_LEARN = 5;
export const VOICE_LEARN_WINDOW_DAYS = 30;
export const VOICE_LEARN_MIN_SHARE = 0.6;
/** The label a learned sector carries. */
export const LEARNED_SECTOR_LABEL = "learned";

/** The smallest text a lesson may ask for, and the largest. */
export const DISPLAY_TEXT_MIN_PX_KEY = "display.text.minPx";
export const LEARNED_TEXT_PX = { min: 12, max: 96 } as const;
/** The night ceiling a lesson may set, never under `DISPLAY_NIGHT_FLOOR_PCT`. */
export const DISPLAY_NIGHT_CEILING_KEY = "display.night.maxBacklightPct";

/** One device preference: the keys it is kept under, the setting it overlays (if any), and what its value must be. */
export interface DevicePreferenceKey {
  /** A key's prefix; the display's keys are whole keys, a prefix with nothing after it. */
  readonly prefix: string;
  readonly setting: "voiceIgnoreDirections" | "displayTextMinPx" | "displayNightMaxBacklightPct";
  /** The value as a memory holds it, within the floor; undefined when it is not one. */
  readonly read: (value: unknown) => VoiceSector | number | undefined;
  /** The floor, in words, for the docs and `tavi device status`. */
  readonly floor: string;
}

/** A learned sector's value, within the floor: a sector at most `LEARNED_SECTOR_MAX_DEG` wide. */
function learnedSectorOf(value: unknown): VoiceSector | undefined {
  const parsed = VoiceSectorSchema.safeParse(value);
  if (!parsed.success || sectorWidthDeg(parsed.data) > LEARNED_SECTOR_MAX_DEG) return undefined;
  return parsed.data;
}

/** A whole number within `min..max`; undefined for anything else. */
const wholeWithin =
  (min: number, max: number) =>
  (value: unknown): number | undefined =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;

const learnedTextPxOf = wholeWithin(LEARNED_TEXT_PX.min, LEARNED_TEXT_PX.max);
const learnedNightCeilingOf = wholeWithin(DISPLAY_NIGHT_FLOOR_PCT, 100);

export const DEVICE_PREFERENCE_KEYS: readonly DevicePreferenceKey[] = [
  {
    prefix: VOICE_IGNORE_DIRECTION_KEY_PREFIX,
    setting: "voiceIgnoreDirections",
    read: learnedSectorOf,
    floor: `a sector at most ${String(LEARNED_SECTOR_MAX_DEG)}° wide, after the person's own, ${String(VOICE_IGNORE_SECTORS_MAX)} in all`,
  },
  {
    prefix: DISPLAY_TEXT_MIN_PX_KEY,
    setting: "displayTextMinPx",
    read: learnedTextPxOf,
    floor: `${String(LEARNED_TEXT_PX.min)} to ${String(LEARNED_TEXT_PX.max)} px, drawn at the screen's nearest size that is not smaller, or its largest`,
  },
  {
    prefix: DISPLAY_NIGHT_CEILING_KEY,
    setting: "displayNightMaxBacklightPct",
    read: learnedNightCeilingOf,
    floor: `${String(DISPLAY_NIGHT_FLOOR_PCT)}% to 100% of the light, at night only`,
  },
];

/** The key a learned sector is proposed under. */
export const voiceIgnoreDirectionKey = (sector: Pick<VoiceSector, "fromDeg" | "toDeg">): string =>
  `${VOICE_IGNORE_DIRECTION_KEY_PREFIX}${String(sector.fromDeg)}..${String(sector.toDeg)}`;

/** The sector a learned key names; undefined for any other key. */
export function sectorOfVoiceIgnoreDirectionKey(key: string): Pick<VoiceSector, "fromDeg" | "toDeg"> | undefined {
  if (!key.startsWith(VOICE_IGNORE_DIRECTION_KEY_PREFIX)) return undefined;
  const match = /^(-?\d{1,3})\.\.(-?\d{1,3})$/u.exec(key.slice(VOICE_IGNORE_DIRECTION_KEY_PREFIX.length));
  if (match === null) return undefined;
  const sector = { fromDeg: Number(match[1]), toDeg: Number(match[2]) };
  return VoiceSectorSchema.safeParse(sector).success ? sector : undefined;
}

/** Whether two sectors share any direction. */
export function voiceSectorsOverlap(left: Pick<VoiceSector, "fromDeg" | "toDeg">, right: Pick<VoiceSector, "fromDeg" | "toDeg">): boolean {
  const from = (one: Pick<VoiceSector, "fromDeg">) => ((one.fromDeg % 360) + 360) % 360;
  const [a, b] = [from(left), from(right)];
  const [aw, bw] = [sectorWidthDeg(left), sectorWidthDeg(right)];
  const ahead = (start: number, point: number) => (((point - start) % 360) + 360) % 360;
  return ahead(a, b) <= aw || ahead(b, a) <= bw;
}

/** The sectors approved preference memories add, within the floor: each under a learned key, its value a sector. */
export function learnedVoiceSectors(preferences: readonly { readonly key: string; readonly value: unknown }[]): readonly VoiceSector[] {
  return preferences.flatMap((preference) => {
    if (!preference.key.startsWith(VOICE_IGNORE_DIRECTION_KEY_PREFIX)) return [];
    const sector = learnedSectorOf(preference.value);
    return sector === undefined ? [] : [sector];
  });
}

/**
 * The rules in force with what was learned: the person's own sectors first, then each learned one that overlaps none
 * of theirs, up to `VOICE_IGNORE_SECTORS_MAX` in all.
 */
export function withLearnedSectors(rules: VoiceDirectionRules, learned: readonly VoiceSector[]): VoiceDirectionRules {
  const sectors = [...rules.sectors];
  for (const sector of learned) {
    if (sectors.length >= VOICE_IGNORE_SECTORS_MAX) break;
    if (sectors.some((own) => voiceSectorsOverlap(own, sector))) continue;
    sectors.push(sector);
  }
  return { ...rules, sectors };
}

/** What approved display preferences ask of every screen: absent fields are the screens' own defaults. */
export interface LearnedDisplayPreferences {
  readonly textMinPx?: number;
  readonly nightMaxBacklightPct?: number;
}

/**
 * The display preferences approved memories hold, within the floor: each under its whole key, the last one listed
 * where more than one is (a later approval replaces an earlier). A value outside the floor is not applied.
 */
export function learnedDisplayPreferences(
  preferences: readonly { readonly key: string; readonly value: unknown }[],
): LearnedDisplayPreferences {
  let textMinPx: number | undefined;
  let nightMaxBacklightPct: number | undefined;
  for (const preference of preferences) {
    if (preference.key === DISPLAY_TEXT_MIN_PX_KEY) textMinPx = learnedTextPxOf(preference.value) ?? textMinPx;
    else if (preference.key === DISPLAY_NIGHT_CEILING_KEY)
      nightMaxBacklightPct = learnedNightCeilingOf(preference.value) ?? nightMaxBacklightPct;
  }
  return {
    ...(textMinPx === undefined ? {} : { textMinPx }),
    ...(nightMaxBacklightPct === undefined ? {} : { nightMaxBacklightPct }),
  };
}

/**
 * The text size a screen draws at for a learned smallest size: the smallest of its `sizes` at or above it, else its
 * largest. Undefined when nothing was learned or the screen has one size.
 */
export function textSizeFor(sizes: readonly { readonly px: number }[] | undefined, textMinPx: number | undefined): number | undefined {
  if (sizes === undefined || sizes.length === 0 || textMinPx === undefined) return undefined;
  return (sizes.find((size) => size.px >= textMinPx) ?? sizes[sizes.length - 1])?.px;
}

/** What a person may ask of the screens, which the owner proposes as a display preference for them to approve. */
export const DISPLAY_PREFERENCE_CHANGES = ["text-larger", "text-smaller", "night-dimmer", "night-brighter"] as const;
export type DisplayPreferenceChange = (typeof DISPLAY_PREFERENCE_CHANGES)[number];

/** The night ceilings a lesson steps through; 100 is no ceiling. */
export const NIGHT_CEILING_STEPS = [DISPLAY_NIGHT_FLOOR_PCT, 10, 20, 35, 50, 100] as const;
/** Where a screen with no ceiling learned is taken to be at night: about where a backlit screen dims itself. */
const NIGHT_UNSET_PCT = 35;

/**
 * The preference to propose for `change`, from what is in force and the text sizes the screens that take preferences
 * have: one size up or down from the size drawn (the smallest at first), or one step of `NIGHT_CEILING_STEPS`.
 * Undefined when there is no size or step further that way, within the floor.
 */
export function proposedDisplayPreference(
  change: DisplayPreferenceChange,
  learned: LearnedDisplayPreferences,
  sizesPx: readonly number[],
): { readonly key: string; readonly value: number } | undefined {
  if (change === "text-larger" || change === "text-smaller") {
    const sizes = [...new Set(sizesPx)].filter((px) => learnedTextPxOf(px) !== undefined).sort((a, b) => a - b);
    // From the size drawn now, not the one learned: a learned 24 px is drawn at 28, and 28 again would change nothing.
    const current =
      textSizeFor(
        sizes.map((px) => ({ px })),
        learned.textMinPx,
      ) ?? sizes[0];
    if (current === undefined) return undefined;
    const value = change === "text-larger" ? sizes.find((px) => px > current) : sizes.filter((px) => px < current).at(-1);
    return value === undefined ? undefined : { key: DISPLAY_TEXT_MIN_PX_KEY, value };
  }
  const current = learned.nightMaxBacklightPct ?? NIGHT_UNSET_PCT;
  const value =
    change === "night-dimmer"
      ? NIGHT_CEILING_STEPS.filter((pct) => pct < current).at(-1)
      : NIGHT_CEILING_STEPS.find((pct) => pct > current);
  return value === undefined ? undefined : { key: DISPLAY_NIGHT_CEILING_KEY, value };
}

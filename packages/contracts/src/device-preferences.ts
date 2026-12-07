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
 * from the person dismissing turns that speech from there started, and proposes for them to approve.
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

/** One device preference: the keys it is kept under, the setting it overlays, and what its value must be. */
export interface DevicePreferenceKey {
  readonly prefix: string;
  readonly setting: "voiceIgnoreDirections";
  /** The value as a memory holds it, within the floor; undefined when it is not one. */
  readonly read: (value: unknown) => VoiceSector | undefined;
  /** The floor, in words, for the docs and `tavi device status`. */
  readonly floor: string;
}

/** A learned sector's value, within the floor: a sector at most `LEARNED_SECTOR_MAX_DEG` wide. */
function learnedSectorOf(value: unknown): VoiceSector | undefined {
  const parsed = VoiceSectorSchema.safeParse(value);
  if (!parsed.success || sectorWidthDeg(parsed.data) > LEARNED_SECTOR_MAX_DEG) return undefined;
  return parsed.data;
}

export const DEVICE_PREFERENCE_KEYS: readonly DevicePreferenceKey[] = [
  {
    prefix: VOICE_IGNORE_DIRECTION_KEY_PREFIX,
    setting: "voiceIgnoreDirections",
    read: learnedSectorOf,
    floor: `a sector at most ${String(LEARNED_SECTOR_MAX_DEG)}° wide, after the person's own, ${String(VOICE_IGNORE_SECTORS_MAX)} in all`,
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
  const [sectors] = DEVICE_PREFERENCE_KEYS;
  if (sectors === undefined) return [];
  return preferences.flatMap((preference) => {
    if (!preference.key.startsWith(sectors.prefix)) return [];
    const sector = sectors.read(preference.value);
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

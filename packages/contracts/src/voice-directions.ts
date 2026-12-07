import { z } from "zod";

import { DEVICE_MAX_BEAMS, type SpeechSource } from "./device-ipc.js";

/**
 * Speech a spoken device does not act on, by where it came from: sectors around the device (a television's) and the
 * microphone array's beams, as the person marked them (`voice.ignoreDirections`, `voice.ignoreBeams`). A source less
 * sure than `voice.directionMinConfidence`, or none, is acted on: a person unheard is worse than one line of a
 * television's.
 */

/** The most sectors `voice.ignoreDirections` holds, and the widest one, in degrees. */
export const VOICE_IGNORE_SECTORS_MAX = 4;
export const VOICE_IGNORE_SECTOR_MAX_DEG = 120;
/** The most beams `voice.ignoreBeams` holds. */
export const VOICE_IGNORE_BEAMS_MAX = 8;
/** `voice.directionMinConfidence` when the workspace sets none. */
export const DEFAULT_VOICE_DIRECTION_MIN_CONFIDENCE = 0.6;

const SECTOR_LABEL = /^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,31}$/u;
export const VOICE_SECTOR_WIDTH_MESSAGE = `a sector is more than 0 and at most ${String(VOICE_IGNORE_SECTOR_MAX_DEG)} degrees wide`;

/** How many degrees a sector spans, clockwise from `fromDeg` to `toDeg`: `170..-170` spans 20, through 180. */
export const sectorWidthDeg = (sector: { readonly fromDeg: number; readonly toDeg: number }): number =>
  (((sector.toDeg - sector.fromDeg) % 360) + 360) % 360;

/** A sector around the device, clockwise from `fromDeg` to `toDeg` (degrees as `audio.direction`'s), with a label. */
export const VoiceSectorSchema = z
  .strictObject({
    fromDeg: z.number().int().min(-180).max(180),
    toDeg: z.number().int().min(-180).max(180),
    label: z.string().regex(SECTOR_LABEL).optional(),
  })
  .refine((sector) => {
    const width = sectorWidthDeg(sector);
    return width > 0 && width <= VOICE_IGNORE_SECTOR_MAX_DEG;
  }, VOICE_SECTOR_WIDTH_MESSAGE);
export type VoiceSector = z.infer<typeof VoiceSectorSchema>;

/** `voice.ignoreDirections` as stored: none to four sectors. */
export const VoiceIgnoreDirectionsSchema = z.array(VoiceSectorSchema).max(VOICE_IGNORE_SECTORS_MAX).readonly();
/** `voice.ignoreBeams` as stored: beam ids, each once. */
export const VoiceIgnoreBeamsSchema = z
  .array(
    z
      .number()
      .int()
      .min(0)
      .max(DEVICE_MAX_BEAMS - 1),
  )
  .max(VOICE_IGNORE_BEAMS_MAX)
  .readonly();
/** `voice.directionMinConfidence` as stored. */
export const VoiceDirectionMinConfidenceSchema = z.number().min(0).max(1);

/** One sector as typed and printed: `130..160`, with `:label` when it has one. */
export const formatVoiceSector = (sector: VoiceSector): string =>
  `${String(sector.fromDeg)}..${String(sector.toDeg)}${sector.label === undefined ? "" : `:${sector.label}`}`;

/** `voice.ignoreDirections` as `tavi config get` prints it. */
export const formatVoiceIgnoreDirections = (sectors: readonly VoiceSector[]): string =>
  sectors.length === 0 ? "none" : sectors.map(formatVoiceSector).join(",");

/** `voice.ignoreDirections` as typed: `130..160:tv,-90..-60` or `none`; undefined when it is neither. */
export function parseVoiceIgnoreDirections(value: string): readonly VoiceSector[] | undefined {
  const trimmed = value.trim();
  if (trimmed === "none") return [];
  const sectors: unknown[] = [];
  for (const part of trimmed.split(",")) {
    const match = /^\s*(-?\d{1,3})\s*\.\.\s*(-?\d{1,3})\s*(?::\s*(.+?))?\s*$/u.exec(part);
    if (match === null) return undefined;
    sectors.push({ fromDeg: Number(match[1]), toDeg: Number(match[2]), ...(match[3] === undefined ? {} : { label: match[3] }) });
  }
  const parsed = VoiceIgnoreDirectionsSchema.safeParse(sectors);
  return parsed.success ? parsed.data : undefined;
}

/** `voice.ignoreBeams` as typed: `2,5` or `none`; undefined when it is neither, or names a beam twice. */
export function parseVoiceIgnoreBeams(value: string): readonly number[] | undefined {
  const trimmed = value.trim();
  if (trimmed === "none") return [];
  const parts = trimmed.split(",").map((part) => part.trim());
  if (parts.some((part) => !/^\d{1,2}$/u.test(part))) return undefined;
  const beams = parts.map(Number);
  const parsed = VoiceIgnoreBeamsSchema.safeParse(beams);
  return parsed.success && new Set(beams).size === beams.length ? parsed.data : undefined;
}

/** Whether `azimuthDeg` lies in `sector`, its edges included. */
export const inVoiceSector = (sector: VoiceSector, azimuthDeg: number): boolean =>
  sectorWidthDeg({ fromDeg: sector.fromDeg, toDeg: azimuthDeg }) <= sectorWidthDeg(sector);

/** The rule a workspace's settings make: the sectors, the beams and the confidence floor. */
export interface VoiceDirectionRules {
  readonly sectors: readonly VoiceSector[];
  readonly beams: readonly number[];
  readonly minConfidence: number;
}

/** What the rule found of speech it does not act on: the sector it came from, else the beam. */
export type IgnoredSpeech =
  | { readonly by: "sector"; readonly sector: VoiceSector; readonly azimuthDeg: number }
  | { readonly by: "beam"; readonly beam: number };

/**
 * Whether speech from `source` is not acted on under `rules`: from a marked sector (the first that holds it), else
 * on a marked beam. No source, or one under the confidence floor, is acted on.
 */
export function ignoredSpeechOf(source: SpeechSource | undefined, rules: VoiceDirectionRules): IgnoredSpeech | undefined {
  if (source === undefined) return undefined;
  if (source.confidence !== undefined && source.confidence < rules.minConfidence) return undefined;
  const { azimuthDeg, beam } = source;
  if (azimuthDeg !== undefined) {
    const sector = rules.sectors.find((one) => inVoiceSector(one, azimuthDeg));
    if (sector !== undefined) return { by: "sector", sector, azimuthDeg };
  }
  if (beam !== undefined && rules.beams.includes(beam)) return { by: "beam", beam };
  return undefined;
}

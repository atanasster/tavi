import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  LEARNED_SECTOR_LABEL,
  LEARNED_SECTOR_WIDTH_DEG,
  VOICE_DISMISSALS_TO_LEARN,
  VOICE_LEARN_MIN_SHARE,
  VOICE_LEARN_WINDOW_DAYS,
  type VoiceSector,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { writeFileAtomicAsync } from "@tavi/node-kit";

/**
 * What the owner learns of where speech comes from: each spoken
 * request it acted on that said where it came from, and each the person dismissed ("stop", "I wasn't talking to you")
 * soon after, as numbers only in `<state folder>/directions.jsonl`, mode `0600`: when, the direction rounded to 5°,
 * and which it was. Never the words. When at least `VOICE_DISMISSALS_TO_LEARN` dismissals within
 * `VOICE_LEARN_WINDOW_DAYS` fall in one `LEARNED_SECTOR_WIDTH_DEG` sector, and make at least `VOICE_LEARN_MIN_SHARE`
 * of the requests from there, the owner proposes that sector as a memory for the person to approve.
 */
export const DEVICE_DIRECTIONS_FILE = "directions.jsonl";
/** How long after a request acted on the person's "stop" or "not you" dismisses it. */
export const VOICE_DISMISS_WINDOW_MS = 30_000;
/** The log is cut back to the learning window once it holds this many lines. */
const DIRECTIONS_MAX_LINES = 4_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DirectionLine {
  /** When, as an ISO time. */
  readonly at: string;
  /** Where the request came from, rounded to 5°. */
  readonly azimuthDeg: number;
  /** `acted`: a request acted on; `dismissed`: one the person dismissed soon after. */
  readonly outcome: "acted" | "dismissed";
}

/** `degrees` rounded to 5° within -180..180, as the log keeps it. */
export const roundedAzimuth = (degrees: number): number => {
  const rounded = Math.round(degrees / 5) * 5;
  return rounded > 180 ? rounded - 360 : rounded <= -180 ? rounded + 360 : rounded;
};

/** The state folder's direction log: append a line, and read them all. Lines past the window are dropped when it grows. */
export function deviceDirectionsLog(
  directory: string,
  onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void,
): { readonly append: (line: DirectionLine) => Promise<void>; readonly read: () => Promise<readonly DirectionLine[]> } {
  const path = join(directory, DEVICE_DIRECTIONS_FILE);
  let writing: Promise<void> = Promise.resolve();
  let lines: number | undefined;
  const read = async (): Promise<readonly DirectionLine[]> => directionsIn(path);
  return {
    append: (line) => {
      writing = writing
        .then(async () => {
          lines ??= (await read()).length;
          if (lines >= DIRECTIONS_MAX_LINES) {
            const since = Date.parse(line.at) - VOICE_LEARN_WINDOW_DAYS * DAY_MS;
            const kept = (await read()).filter((one) => Date.parse(one.at) >= since).slice(-(DIRECTIONS_MAX_LINES / 2));
            await writeFileAtomicAsync(path, kept.map((one) => `${JSON.stringify(one)}\n`).join(""), { durable: true });
            lines = kept.length;
          }
          await appendFile(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
          lines += 1;
        })
        .catch((error: unknown) => onDiagnostic?.("the device's direction log could not be written", { error: errorMessage(error) }));
      return writing;
    },
    read,
  };
}

async function directionsIn(path: string): Promise<DirectionLine[]> {
  const text = await readFile(path, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
  const lines: DirectionLine[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const parsed = JSON.parse(line) as Partial<DirectionLine>;
      if (
        typeof parsed.at === "string" &&
        typeof parsed.azimuthDeg === "number" &&
        (parsed.outcome === "acted" || parsed.outcome === "dismissed")
      )
        lines.push(parsed as DirectionLine);
    } catch {
      // A line cut short by a crash: the rest still read.
    }
  }
  return lines;
}

/** The clockwise distance from `from` to `to`, 0..359. */
const ahead = (from: number, to: number): number => (((to - from) % 360) + 360) % 360;
/** Whether `azimuth` lies within `half` degrees of `centre`, either way. */
const near = (centre: number, azimuth: number, half: number): boolean => Math.min(ahead(centre, azimuth), ahead(azimuth, centre)) <= half;

/** The circular mean of `degrees`, in -180..180. */
function circularMean(degrees: readonly number[]): number {
  const radians = degrees.map((one) => (one * Math.PI) / 180);
  const x = radians.reduce((sum, one) => sum + Math.cos(one), 0);
  const y = radians.reduce((sum, one) => sum + Math.sin(one), 0);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/**
 * The sector to propose from `lines` at `nowMs`, if any: among the sectors `LEARNED_SECTOR_WIDTH_DEG` wide centred on
 * a dismissal within the window, the one holding the most dismissals, at least `VOICE_DISMISSALS_TO_LEARN` and
 * `VOICE_LEARN_MIN_SHARE` of the requests acted on from there; centred again on its dismissals, rounded to 5°.
 */
export function sectorToLearn(
  lines: readonly DirectionLine[],
  nowMs: number,
): { readonly sector: VoiceSector; readonly dismissals: number } | undefined {
  const since = nowMs - VOICE_LEARN_WINDOW_DAYS * DAY_MS;
  const recent = lines.filter((line) => Date.parse(line.at) >= since);
  const dismissed = recent.filter((line) => line.outcome === "dismissed").map((line) => line.azimuthDeg);
  const acted = recent.filter((line) => line.outcome === "acted").map((line) => line.azimuthDeg);
  const half = LEARNED_SECTOR_WIDTH_DEG / 2;
  let best: { readonly inside: readonly number[]; readonly share: number } | undefined;
  for (const centre of new Set(dismissed)) {
    const inside = dismissed.filter((azimuth) => near(centre, azimuth, half));
    const requests = acted.filter((azimuth) => near(centre, azimuth, half)).length;
    const share = inside.length / Math.max(requests, inside.length);
    if (inside.length < VOICE_DISMISSALS_TO_LEARN || share < VOICE_LEARN_MIN_SHARE) continue;
    if (best === undefined || inside.length > best.inside.length || (inside.length === best.inside.length && share > best.share))
      best = { inside, share };
  }
  if (best === undefined) return undefined;
  const centre = roundedAzimuth(circularMean(best.inside));
  const sector = { fromDeg: roundedAzimuth(centre - half), toDeg: roundedAzimuth(centre + half), label: LEARNED_SECTOR_LABEL };
  return { sector, dismissals: best.inside.length };
}

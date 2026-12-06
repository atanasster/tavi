import { randomUUID } from "node:crypto";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isSafetyKind } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { LearnedShift, ReplayScore, SensorWeights } from "@tavi/sensors";
import { z } from "zod";

import { readAllDeviceDecisions } from "./decisions.js";

/**
 * What the owner learned of the person's answers to its sensors (`sensor.learn`), kept in `<device folder>/learned.json`,
 * mode `0600`: each shift of a kind's bias for a part of the day, the ones the person accepted (kept as they are
 * until reset) and when each was last reset (only answers after it are learned from). `tavi sensor review` reads and
 * changes it; the owner reads it again whenever it changed. Numbers and kind names only.
 */
export const DEVICE_LEARNED_FILE = "learned.json";
/** How often the owner learns again from its decision log, at most. */
export const RELEARN_EVERY_MS = 3_600_000;

const LearnedShiftSchema = z.strictObject({
  kind: z.string().min(1).max(64),
  period: z.enum(["early", "day", "evening"]),
  shift: z.number().finite(),
  samples: z.number().int().nonnegative(),
  acceptRate: z.number().min(0).max(1),
});

const LearnedFileSchema = z.strictObject({
  version: z.literal(1),
  learnedAt: z.string().optional(),
  shifts: z.array(LearnedShiftSchema).max(256),
  /** Keys (`<kind>@<period>`) of the shifts the person accepted. */
  accepted: z.array(z.string()).max(256),
  /** When each key was last reset, as an ISO time. */
  resets: z.record(z.string(), z.string()),
});
export type LearnedFile = z.infer<typeof LearnedFileSchema>;

export const EMPTY_LEARNED: LearnedFile = { version: 1, shifts: [], accepted: [], resets: {} };

/** The device folder's `learned.json`; empty when there is none. A file that is not one is an error. */
export async function readLearned(directory: string): Promise<LearnedFile> {
  const text = await readFile(join(directory, DEVICE_LEARNED_FILE), "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return EMPTY_LEARNED;
  const parsed = LearnedFileSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`${DEVICE_LEARNED_FILE} is not a learned file: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/**
 * Writes `learned.json` whole, mode `0600`: to a file of its own beside it first (the owner and `tavi sensor review`
 * may write at once), then moved into place.
 */
export async function writeLearned(directory: string, file: LearnedFile): Promise<void> {
  const path = join(directory, DEVICE_LEARNED_FILE);
  const staged = `${path}.${randomUUID()}.tmp`;
  await writeFile(staged, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  await rename(staged, path);
}

export interface RelearnResult {
  /** Whether the new shifts replaced the ones in use. */
  readonly promoted: boolean;
  /** The gate's verdict: whether the candidate scores no worse (`promotes`), adopted or not (a dry run adopts nothing). */
  readonly promotes: boolean;
  readonly current: ReplayScore;
  readonly candidate: ReplayScore;
  /** The candidate's shifts: the ones judged, adopted or not. */
  readonly shifts: readonly LearnedShift[];
  /** The file as it is on disk afterwards. */
  readonly file: LearnedFile;
}

export interface RelearnOptions {
  /** Score the candidate and adopt nothing. */
  readonly dryRun?: boolean;
  /**
   * Shifts from outside (`parseAdoptedShifts`) to judge in place of the ones the log teaches: through the same gate,
   * accepted ones still kept as they are.
   */
  readonly adopt?: readonly LearnedShift[];
}

/**
 * Learns again from the device folder's decision log: the shifts its answers bear out, accepted ones kept as they
 * are. They replace the ones in use only when a replay of the stored log scores them no worse (`promotes`).
 */
export async function relearn(directory: string, now: Date, options: RelearnOptions = {}): Promise<RelearnResult> {
  const { PRIOR_WEIGHTS, learnShifts, promotes, replayDecisions, samplesOf, shiftKey } = await import("@tavi/sensors");
  const [file, decisions] = await Promise.all([readLearned(directory), readAllDeviceDecisions(directory)]);
  const accepted = new Set(file.accepted);
  const kept = file.shifts.filter((shift) => accepted.has(shiftKey(shift)));
  const learned = (options.adopt ?? learnShifts(samplesOf(decisions, file.resets))).filter((shift) => !accepted.has(shiftKey(shift)));
  const shifts: LearnedShift[] = [...kept, ...learned].sort((a, b) => shiftKey(a).localeCompare(shiftKey(b)));
  const current = replayDecisions(decisions, file.shifts, PRIOR_WEIGHTS, file.resets);
  const candidate = replayDecisions(decisions, shifts, PRIOR_WEIGHTS, file.resets);
  const verdict = promotes(candidate, current);
  if (!verdict || options.dryRun === true) return { promoted: false, promotes: verdict, current, candidate, shifts, file };
  // A review that accepted or reset a lesson while this one learned wins: this round is dropped, the next learns
  // from what it left.
  const latest = await readLearned(directory);
  if (JSON.stringify(latest) !== JSON.stringify(file))
    return { promoted: false, promotes: verdict, current, candidate, shifts, file: latest };
  const next: LearnedFile = { ...file, shifts, learnedAt: now.toISOString() };
  await writeLearned(directory, next);
  return { promoted: true, promotes: verdict, current, candidate, shifts, file: next };
}

/**
 * Shifts brought from outside for `relearn`'s `adopt` (the harness's oracle arm): a learned file's `shifts`, or the
 * list alone. Each is checked as a learned one would be, within ±`LEARN_MAX_SHIFT`, once a part of the day; a shift
 * for a safety kind (an alarm) is refused, since nothing learned may move one.
 */
export async function parseAdoptedShifts(text: string): Promise<LearnedShift[]> {
  const { LEARN_MAX_SHIFT, shiftKey } = await import("@tavi/sensors");
  const json: unknown = JSON.parse(text);
  const listed = Array.isArray(json) ? json : (json as { shifts?: unknown } | null)?.shifts;
  const parsed = z.array(LearnedShiftSchema).max(256).safeParse(listed);
  if (!parsed.success) throw new Error(`not a list of shifts: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  const seen = new Set<string>();
  for (const shift of parsed.data) {
    if (isSafetyKind(shift.kind)) throw new Error(`${shiftKey(shift)} moves a safety kind: nothing learned may`);
    if (Math.abs(shift.shift) > LEARN_MAX_SHIFT) throw new Error(`${shiftKey(shift)} shifts by more than ${String(LEARN_MAX_SHIFT)}`);
    if (seen.has(shiftKey(shift))) throw new Error(`${shiftKey(shift)} is given twice`);
    seen.add(shiftKey(shift));
  }
  return parsed.data;
}

const LEARN_FAILED = "the device's sensors could not learn from their decisions";
const READ_FAILED = "the device's learned sensor weights could not be read";

/**
 * The owner's learned weights: the prior moved by the folder's shifts for an hour, read again whenever the file
 * changed, and learned again in the background at most every `RELEARN_EVERY_MS` unless `relearn` is false
 * (`sensor.learn frozen`). A failure is said once through `onDiagnostic` and leaves the prior, or the shifts read
 * before, in place.
 */
export function learnedWeights(
  directory: string,
  options: {
    readonly now: () => Date;
    readonly monotonicMs: () => number;
    readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
  },
): (localHour: number, use?: { readonly relearn?: boolean }) => Promise<SensorWeights> {
  let shifts: readonly LearnedShift[] = [];
  let readAtMtimeMs: number | undefined;
  let learnedAtMs: number | undefined;
  let learning: Promise<void> | undefined;
  /** What failed and was said, so it is said once until it works again. */
  const said = new Set<string>();
  const fail = (message: string) => (error: unknown) => {
    if (said.has(message)) return;
    said.add(message);
    options.onDiagnostic?.(message, { error: errorMessage(error) });
  };
  const reread = async (): Promise<void> => {
    const mtimeMs = await stat(join(directory, DEVICE_LEARNED_FILE)).then(
      (info) => info.mtimeMs,
      () => undefined,
    );
    if (mtimeMs === readAtMtimeMs) return;
    shifts = (await readLearned(directory)).shifts;
    readAtMtimeMs = mtimeMs;
  };
  return async (localHour, use = {}) => {
    const nowMs = options.monotonicMs();
    if (use.relearn !== false && learning === undefined && (learnedAtMs === undefined || nowMs - learnedAtMs >= RELEARN_EVERY_MS)) {
      learnedAtMs = nowMs;
      learning = relearn(directory, options.now())
        .then(() => {
          said.delete(LEARN_FAILED);
        }, fail(LEARN_FAILED))
        .finally(() => {
          learning = undefined;
        });
    }
    await reread().then(() => {
      said.delete(READ_FAILED);
    }, fail(READ_FAILED));
    const { PRIOR_WEIGHTS, weightsWithShifts } = await import("@tavi/sensors");
    return weightsWithShifts(PRIOR_WEIGHTS, shifts, localHour);
  };
}

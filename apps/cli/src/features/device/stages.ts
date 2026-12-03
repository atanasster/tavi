import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ClientEvent } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import type { SpokenEvents } from "./speech-stream.js";

/**
 * How long a spoken turn took to its first piece of speech and to its end, kept for `tavi device status`: one line
 * a turn in `<device folder>/stages.jsonl`, the newest 50. Timings only: never what was said or heard.
 */
export const DEVICE_STAGES_FILE = "stages.jsonl";
export const DEVICE_STAGES_KEPT = 50;

/** One spoken turn's stages, in milliseconds from its admission. */
export interface DeviceTurnStages {
  /** When the turn was admitted, as an ISO time. */
  readonly at: string;
  /** To the first `speech.chunk`; absent when the turn said nothing. */
  readonly firstSpeechMs?: number;
  /** To the event that ended it. */
  readonly doneMs: number;
  /** How it ended: `task.completed`, `task.failed` or `task.stopped`. */
  readonly end: string;
}

/**
 * `transform` (a device turn's `speechStream`), timing its turn: from now (its admission) to its first spoken piece
 * and to its end, handed to `record` once it ends.
 */
export function timedSpeech(
  transform: (event: ClientEvent) => SpokenEvents,
  record: (stages: DeviceTurnStages) => void,
  now: () => number = Date.now,
): (event: ClientEvent) => SpokenEvents {
  const admitted = now();
  let firstSpeechMs: number | undefined;
  let recorded = false;
  return (event) => {
    const spoken = transform(event);
    if (firstSpeechMs === undefined && spoken.events.some((out) => out.kind === "speech.chunk")) firstSpeechMs = now() - admitted;
    if (spoken.done && !recorded) {
      recorded = true;
      const end = spoken.events.at(-1)?.kind ?? event.kind;
      record({
        at: new Date(admitted).toISOString(),
        ...(firstSpeechMs === undefined ? {} : { firstSpeechMs }),
        doneMs: now() - admitted,
        end,
      });
    }
    return spoken;
  };
}

/**
 * Appends `stages` to the device folder's log, keeping the newest `DEVICE_STAGES_KEPT`: written one turn at a time
 * (in order), read back after each append, and cut back by a rewrite only once it holds twice as many.
 */
export function deviceStagesLog(
  directory: string,
  onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void,
): (stages: DeviceTurnStages) => void {
  const path = join(directory, DEVICE_STAGES_FILE);
  let writing: Promise<void> = Promise.resolve();
  return (stages) => {
    writing = writing
      .then(async () => {
        await appendFile(path, `${JSON.stringify(stages)}\n`, { mode: 0o600 });
        const lines = (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
        if (lines.length < DEVICE_STAGES_KEPT * 2) return;
        await writeFile(`${path}.tmp`, `${lines.slice(-DEVICE_STAGES_KEPT).join("\n")}\n`, { mode: 0o600 });
        await rename(`${path}.tmp`, path);
      })
      .catch((error: unknown) => onDiagnostic?.("the device's turn stages could not be written", { error: errorMessage(error) }));
  };
}

/**
 * The newest `DEVICE_STAGES_KEPT` turns in the device folder's log; none when there is no log, a bad line skipped.
 * A log that is there but cannot be read (it is the owner's, `0600`) throws.
 */
export async function readDeviceStages(directory: string): Promise<readonly DeviceTurnStages[]> {
  const text = await readFile(join(directory, DEVICE_STAGES_FILE), "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
  const turns: DeviceTurnStages[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const parsed = JSON.parse(line) as Partial<DeviceTurnStages>;
      if (typeof parsed.at === "string" && typeof parsed.doneMs === "number" && typeof parsed.end === "string")
        turns.push({
          at: parsed.at,
          doneMs: parsed.doneMs,
          end: parsed.end,
          ...(typeof parsed.firstSpeechMs === "number" ? { firstSpeechMs: parsed.firstSpeechMs } : {}),
        });
    } catch {
      // A line cut short by a power loss: the rest still count.
    }
  }
  return turns.slice(-DEVICE_STAGES_KEPT);
}

/** The value below which `share` (0–1) of `values` fall, nearest-rank; undefined for none. */
export function percentile(values: readonly number[], share: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))];
}

/** Each stage's p50 and p95 over `turns`, in milliseconds: what `tavi device status` prints. */
export function stageSummary(turns: readonly DeviceTurnStages[]): {
  readonly turns: number;
  readonly firstSpeech?: { readonly p50: number; readonly p95: number };
  readonly done?: { readonly p50: number; readonly p95: number };
} {
  const of = (values: readonly number[]) => {
    const p50 = percentile(values, 0.5);
    const p95 = percentile(values, 0.95);
    return p50 === undefined || p95 === undefined ? undefined : { p50, p95 };
  };
  const firstSpeech = of(turns.flatMap((turn) => (turn.firstSpeechMs === undefined ? [] : [turn.firstSpeechMs])));
  const done = of(turns.map((turn) => turn.doneMs));
  return { turns: turns.length, ...(firstSpeech === undefined ? {} : { firstSpeech }), ...(done === undefined ? {} : { done }) };
}

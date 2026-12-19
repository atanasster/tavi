import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { ClientEvent } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { writeFileAtomicAsync } from "@tavi/node-kit";

import { CAMERA_LOOK_TOOL_ID } from "./camera-tool.js";
import type { SpeechTransform, SpokenEvents } from "./speech-stream.js";

/**
 * How long a spoken turn took to its first piece of speech and to its end, kept for `tavi device status`: one line
 * a turn in `<state folder>/stages.jsonl`, the newest 50. A fast intent has a line of its own, and what the device
 * measured of a turn (`device timing`) a line beside it, under the same key, merged as it is read. Timings only:
 * never what was said or heard.
 */
export const DEVICE_STAGES_FILE = "stages.jsonl";
export const DEVICE_STAGES_KEPT = 50;

/** What the device measured of a turn, on its own clock (`device timing`), in milliseconds. */
interface DeviceEngineStages {
  /** From the last voiced sound to the utterance's end (the endpointing wait). */
  readonly endpointMs?: number | undefined;
  /** From the utterance's end to its final transcript. */
  readonly sttMs?: number | undefined;
  /** From the utterance's end to the first audio played of the answer itself, not a filler: the wait the person hears. */
  readonly firstAudioMs?: number | undefined;
  /** From hearing the person talk over the device to its speech falling silent. */
  readonly flushMs?: number | undefined;
}

const ENGINE_STAGES = ["endpointMs", "sttMs", "firstAudioMs", "flushMs"] as const satisfies readonly (keyof DeviceEngineStages)[];

/** One spoken turn's stages, in milliseconds from its admission, and the device's own. */
export interface DeviceTurnStages extends DeviceEngineStages {
  /** When the turn was admitted, as an ISO time. */
  readonly at: string;
  /** The turn's operation key (`device:<utteranceId>`), which the device's own timings are matched by. */
  readonly key?: string;
  /** A fast intent, answered with no model: `doneMs` is how long the answer took. Absent: a turn in Home. */
  readonly intent?: true;
  /** To the first `speech.chunk` of the reply, a filler not counted; absent when the turn said nothing. */
  readonly firstSpeechMs?: number;
  /** To the filler said while a tool ran (`speech.chunk`'s `filler`), when one was. */
  readonly firstFillerMs?: number;
  /** How long the camera took to answer a look in the turn (`camera.look`'s run), when it looked. */
  readonly captureMs?: number;
  /**
   * In a turn that looked: what a local server read of its prompts past its cache — the new picture, with the
   * few words around it — and the milliseconds that took (`ExecutionMetrics.promptEval*`), when it reports them.
   */
  readonly lookTokens?: number;
  readonly lookPromptMs?: number;
  /** To the event that ended it. */
  readonly doneMs: number;
  /** How it ended: `task.completed`, `task.failed` or `task.stopped`. */
  readonly end: string;
}

/**
 * `transform` (a device turn's `speechStream`), timing its turn: from now (its admission) to its first spoken piece
 * of the reply, to its filler, and to its end, handed to `record` once it ends.
 */
export function timedSpeech(
  transform: SpeechTransform,
  record: (stages: DeviceTurnStages) => void,
  key?: string,
  now: () => number = Date.now,
): SpeechTransform {
  const admitted = now();
  let firstSpeechMs: number | undefined;
  let firstFillerMs: number | undefined;
  let captureMs: number | undefined;
  let lookTokens: number | undefined;
  let lookPromptMs: number | undefined;
  let recorded = false;
  /** The camera's look, and in a turn that looked, what its prompts cost to read. */
  const noteLook = (event: ClientEvent): void => {
    if (event.kind === "tool.completed" && event.toolName === CAMERA_LOOK_TOOL_ID) captureMs ??= Math.round(event.durationMs);
    if (captureMs !== undefined && (event.kind === "task.completed" || event.kind === "task.failed" || event.kind === "task.stopped")) {
      lookTokens = event.metrics?.promptEvalTokens;
      lookPromptMs = event.metrics?.promptEvalMs;
    }
  };
  const note = (spoken: SpokenEvents): void => {
    for (const out of spoken.events) {
      if (out.kind !== "speech.chunk") continue;
      // A filler is not the reply: the first substantive chunk is timed on its own. Nor is a phrase ("Still working on
      // it.", "Sorry, something went wrong."): it is said while no reply comes (SER8 DEV-14).
      if (out.filler !== undefined) firstFillerMs ??= now() - admitted;
      else if (out.phrase === undefined) firstSpeechMs ??= now() - admitted;
    }
  };
  const timed = (event: ClientEvent): SpokenEvents => {
    noteLook(event);
    const spoken = transform(event);
    note(spoken);
    if (spoken.done && !recorded) {
      recorded = true;
      const end = spoken.events.at(-1)?.kind ?? event.kind;
      record({
        at: new Date(admitted).toISOString(),
        ...definedOnly({ key, firstSpeechMs, firstFillerMs, captureMs, lookTokens, lookPromptMs }),
        // Never before its own first words: the stages read in order (SER8 DEV-14).
        doneMs: Math.max(now() - admitted, firstSpeechMs ?? 0, firstFillerMs ?? 0),
        end,
      });
    }
    return spoken;
  };
  const { later, claimed } = transform;
  return Object.assign(timed, {
    ...(later === undefined
      ? {}
      : {
          later: (send: (spoken: SpokenEvents) => void) =>
            later((spoken) => {
              note(spoken);
              send(spoken);
            }),
        }),
    ...(claimed === undefined ? {} : { claimed }),
  });
}

/**
 * Appends `stages` to the state folder's log, keeping the newest `DEVICE_STAGES_KEPT`: written one turn at a time
 * (in order), its lines counted once and then as they are written (never read back each turn), and read and cut back
 * by a rewrite only once it holds twice as many.
 */
export function deviceStagesLog(
  directory: string,
  onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void,
): (stages: DeviceStagesLine) => void {
  const path = join(directory, DEVICE_STAGES_FILE);
  let writing: Promise<void> = Promise.resolve();
  /** The lines the log holds; undefined until counted, and again after a failure, so it is counted afresh. */
  let lines: number | undefined;
  const linesIn = (text: string): number => text.split("\n").filter((line) => line !== "").length;
  return (stages) => {
    writing = writing
      .then(async () => {
        lines ??= linesIn(
          await readFile(path, "utf8").catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
            throw error;
          }),
        );
        await appendFile(path, `${JSON.stringify(stages)}\n`, { mode: 0o600 });
        lines += 1;
        if (lines < DEVICE_STAGES_KEPT * 2) return;
        // Cut back by turns: each kept turn with the device's timings folded in, and the device's timings of a
        // turn still running, whose own line is not written yet.
        const { turns, pending } = parsedStages(await readFile(path, "utf8"));
        const kept = [...turns.slice(-DEVICE_STAGES_KEPT), ...pending.slice(-PENDING_ENGINE_KEPT)];
        await writeFileAtomicAsync(path, `${kept.map((line) => JSON.stringify(line)).join("\n")}\n`, { durable: true });
        lines = kept.length;
      })
      .catch((error: unknown) => {
        lines = undefined;
        onDiagnostic?.("the device's turn stages could not be written", { error: errorMessage(error) });
      });
  };
}

/**
 * The newest `DEVICE_STAGES_KEPT` turns in the state folder's log; none when there is no log, a bad line skipped.
 * A log that is there but cannot be read (it is the owner's, `0600`) throws.
 */
export async function readDeviceStages(directory: string): Promise<readonly DeviceTurnStages[]> {
  const text = await readFile(join(directory, DEVICE_STAGES_FILE), "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
  return parsedStages(text).turns.slice(-DEVICE_STAGES_KEPT);
}

/** The device's timings of turns whose own line is not in the log yet, kept by a cut back: the newest this many. */
const PENDING_ENGINE_KEPT = 10;

/** The log's turns, each with the device's timings of it joined, whatever their order; and timings of turns not in it. */
function parsedStages(text: string): { readonly turns: readonly DeviceTurnStages[]; readonly pending: readonly DeviceEngineLine[] } {
  const turns: DeviceTurnStages[] = [];
  const engine = new Map<string, DeviceEngineLine>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const parsed = JSON.parse(line) as Partial<DeviceTurnStages & DeviceEngineLine>;
      const measured = engineStagesOf(parsed);
      if (parsed.engine === true && typeof parsed.key === "string" && typeof parsed.at === "string")
        engine.set(parsed.key, { ...engine.get(parsed.key), ...measured, at: parsed.at, key: parsed.key, engine: true });
      else if (typeof parsed.at === "string" && typeof parsed.doneMs === "number" && typeof parsed.end === "string")
        turns.push({
          at: parsed.at,
          doneMs: parsed.doneMs,
          end: parsed.end,
          ...(typeof parsed.key === "string" ? { key: parsed.key } : {}),
          ...(parsed.intent === true ? { intent: true } : {}),
          ...(typeof parsed.firstSpeechMs === "number" ? { firstSpeechMs: parsed.firstSpeechMs } : {}),
          ...(typeof parsed.firstFillerMs === "number" ? { firstFillerMs: parsed.firstFillerMs } : {}),
          ...(typeof parsed.captureMs === "number" ? { captureMs: parsed.captureMs } : {}),
          ...(typeof parsed.lookTokens === "number" ? { lookTokens: parsed.lookTokens } : {}),
          ...(typeof parsed.lookPromptMs === "number" ? { lookPromptMs: parsed.lookPromptMs } : {}),
          // Folded in by an earlier cut back.
          ...measured,
        });
    } catch {
      // A line cut short by a power loss: the rest still count.
    }
  }
  const keys = new Set(turns.flatMap((turn) => (turn.key === undefined ? [] : [turn.key])));
  return {
    turns: turns.map((turn) => {
      const line = turn.key === undefined ? undefined : engine.get(turn.key);
      if (line === undefined) return turn;
      const { at: _at, key: _key, engine: _engine, ...measured } = line;
      return { ...turn, ...measured };
    }),
    pending: [...engine.values()].filter((line) => !keys.has(line.key)),
  };
}

/**
 * Speech the owner did not act on for where it came from (`voice.ignoreDirections`, `voice.ignoreBeams`): what it
 * was, and the direction rounded to 5 degrees or the beam. Numbers only, never its words. Not a turn: the log's
 * readers pass over it, and a cut back drops it.
 */
interface DeviceIgnoredLine {
  readonly at: string;
  readonly key?: string;
  readonly ignored: "direction";
  readonly speech: "wake" | "utterance" | "interrupt";
  readonly azimuthDeg?: number;
  readonly beam?: number;
  readonly sector?: string;
}

/** A line of `stages.jsonl`: a turn's stages, the device's own timings of one, or speech not acted on. */
export type DeviceStagesLine = DeviceTurnStages | DeviceEngineLine | DeviceIgnoredLine;

/** A line of the device's own timings of a turn (`device timing`), merged into the turn's as the log is read. */
interface DeviceEngineLine extends DeviceEngineStages {
  readonly at: string;
  readonly key: string;
  readonly engine: true;
}

/** The device's timings in `parsed`, those that are whole numbers. */
function engineStagesOf(parsed: Partial<DeviceEngineStages>): DeviceEngineStages {
  return Object.fromEntries(
    ENGINE_STAGES.flatMap((name) => {
      const value = parsed[name];
      return typeof value === "number" && Number.isInteger(value) && value >= 0 ? [[name, value]] : [];
    }),
  );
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
  /** Of `turns`, the fast intents answered with no model (SER8 DEV-10), and how long their answers took. */
  readonly intents: number;
  readonly intentDone?: { readonly p50: number; readonly p95: number };
  readonly firstSpeech?: { readonly p50: number; readonly p95: number };
  readonly firstFiller?: { readonly p50: number; readonly p95: number };
  readonly endpoint?: { readonly p50: number; readonly p95: number };
  readonly done?: { readonly p50: number; readonly p95: number };
  readonly firstAudio?: { readonly p50: number; readonly p95: number };
  readonly stt?: { readonly p50: number; readonly p95: number };
  readonly flush?: { readonly p50: number; readonly p95: number };
  /** Turns that looked: the camera's answer, and what their prompts took to read and how many tokens. */
  readonly capture?: { readonly p50: number; readonly p95: number };
  readonly lookPrompt?: { readonly p50: number; readonly p95: number };
  readonly lookTokens?: { readonly p50: number; readonly p95: number };
} {
  const of = (values: readonly number[]) => {
    const p50 = percentile(values, 0.5);
    const p95 = percentile(values, 0.95);
    return p50 === undefined || p95 === undefined ? undefined : { p50, p95 };
  };
  const measured = (name: keyof DeviceEngineStages) => of(turns.flatMap((turn) => (turn[name] === undefined ? [] : [turn[name]])));
  const firstSpeech = of(turns.flatMap((turn) => (turn.firstSpeechMs === undefined ? [] : [turn.firstSpeechMs])));
  // A fast intent's answer takes milliseconds: a turn's end is a model turn's.
  const done = of(turns.flatMap((turn) => (turn.intent === true ? [] : [turn.doneMs])));
  const intentDone = of(turns.flatMap((turn) => (turn.intent === true ? [turn.doneMs] : [])));
  const firstFiller = of(turns.flatMap((turn) => (turn.firstFillerMs === undefined ? [] : [turn.firstFillerMs])));
  const endpoint = measured("endpointMs");
  const firstAudio = measured("firstAudioMs");
  const stt = measured("sttMs");
  const flush = measured("flushMs");
  const capture = of(turns.flatMap((turn) => (turn.captureMs === undefined ? [] : [turn.captureMs])));
  const lookPrompt = of(turns.flatMap((turn) => (turn.lookPromptMs === undefined ? [] : [turn.lookPromptMs])));
  const lookTokens = of(turns.flatMap((turn) => (turn.lookTokens === undefined ? [] : [turn.lookTokens])));
  return {
    turns: turns.length,
    intents: turns.filter((turn) => turn.intent === true).length,
    ...definedOnly({ intentDone, firstSpeech, firstFiller, endpoint, done, firstAudio, stt, flush, capture, lookPrompt, lookTokens }),
  };
}

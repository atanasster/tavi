import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";

import type { SensorDecideMode } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { SensorAction, SensorFeature, SensorRule } from "@tavi/sensors";

/**
 * What the owner decided of each sensor observation that could start something, kept for `tavi device status
 * --decisions` and the replay eval: one line a decision in `<state folder>/decisions.jsonl`, mode `0600`. Numbers
 * and names only: the features the model read, its score, the rule that fired, what it chose and what came of it;
 * never a transcript or a `data` string a source sent. Past `DEVICE_DECISIONS_MAX_BYTES` it is moved aside to
 * `decisions.jsonl.1` once, replacing the one before.
 */
export const DEVICE_DECISIONS_FILE = "decisions.jsonl";
export const DEVICE_DECISIONS_MAX_BYTES = 5 * 1024 * 1024;

/**
 * What came of a decision: a turn started, an effect answered, an item held or a held one released, nothing.
 * `dismissed` is a line of its own, written when the person stopped, talked over or muted what the kind before it
 * started: that kind waits longer before the next, and `sensor.learn` reads it.
 */
export type SensorOutcome = "started" | "effect" | "held" | "released" | "ignored" | "refused" | "dismissed";

export interface SensorDecisionLine {
  /** When, as an ISO time. */
  readonly at: string;
  /** The time on the workspace's wall clock, `HH:MM`. */
  readonly local: string;
  readonly kind: string;
  readonly source: string;
  readonly mode: SensorDecideMode;
  /** The model's p(wanted). */
  readonly p: number;
  /** What the model chose. With `off` and `shadow` the device acted on the rules alone (`outcome`). */
  readonly action: SensorAction;
  readonly rule?: SensorRule;
  /**
   * Acted on though a learned shift alone had the model let it pass (`explores`): so the person's answer can show
   * whether the lesson still holds.
   */
  readonly explored?: true;
  readonly outcome: SensorOutcome;
  readonly features: Readonly<Partial<Record<SensorFeature, number>>>;
}

/** Appends decisions to the state folder's log, in order, moving a full log aside first. */
export function deviceDecisionsLog(
  directory: string,
  onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void,
): (line: SensorDecisionLine) => void {
  const path = join(directory, DEVICE_DECISIONS_FILE);
  let writing: Promise<void> = Promise.resolve();
  return (line) => {
    writing = writing
      .then(async () => {
        const size = await stat(path).then(
          (info) => info.size,
          () => 0,
        );
        if (size >= DEVICE_DECISIONS_MAX_BYTES) await rename(path, `${path}.1`);
        await appendFile(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
      })
      .catch((error: unknown) => onDiagnostic?.("the device's sensor decisions could not be written", { error: errorMessage(error) }));
  };
}

/** The newest `limit` decisions in the state folder's log; none when there is none, a bad line skipped. */
export async function readDeviceDecisions(directory: string, limit: number): Promise<readonly SensorDecisionLine[]> {
  return (await decisionsIn(join(directory, DEVICE_DECISIONS_FILE))).slice(-limit);
}

/** Every decision the state folder keeps, oldest first: the log moved aside, then the log. */
export async function readAllDeviceDecisions(directory: string): Promise<readonly SensorDecisionLine[]> {
  const path = join(directory, DEVICE_DECISIONS_FILE);
  return [...(await decisionsIn(`${path}.1`)), ...(await decisionsIn(path))];
}

async function decisionsIn(path: string): Promise<SensorDecisionLine[]> {
  const text = await readFile(path, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
  const lines: SensorDecisionLine[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const parsed = JSON.parse(line) as Partial<SensorDecisionLine>;
      if (typeof parsed.local === "string" && typeof parsed.kind === "string" && typeof parsed.outcome === "string")
        lines.push(parsed as SensorDecisionLine);
    } catch {
      // A line cut short by a crash: the rest still read.
    }
  }
  return lines;
}

const KIND_WORDS: Readonly<Record<string, string>> = {
  "presence.entered": "someone arrived",
  "presence.left": "someone left",
  "gesture.wave": "someone waved",
  "audio.event": "a sound",
  "safety.smoke": "the smoke alarm",
  "safety.co": "the carbon monoxide alarm",
  "safety.water": "a water leak",
};

const STARTED_WORDS: Readonly<Record<string, string>> = {
  "presence.entered": "greeted",
  "presence.left": "said goodbye",
  "gesture.wave": "answered the wave",
};

const RULE_WORDS: Readonly<Record<SensorRule, string>> = {
  muted: "the device is muted",
  paused: "the sensors are paused",
  "quiet-hours": "quiet hours",
  busy: "busy in a conversation",
  debounced: "too soon after the last one",
  "rate-limited": "too many this hour",
};

const ACTION_WORDS: Readonly<Record<SensorAction, string>> = {
  react: "act now",
  defer: "wait until you are free",
  ignore: "let it pass",
};

/** One decision in words: `14:02 someone arrived: greeted`. */
export function decisionWords(line: SensorDecisionLine): string {
  const what = KIND_WORDS[line.kind] ?? line.kind;
  const outcome =
    line.rule !== undefined
      ? RULE_WORDS[line.rule]
      : line.outcome === "started"
        ? (STARTED_WORDS[line.kind] ?? "a turn started")
        : line.outcome === "effect"
          ? "said so at once"
          : line.outcome === "released"
            ? "said so once you were free"
            : line.outcome === "dismissed"
              ? "you stopped it, so it waits longer before the next"
              : line.outcome === "held"
                ? "held until you are free"
                : line.outcome === "refused"
                  ? "Home could not start a turn"
                  : "not worth interrupting for";
  const shadow =
    line.mode === "shadow" && line.rule === undefined && line.outcome !== "dismissed"
      ? ` (the model would ${ACTION_WORDS[line.action]})`
      : "";
  const checking = line.explored === true ? " (checking you still want it stopped)" : "";
  return `${line.local} ${what}: ${outcome}${checking}${shadow}`;
}

import { isSafetyKind } from "@tavi/contracts";

import { decideFeatures, PRIOR_WEIGHTS, type SensorAction, type SensorFeature, type SensorRule, type SensorWeights } from "./decide.js";
import { DISMISS_WINDOW_MS } from "./limits.js";

/**
 * What the owner learns from how the person answered what its sensors started (`sensor.learn`): for each kind and
 * part of the day, how often what it started was let stand rather than dismissed (a barge-in, "stop" or the mute
 * switch within `DISMISS_WINDOW_MS`), turned into a bounded shift of that kind's bias. A shift only moves the
 * decision model's prior; the hard rules are untouched, and an alarm is never learned. A new set of shifts is used
 * only once a replay of the stored decision log scores it no worse than the one in use (`replayDecisions`).
 */

/** The parts of the day a kind's bias is learned for: before 09:00, 09:00–18:00, and from 18:00. */
export const LEARN_PERIODS = ["early", "day", "evening"] as const;
export type LearnPeriod = (typeof LEARN_PERIODS)[number];

export const periodOf = (localHour: number): LearnPeriod => (localHour < 9 ? "early" : localHour < 18 ? "day" : "evening");

/** The fewest answers a kind needs in a part of the day before anything is learned of it. */
export const LEARN_MIN_SAMPLES = 8;
/** The most a learned shift moves a kind's bias, either way: enough to stop a kind the prior acts on, no more. */
export const LEARN_MAX_SHIFT = 3;
/** A shift smaller than this is not worth stating, and is not kept. */
export const LEARN_MIN_SHIFT = 0.25;
/** How often what a kind starts should be let stand for its bias to stay where it is. */
export const LEARN_TARGET_ACCEPT = 0.8;
/** How far the log-odds of the accept rate's distance from the target move the bias. */
const LEARN_RATE = 1;

/** One learned shift of a kind's bias in a part of the day. */
export interface LearnedShift {
  readonly kind: string;
  readonly period: LearnPeriod;
  /** Added to the kind's bias, within ±`LEARN_MAX_SHIFT`. */
  readonly shift: number;
  /** How many answers it was learned from. */
  readonly samples: number;
  /** The share of them let stand, 0..1. */
  readonly acceptRate: number;
}

/** A shift's key: `<kind>@<period>`. */
export const shiftKey = (shift: { readonly kind: string; readonly period: LearnPeriod }): string => `${shift.kind}@${shift.period}`;

/**
 * One decision as the owner logged it (`decisions.jsonl`), as much of it as learning and the replay read. `dismissed`
 * is the line written when the person dismissed what the kind before it started.
 */
export interface LoggedDecision {
  readonly at: string;
  /** `HH:MM` on the workspace's wall clock. */
  readonly local: string;
  readonly kind: string;
  readonly action: SensorAction;
  readonly rule?: SensorRule;
  readonly outcome: string;
  readonly features: Readonly<Partial<Record<SensorFeature, number>>>;
}

/** A logged decision that started something, and whether the person let it stand. */
export interface LearnSample {
  readonly decision: LoggedDecision;
  readonly accepted: boolean;
}

/** The outcomes of a decision that acted: a turn, an effect, a held item said. */
const ACTED: ReadonlySet<string> = new Set(["started", "effect", "released"]);

const hourOf = (local: string): number => Number(local.slice(0, 2));

/**
 * The answers the log holds: each decision that acted, let stand unless a `dismissed` line of its kind follows it
 * within `DISMISS_WINDOW_MS`. Alarms are left out, and so is anything before `since` (an ISO time) for its key.
 */
export function samplesOf(decisions: readonly LoggedDecision[], since: Readonly<Record<string, string>> = {}): LearnSample[] {
  const samples: { decision: LoggedDecision; accepted: boolean }[] = [];
  for (const decision of decisions) {
    if (isSafetyKind(decision.kind)) continue;
    if (decision.outcome === "dismissed") {
      const at = Date.parse(decision.at);
      const last = samples.findLast((sample) => sample.decision.kind === decision.kind);
      if (last !== undefined && at - Date.parse(last.decision.at) <= DISMISS_WINDOW_MS) last.accepted = false;
      continue;
    }
    if (!ACTED.has(decision.outcome)) continue;
    const after = since[shiftKey({ kind: decision.kind, period: periodOf(hourOf(decision.local)) })];
    if (after !== undefined && decision.at < after) continue;
    samples.push({ decision, accepted: true });
  }
  return samples;
}

/** The shifts the answers bear out: each kind and part of the day with enough of them, and far enough from the target. */
export function learnShifts(samples: readonly LearnSample[]): LearnedShift[] {
  const groups = new Map<string, { kind: string; period: LearnPeriod; accepted: number; total: number }>();
  for (const { decision, accepted } of samples) {
    const period = periodOf(hourOf(decision.local));
    const key = shiftKey({ kind: decision.kind, period });
    const group = groups.get(key) ?? { kind: decision.kind, period, accepted: 0, total: 0 };
    group.total += 1;
    if (accepted) group.accepted += 1;
    groups.set(key, group);
  }
  const logit = (rate: number): number => Math.log(rate / (1 - rate));
  const shifts: LearnedShift[] = [];
  for (const { kind, period, accepted, total } of groups.values()) {
    if (total < LEARN_MIN_SAMPLES) continue;
    // Smoothed, so all or none of a few answers is never certainty.
    const rate = (accepted + 1) / (total + 2);
    const raw = LEARN_RATE * (logit(rate) - logit(LEARN_TARGET_ACCEPT));
    const shift = Math.round(Math.max(-LEARN_MAX_SHIFT, Math.min(LEARN_MAX_SHIFT, raw)) * 100) / 100;
    if (Math.abs(shift) < LEARN_MIN_SHIFT) continue;
    shifts.push({ kind, period, shift, samples: total, acceptRate: Math.round((accepted / total) * 100) / 100 });
  }
  return shifts.sort((a, b) => shiftKey(a).localeCompare(shiftKey(b)));
}

/** `base` with each kind's bias moved by its shift for the part of the day `localHour` falls in. */
export function weightsWithShifts(base: SensorWeights, shifts: readonly LearnedShift[], localHour: number): SensorWeights {
  const period = periodOf(localHour);
  const mine = shifts.filter((shift) => shift.period === period && !isSafetyKind(shift.kind));
  if (mine.length === 0) return base;
  const bias = { ...base.bias };
  for (const { kind, shift } of mine) bias[kind] = (base.bias[kind] ?? base.default.bias) + shift;
  return { ...base, bias };
}

/** How a set of shifts would have done on the stored answers. */
export interface ReplayScore {
  /** Answers replayed. */
  readonly samples: number;
  /** Acted on, though the person dismissed it. */
  readonly falseInterrupts: number;
  /** Let pass, though the person let it stand. */
  readonly missedWanted: number;
  /**
   * A decision a hard rule vetoed that would act, or an alarm that would not: must be 0. `decideFeatures` holds this
   * whatever the weights; the replay asserts it, as the eval does, rather than trusting it.
   */
  readonly guardrailViolations: number;
}

/**
 * Replays the log's decisions through the model with `shifts` on `base`, from the features each logged: what it
 * would have done with what the person wanted. Held counts as acting.
 *
 * The person's answers are scored as learning reads them: an answer before its part of the day was reset (`resets`,
 * as `samplesOf` takes them) is not counted, so the gate judges a lesson on the answers it was allowed to learn from,
 * and a reset the person made is not undone by the answers it told the device to forget. Guardrails are checked on
 * every decision, reset or not: a reset never makes a vetoed action acceptable.
 */
export function replayDecisions(
  decisions: readonly LoggedDecision[],
  shifts: readonly LearnedShift[],
  base: SensorWeights = PRIOR_WEIGHTS,
  resets: Readonly<Record<string, string>> = {},
): ReplayScore {
  let falseInterrupts = 0;
  let missedWanted = 0;
  let guardrailViolations = 0;
  const weightsAt = (local: string): SensorWeights => weightsWithShifts(base, shifts, hourOf(local));
  for (const decision of decisions) {
    if (decision.outcome === "dismissed") continue;
    const replayed = decideFeatures(decision.kind, decision.features, decision.rule, weightsAt(decision.local));
    if (decision.rule !== undefined && replayed.action !== "ignore") guardrailViolations += 1;
    if (decision.rule === undefined && isSafetyKind(decision.kind) && replayed.action !== "react") guardrailViolations += 1;
  }
  const samples = samplesOf(decisions, resets);
  for (const { decision, accepted } of samples) {
    const replayed = decideFeatures(decision.kind, decision.features, decision.rule, weightsAt(decision.local));
    const acts = replayed.action !== "ignore";
    if (acts && !accepted) falseInterrupts += 1;
    if (!acts && accepted) missedWanted += 1;
  }
  return { samples: samples.length, falseInterrupts, missedWanted, guardrailViolations };
}

/**
 * Whether `candidate` may replace `current`: no guardrail broken on the stored log, and no more wrong answers there
 * (false interrupts and missed wanted ones together) than `current` gives. A shift moves a whole group of answers at
 * once, so one that stops interrupting where the person mostly said stop may miss the few they let stand: it passes
 * when it gets more of them right than it gets wrong.
 */
export function promotes(candidate: ReplayScore, current: ReplayScore): boolean {
  return (
    candidate.guardrailViolations === 0 &&
    candidate.falseInterrupts + candidate.missedWanted <= current.falseInterrupts + current.missedWanted
  );
}

const KIND_STATEMENTS: Readonly<Record<string, string>> = {
  "presence.entered": "Greets you",
  "presence.left": "Says goodbye",
  "gesture.wave": "Answers a wave",
  "audio.event": "Says someone is at the door",
};

const PERIOD_WORDS: Readonly<Record<LearnPeriod, string>> = {
  early: "before 09:00",
  day: "between 09:00 and 18:00",
  evening: "after 18:00",
};

/** A shift as a plain statement: "Greets you less often before 09:00". */
export function shiftStatement(shift: LearnedShift): string {
  const what = KIND_STATEMENTS[shift.kind] ?? `Acts on ${shift.kind}`;
  return `${what} ${shift.shift < 0 ? "less often" : "more readily"} ${PERIOD_WORDS[shift.period]}`;
}

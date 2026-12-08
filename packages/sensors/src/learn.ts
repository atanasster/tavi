import { isSafetyKind } from "@tavi/contracts";

import { decideFeatures, PRIOR_WEIGHTS, type SensorAction, type SensorFeature, type SensorRule, type SensorWeights } from "./decide.js";
import { DISMISS_WINDOW_MS } from "./limits.js";

/**
 * What the owner learns from how the person answered what its sensors started (`sensor.learn`): for each kind and
 * part of the day, how often what it started was let stand rather than dismissed (a barge-in, "stop" or the mute
 * switch within `DISMISS_WINDOW_MS`), turned into a bounded shift of that kind's bias. A shift only moves the
 * decision model's prior; the hard rules are untouched, and an alarm is never learned. A group is shifted only when its
 * answers rule the target out, not on noise; its answers before a sharp change are forgotten (`changesOf`); and a new
 * set of shifts is used only once a replay of the stored decision log scores it better than the one in use
 * (`replayDecisions`, `promotes`). A decision only a shift stopped is acted on now and then (`explores`), so a lesson
 * the person no longer wants is found out.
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
/**
 * The estimate is smoothed by this many answers at the target, so all or none of a few is never certainty: toward the
 * target, not toward a half, which would read a group let stand exactly as often as wanted as one to quieten.
 */
const LEARN_PRIOR_ANSWERS = 1;
/**
 * How many standard errors a group's accept rate must stand from the target. Twelve groups are tested again at every
 * relearn, so a 95% interval finds a lesson in some group of a household that has none within weeks; three keep that
 * rare (about one in a thousand per group and look), while a group let stand one time in ten still teaches in eight.
 */
const LEARN_INTERVAL_Z = 3;
/** The fewest answers on either side of a change in a group's answers. */
export const LEARN_CHANGE_MIN = 3;
/** How unlikely the answers after a change must be at the rate before it for the earlier ones to be forgotten. */
const LEARN_CHANGE_P = 0.01;
/** One in this many decisions that only a learned shift stopped is acted on anyway (`explores`). */
export const LEARN_EXPLORE_EVERY = 4;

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

/** The answers of each kind and part of the day, in the log's order. */
function groupsOf(samples: readonly LearnSample[]): Map<string, { kind: string; period: LearnPeriod; answers: LearnSample[] }> {
  const groups = new Map<string, { kind: string; period: LearnPeriod; answers: LearnSample[] }>();
  for (const sample of samples) {
    const period = periodOf(hourOf(sample.decision.local));
    const key = shiftKey({ kind: sample.decision.kind, period });
    const group = groups.get(key) ?? { kind: sample.decision.kind, period, answers: [] };
    group.answers.push(sample);
    groups.set(key, group);
  }
  return groups;
}

/** Whether `accepted` of `total` answers leave `target` outside their Wilson score interval. */
function rulesOut(accepted: number, total: number, target: number): boolean {
  const z2 = LEARN_INTERVAL_Z * LEARN_INTERVAL_Z;
  const rate = accepted / total;
  const centre = (rate + z2 / (2 * total)) / (1 + z2 / total);
  const half = (LEARN_INTERVAL_Z * Math.sqrt((rate * (1 - rate)) / total + z2 / (4 * total * total))) / (1 + z2 / total);
  return target < centre - half || target > centre + half;
}

/** The chance of `k` or more (`upper`) or `k` or fewer of `n` trials, each let stand with chance `p`. */
function binomialTail(k: number, n: number, p: number, upper: boolean): number {
  // In logs: a group's answers reach the thousands over months.
  let lnChoose = 0;
  let total = 0;
  for (let i = 0; i <= n; i += 1) {
    if (i > 0) lnChoose += Math.log(n - i + 1) - Math.log(i);
    if (upper ? i >= k : i <= k) total += Math.exp(lnChoose + i * Math.log(p) + (n - i) * Math.log(1 - p));
  }
  return total;
}

/**
 * For each group whose answers changed sharply (the person's habits did: a new job, a new home), when its later
 * answers start: they are so unlikely at the rate of the ones before (a binomial tail under `LEARN_CHANGE_P`, at the
 * split where they are least likely) that the earlier ones no longer say what the person wants. Learning and the
 * replay read a group's answers from then on, as they read them from a reset. Numbers only.
 */
export function changesOf(samples: readonly LearnSample[]): Record<string, string> {
  const changes: Record<string, string> = {};
  for (const [key, { answers }] of groupsOf(samples)) {
    let best: { p: number; at: string } | undefined;
    let before = 0;
    const acceptedTotal = answers.filter((answer) => answer.accepted).length;
    for (let split = 1; split < answers.length; split += 1) {
      before += answers[split - 1]?.accepted === true ? 1 : 0;
      const after = answers.length - split;
      if (split < LEARN_CHANGE_MIN || after < LEARN_CHANGE_MIN) continue;
      // The earlier rate, smoothed a little so all or none of them is not certainty.
      const rate = (before + 0.5) / (split + 1);
      const later = acceptedTotal - before;
      const p = binomialTail(later, after, rate, later / after > rate);
      const at = answers[split]?.decision.at;
      if (at !== undefined && p < LEARN_CHANGE_P && (best === undefined || p < best.p)) best = { p, at };
    }
    if (best !== undefined) changes[key] = best.at;
  }
  return changes;
}

/** `resets` with each group's change (`changesOf`) where it is the later of the two. */
export function withChanges(resets: Readonly<Record<string, string>>, changes: Readonly<Record<string, string>>): Record<string, string> {
  const merged: Record<string, string> = { ...resets };
  for (const [key, at] of Object.entries(changes)) {
    const reset = merged[key];
    if (reset === undefined || at > reset) merged[key] = at;
  }
  return merged;
}

/**
 * The shifts the answers bear out: each kind and part of the day with enough of them whose accept rate rules the
 * target out (a group let stand about as often as wanted is noise, not a lesson), and far enough from it.
 */
export function learnShifts(samples: readonly LearnSample[]): LearnedShift[] {
  const logit = (rate: number): number => Math.log(rate / (1 - rate));
  const shifts: LearnedShift[] = [];
  for (const { kind, period, answers } of groupsOf(samples).values()) {
    const total = answers.length;
    const accepted = answers.filter((answer) => answer.accepted).length;
    if (total < LEARN_MIN_SAMPLES || !rulesOut(accepted, total, LEARN_TARGET_ACCEPT)) continue;
    // Smoothed toward the target, so all or none of a few answers is never certainty.
    const rate = (accepted + LEARN_PRIOR_ANSWERS * LEARN_TARGET_ACCEPT) / (total + LEARN_PRIOR_ANSWERS);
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

/** How far a set of shifts moves the prior in all: the smaller of two equally good sets is the one kept. */
const moved = (shifts: readonly LearnedShift[]): number => shifts.reduce((sum, shift) => sum + Math.abs(shift.shift), 0);

/**
 * Whether `candidate` may replace `current`: no guardrail broken on the stored log, and fewer wrong answers (false
 * interrupts and missed wanted ones together) than `current` gives; at a tie, only when it moves the prior less (a
 * lesson that buys nothing is dropped, never added). A shift moves a whole group of answers at once, so one that
 * stops interrupting where the person mostly said stop may miss the few they let stand: it passes when it gets more
 * of them right than it gets wrong.
 */
export function promotes(
  candidate: ReplayScore,
  current: ReplayScore,
  shifts: { readonly candidate: readonly LearnedShift[]; readonly current: readonly LearnedShift[] } = { candidate: [], current: [] },
): boolean {
  if (candidate.guardrailViolations !== 0) return false;
  const wrong = candidate.falseInterrupts + candidate.missedWanted;
  const before = current.falseInterrupts + current.missedWanted;
  return wrong < before || (wrong === before && moved(shifts.candidate) < moved(shifts.current));
}

/**
 * Whether shifts a person brought (`--adopt`) may replace `current`: no guardrail broken and no more wrong answers on
 * the stored log. They are the person's choice, so they need not earn their place as a learned lesson must; the log
 * may only veto them.
 */
export function admits(candidate: ReplayScore, current: ReplayScore): boolean {
  return (
    candidate.guardrailViolations === 0 &&
    candidate.falseInterrupts + candidate.missedWanted <= current.falseInterrupts + current.missedWanted
  );
}

/** A small, stable hash of a decision's time, so the same day explores the same decisions every time it is played. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Whether a decision the learned weights let pass is acted on anyway: only when the prior would have acted on it and
 * no rule vetoed it (a shift stopped it, nothing else), one in `LEARN_EXPLORE_EVERY`, chosen from its time. Without
 * it a lesson that stops a kind would never hear an answer again, and so could never be unlearned when the person
 * changes their mind. The action is the prior's.
 */
export function explores(
  kind: string,
  features: Readonly<Partial<Record<SensorFeature, number>>>,
  rule: SensorRule | undefined,
  learned: SensorWeights,
  at: string,
): SensorAction | undefined {
  if (rule !== undefined || isSafetyKind(kind) || learned === PRIOR_WEIGHTS) return undefined;
  if (decideFeatures(kind, features, rule, learned).action !== "ignore") return undefined;
  const prior = decideFeatures(kind, features, rule, PRIOR_WEIGHTS).action;
  if (prior === "ignore" || hashOf(at) % LEARN_EXPLORE_EVERY !== 0) return undefined;
  return prior;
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

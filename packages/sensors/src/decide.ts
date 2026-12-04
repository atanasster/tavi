import { isSafetyKind } from "@tavi/contracts";

import prior from "./weights.json" with { type: "json" };
import type { AttentionSlice, PresenceSlice } from "./world-state.js";

/**
 * Whether a sensor's observation is worth acting on now, later, or not at all: a small logistic model over what the
 * world state knows, inside the hard rules. The rules only veto: a rule that fires makes the answer `ignore`, whatever
 * the model says, so nothing it is given or learns passes quiet hours, the mute switch, a busy Home or a cap. The
 * model then scores p(wanted) and acts when p × benefit exceeds the cost of interrupting (Horvitz's expected
 * utility); when it would only once the person is free (not speaking, not on a call, not busy), it holds the item
 * for that kind's longest hold, and a kind with no hold is acted on or dropped.
 *
 * Every feature may be unknown, and an unknown feature adds nothing: with only a kind and nothing else known, the
 * prior (`weights.json`, set by hand) acts on every kind that has a response, as before the model existed.
 */

export type SensorAction = "react" | "defer" | "ignore";

/** The rule that vetoed an observation, when one did. */
export type SensorRule = "muted" | "paused" | "quiet-hours" | "busy" | "debounced" | "rate-limited";

export interface SensorWeights {
  readonly version: number;
  readonly bias: Readonly<Record<string, number>>;
  readonly weights: Readonly<Record<string, number>>;
  readonly utility: Readonly<Record<string, { readonly benefit: number; readonly cost: number; readonly holdMs: number }>>;
  readonly default: { readonly bias: number; readonly benefit: number; readonly cost: number; readonly holdMs: number };
}

/** The hand-set prior every owner starts from. */
export const PRIOR_WEIGHTS: SensorWeights = prior;

/** The features the model reads; each absent when unknown. */
export const SENSOR_FEATURES = [
  "confidence",
  "speaking",
  "micInUse",
  "busy",
  "facing",
  "spokeRecently",
  "dismissedRecently",
  "night",
  "crowd",
  "idleAway",
  "acceptRate",
] as const;
export type SensorFeature = (typeof SENSOR_FEATURES)[number];

/** What keeps a person from being free: the features cleared to ask whether an item is worth holding. */
const BLOCKING: readonly SensorFeature[] = ["speaking", "micInUse", "busy"];

/** How recent counts as recent: the person spoke to Tavi, or waved one off. */
export const RECENTLY_MS = 120_000;
export const DISMISSED_RECENTLY_MS = 600_000;

export interface DecisionInput {
  readonly kind: string;
  readonly confidence?: number;
  readonly presence: PresenceSlice;
  readonly attention: AttentionSlice;
  /** The hour on the workspace's wall clock, 0–23. */
  readonly localHour: number;
  readonly nowMs: number;
  /** When the person last dismissed something this kind started (a barge-in, "stop" or mute soon after). */
  readonly lastDismissedMs?: number;
  /** This kind's decayed accept rate, 0..1, once one is learned. */
  readonly acceptRate?: number;
  /** The first hard rule that fired; the answer is then `ignore`, whatever the model says. */
  readonly rule?: SensorRule;
}

export interface SensorDecision {
  readonly action: SensorAction;
  /** p(wanted), rounded to three places. */
  readonly p: number;
  /** What the model read, each known feature's value. */
  readonly features: Readonly<Partial<Record<SensorFeature, number>>>;
  readonly rule?: SensorRule;
  /** How long a held item may wait, for `defer`. */
  readonly holdMs?: number;
}

/** The features of `input`, each one known; unknown ones left out. */
export function featuresOf(input: DecisionInput): Partial<Record<SensorFeature, number>> {
  const { attention, presence } = input;
  const flag = (value: boolean | undefined): number | undefined => (value === undefined ? undefined : value ? 1 : 0);
  const features: Partial<Record<SensorFeature, number | undefined>> = {
    // Centred: a confident detector adds, a doubtful one takes away.
    confidence: input.confidence === undefined ? undefined : input.confidence - 0.8,
    speaking: flag(attention.speaking),
    micInUse: flag(attention.micInUse),
    busy: flag(attention.busy),
    facing: flag(attention.facing),
    spokeRecently: attention.lastSpokeMs === undefined ? undefined : flag(input.nowMs - attention.lastSpokeMs < RECENTLY_MS),
    dismissedRecently: input.lastDismissedMs === undefined ? undefined : flag(input.nowMs - input.lastDismissedMs < DISMISSED_RECENTLY_MS),
    night: flag(input.localHour >= 22 || input.localHour < 7),
    crowd: presence.count === undefined ? undefined : flag(presence.count > 1),
    idleAway: attention.idle === undefined ? undefined : flag(attention.idle === "away"),
    acceptRate: input.acceptRate === undefined ? undefined : input.acceptRate - 0.5,
  };
  return Object.fromEntries(Object.entries(features).filter(([, value]) => value !== undefined)) as Partial<Record<SensorFeature, number>>;
}

const sigmoid = (score: number): number => 1 / (1 + Math.exp(-score));

function probability(kind: string, features: Partial<Record<SensorFeature, number>>, weights: SensorWeights): number {
  let score = weights.bias[kind] ?? weights.default.bias;
  for (const [feature, value] of Object.entries(features)) score += (weights.weights[feature] ?? 0) * value;
  return sigmoid(score);
}

/** The benefit, interruption cost and longest hold of `kind`; safety kinds are never held. */
export function utilityOf(kind: string, weights: SensorWeights = PRIOR_WEIGHTS): { benefit: number; cost: number; holdMs: number } {
  const utility = weights.utility[kind] ?? weights.default;
  return { benefit: utility.benefit, cost: utility.cost, holdMs: isSafetyKind(kind) ? 0 : utility.holdMs };
}

export function decideSensor(input: DecisionInput, weights: SensorWeights = PRIOR_WEIGHTS): SensorDecision {
  return decideFeatures(input.kind, featuresOf(input), input.rule, weights);
}

/**
 * The decision on features already read (`featuresOf`): what `decideSensor` does after reading them, and what a
 * replay of the decision log asks of features it logged.
 */
export function decideFeatures(
  kind: string,
  features: Partial<Record<SensorFeature, number>>,
  rule: SensorRule | undefined,
  weights: SensorWeights = PRIOR_WEIGHTS,
): SensorDecision {
  const p = probability(kind, features, weights);
  const rounded = Math.round(p * 1000) / 1000;
  // The clamp: a rule's veto is final.
  if (rule !== undefined) return { action: "ignore", p: rounded, features, rule };
  // An alarm the rules let through is always said: the model weighs only what may wait.
  if (isSafetyKind(kind)) return { action: "react", p: rounded, features };
  const { benefit, cost, holdMs } = utilityOf(kind, weights);
  if (p * benefit > cost) return { action: "react", p: rounded, features };
  if (holdMs > 0) {
    const free = Object.fromEntries(Object.entries(features).filter(([feature]) => !BLOCKING.includes(feature as SensorFeature)));
    if (probability(kind, free, weights) * benefit > cost) return { action: "defer", p: rounded, features, holdMs };
  }
  return { action: "ignore", p: rounded, features };
}

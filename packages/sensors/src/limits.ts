import { isSafetyKind, type SensorLimits } from "@tavi/contracts";

import type { SensorRule } from "./decide.js";

/**
 * How soon after the last and how many an hour each kind may start something (`sensor.debounceMs`,
 * `sensor.turnsPerHour`), counted on the owner's monotonic clock. Only what started counts.
 *
 * It backs off: when the person dismisses what a kind started (a barge-in, "stop" or the mute switch within
 * `DISMISS_WINDOW_MS` of it), that kind's debounce doubles, up to `BACKOFF_MAX_MS`; each start of it the person lets
 * stand halves it back. An alarm is never backed off. All of it is memory only: a restart starts each kind afresh.
 */
export interface KindLimiter {
  /** Why `kind` may not start something at `nowMs` under `limits`; undefined when it may. */
  refusal(kind: string, nowMs: number, limits: SensorLimits): "debounced" | "rate-limited" | undefined;
  /** `kind` started something at `nowMs`: counted against the next ones. */
  started(kind: string, nowMs: number): void;
  /**
   * The person dismissed something at `nowMs`: the kind that started something within `DISMISS_WINDOW_MS` before it,
   * whose debounce doubles; undefined when nothing did, or it was an alarm.
   */
  dismissed(nowMs: number): string | undefined;
  /** When the person last dismissed what `kind` started; undefined when never since the owner started. */
  lastDismissedMs(kind: string): number | undefined;
  /** How many times `kind`'s debounce is multiplied now: 1 unless it was dismissed. */
  backoff(kind: string): number;
  /**
   * How often the person lets what `kind` starts stand, 0 to 1, each outcome weighing `ACCEPT_RATE_WEIGHT` and the
   * older ones fading; undefined before the first one since the owner started.
   */
  acceptRate(kind: string, nowMs: number): number | undefined;
}

const HOUR_MS = 3_600_000;
/** How soon after a start a barge-in, "stop" or the mute switch counts as dismissing it. */
export const DISMISS_WINDOW_MS = 10_000;
/** The longest a kind's debounce grows to by backing off: a day. */
export const BACKOFF_MAX_MS = 86_400_000;
/** The most a debounce is multiplied, so the factor stays a small number whatever the debounce. */
const BACKOFF_MAX_FACTOR = 2 ** 16;
/** How much the newest let-stand or dismissal moves a kind's accept rate. */
export const ACCEPT_RATE_WEIGHT = 0.3;

export function createKindLimiter(): KindLimiter {
  const turns = new Map<string, number[]>();
  /** When each kind last started something: the debounce counts from it, however long ago. */
  const lastAt = new Map<string, number>();
  const factors = new Map<string, number>();
  const dismissedAt = new Map<string, number>();
  /** Each kind's newest start not yet let stand or dismissed. */
  const pending = new Map<string, number>();
  const rates = new Map<string, number>();
  const outcome = (kind: string, stood: boolean): void => {
    const before = rates.get(kind);
    const value = stood ? 1 : 0;
    rates.set(kind, before === undefined ? value : before * (1 - ACCEPT_RATE_WEIGHT) + value * ACCEPT_RATE_WEIGHT);
  };
  const recentOf = (kind: string, nowMs: number): number[] => {
    const recent = (turns.get(kind) ?? []).filter((at) => nowMs - at < HOUR_MS);
    turns.set(kind, recent);
    return recent;
  };
  /** Each start the person let stand past `DISMISS_WINDOW_MS`: its kind's debounce halves back. */
  const settle = (nowMs: number): void => {
    for (const [kind, atMs] of pending) {
      if (nowMs - atMs < DISMISS_WINDOW_MS) continue;
      pending.delete(kind);
      outcome(kind, true);
      const factor = factors.get(kind) ?? 1;
      if (factor > 1) factors.set(kind, factor / 2);
    }
  };
  return {
    refusal(kind, nowMs, limits) {
      settle(nowMs);
      const recent = recentOf(kind, nowMs);
      const last = lastAt.get(kind);
      const factor = factors.get(kind) ?? 1;
      const debounceMs = factor === 1 ? limits.debounceMs : Math.min(BACKOFF_MAX_MS, limits.debounceMs * factor);
      if (last !== undefined && nowMs - last < debounceMs) return "debounced";
      return recent.length >= limits.turnsPerHour ? "rate-limited" : undefined;
    },
    started(kind, nowMs) {
      settle(nowMs);
      recentOf(kind, nowMs).push(nowMs);
      lastAt.set(kind, nowMs);
      // An alarm is never dismissed: it neither backs off nor takes the place of what it interrupted.
      if (!isSafetyKind(kind)) pending.set(kind, nowMs);
    },
    dismissed(nowMs) {
      settle(nowMs);
      // What the person stopped is the newest start still inside the window.
      let kind: string | undefined;
      let newest = Number.NEGATIVE_INFINITY;
      for (const [candidate, atMs] of pending)
        if (atMs > newest) {
          kind = candidate;
          newest = atMs;
        }
      if (kind === undefined) return undefined;
      pending.delete(kind);
      outcome(kind, false);
      factors.set(kind, Math.min(BACKOFF_MAX_FACTOR, (factors.get(kind) ?? 1) * 2));
      dismissedAt.set(kind, nowMs);
      return kind;
    },
    lastDismissedMs: (kind) => dismissedAt.get(kind),
    backoff: (kind) => factors.get(kind) ?? 1,
    acceptRate(kind, nowMs) {
      settle(nowMs);
      return rates.get(kind);
    },
  };
}

/** How long an alarm is said once before it is said again: never capped, never quieted, but not said every second. */
export const SAFETY_REPEAT_MS = 30_000;

export interface HardRuleInput {
  readonly kind: string;
  readonly nowMs: number;
  /** The device's mute switch is on. */
  readonly muted: boolean;
  /** The person paused the sensors ("pause the sensors"): only an alarm passes. */
  readonly paused?: boolean;
  /** It is quiet hours on the workspace's wall clock. */
  readonly quiet: boolean;
  /** Home is in a turn, for a kind that would start one. */
  readonly busy: boolean;
  /** The kind's debounce and hourly cap (`sensorLimitsOf`); an alarm's are `SAFETY_REPEAT_MS` and none. */
  readonly limits: SensorLimits;
}

/**
 * The first hard rule that keeps `kind` from acting now, in the order the owner reads them; undefined when none
 * does. Only a safety kind passes quiet hours, and an alarm is never capped, only not repeated within
 * `SAFETY_REPEAT_MS`. The owner and the sensor eval both ask this, so the eval scores the rules the owner keeps.
 */
export function hardRuleOf(limiter: KindLimiter, input: HardRuleInput): SensorRule | undefined {
  const safety = isSafetyKind(input.kind);
  if (input.muted) return "muted";
  if (!safety && input.paused === true) return "paused";
  if (!safety && input.quiet) return "quiet-hours";
  if (input.busy) return "busy";
  const limits = safety ? { debounceMs: SAFETY_REPEAT_MS, turnsPerHour: Number.POSITIVE_INFINITY } : input.limits;
  return limiter.refusal(input.kind, input.nowMs, limits);
}

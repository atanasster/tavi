import { isSafetyKind, type SensorLimits } from "@tavi/contracts";

import type { SensorRule } from "./decide.js";

/**
 * How soon after the last and how many an hour each kind may start something (`sensor.debounceMs`,
 * `sensor.turnsPerHour`), counted on the owner's monotonic clock. Only what started counts.
 */
export interface KindLimiter {
  /** Why `kind` may not start something at `nowMs` under `limits`; undefined when it may. */
  refusal(kind: string, nowMs: number, limits: SensorLimits): "debounced" | "rate-limited" | undefined;
  /** `kind` started something at `nowMs`: counted against the next ones. */
  started(kind: string, nowMs: number): void;
}

const HOUR_MS = 3_600_000;

export function createKindLimiter(): KindLimiter {
  const turns = new Map<string, number[]>();
  const recentOf = (kind: string, nowMs: number): number[] => {
    const recent = (turns.get(kind) ?? []).filter((at) => nowMs - at < HOUR_MS);
    turns.set(kind, recent);
    return recent;
  };
  return {
    refusal(kind, nowMs, limits) {
      const recent = recentOf(kind, nowMs);
      const last = recent.at(-1);
      if (last !== undefined && nowMs - last < limits.debounceMs) return "debounced";
      return recent.length >= limits.turnsPerHour ? "rate-limited" : undefined;
    },
    started(kind, nowMs) {
      recentOf(kind, nowMs).push(nowMs);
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

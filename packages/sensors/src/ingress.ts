import {
  SENSOR_FLOOD_BURST,
  SENSOR_FLOOD_PER_SECOND,
  isSafetyKind,
  isSensorKind,
  sensorDataProblem,
  type SensorObservation,
  type SensorSourceCounts,
} from "@tavi/contracts";

/**
 * Where every observation enters the owner, whatever sent it: it is counted for its source, dropped when the source
 * floods, checked against the kind registry, and stamped with when it arrived on the owner's own monotonic clock.
 * Only what passes reaches the world state and the rules.
 */

/** An observation as it arrived: stamped on the owner's monotonic clock, its kind known and its data its kind's. */
export interface StampedObservation extends SensorObservation {
  /** When it arrived, on the owner's monotonic clock. */
  readonly arrivedMs: number;
  /** When it was seen: its arrival less how old the sender said it was (`ageMs`). */
  readonly observedMs: number;
}

export type IngressResult =
  | { readonly ok: true; readonly observation: StampedObservation }
  | { readonly ok: false; readonly reason: "flooded" | "unknown-kind" | "bad-data" };

/** What became of an admitted observation further on, beside being received: the rules' and the decision's. */
export type SensorOutcome = "started" | "debounced" | "rateLimited" | "quiet" | "notWanted";

export interface SensorIngress {
  /**
   * An observation arrives: counted as received for its source; refused `flooded` when its source has sent more
   * than the owner takes (`SENSOR_FLOOD_PER_SECOND` sustained, bursts of `SENSOR_FLOOD_BURST`), unless it is the
   * mute switch or an alarm (`neverFlooded`), which are always taken and spend nothing; refused `unknown-kind` when its kind is not
   * in the registry, and `bad-data` when its data is not its kind's (SER8 DEV-11). `at` is the wall-clock time it arrived, for `lastSeen`.
   */
  accept(input: SensorObservation, at: string): IngressResult;
  /** What became of an admitted observation from `source`. */
  count(source: string, outcome: SensorOutcome): void;
  /** Each source's counts, in the order they were first seen. */
  sources(): readonly SensorSourceCounts[];
}

/** The most sources counted apart; any after share one line, so a sender inventing sources cannot grow the owner. */
export const MAX_COUNTED_SOURCES = 64;
/** The line every source past `MAX_COUNTED_SOURCES` shares. */
export const OTHER_SOURCES = "other";

type Counts = { -readonly [Key in keyof SensorSourceCounts]: SensorSourceCounts[Key] };

/**
 * Whether the flood limit lets it through regardless: the mute switch and the alarms. Which sensor of a device's own is
 * an alarm is said by its manifest and not here, so any that says that it is so passes.
 */
const neverFlooded = ({ kind, data }: Pick<SensorObservation, "kind" | "data">): boolean =>
  kind === "mute.on" || kind === "mute.off" || isSafetyKind(kind) || (kind === "device.state" && data?.["on"] === true);

export function createSensorIngress(options: { readonly monotonicMs: () => number }): SensorIngress {
  const counts = new Map<string, Counts>();
  const buckets = new Map<string, { tokens: number; atMs: number }>();
  const countsOf = (source: string): Counts => {
    const key = counts.has(source) || counts.size < MAX_COUNTED_SOURCES ? source : OTHER_SOURCES;
    let known = counts.get(key);
    if (known === undefined) {
      known = {
        source: key,
        received: 0,
        started: 0,
        debounced: 0,
        rateLimited: 0,
        quiet: 0,
        notWanted: 0,
        flooded: 0,
        unknown: 0,
        badData: 0,
      };
      counts.set(key, known);
    }
    return known;
  };
  /** A token bucket per counted source: refilled at the sustained rate, holding at most a burst. */
  const withinRate = (source: string, nowMs: number): boolean => {
    const bucket = buckets.get(source) ?? { tokens: SENSOR_FLOOD_BURST, atMs: nowMs };
    bucket.tokens = Math.min(SENSOR_FLOOD_BURST, bucket.tokens + (Math.max(0, nowMs - bucket.atMs) / 1000) * SENSOR_FLOOD_PER_SECOND);
    bucket.atMs = nowMs;
    buckets.set(source, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  };
  return {
    accept(input, at) {
      const nowMs = options.monotonicMs();
      const counted = countsOf(input.source);
      counted.received += 1;
      counted.lastSeen = at;
      if (!neverFlooded(input) && !withinRate(counted.source, nowMs)) {
        counted.flooded += 1;
        return { ok: false, reason: "flooded" };
      }
      if (!isSensorKind(input.kind)) {
        counted.unknown += 1;
        return { ok: false, reason: "unknown-kind" };
      }
      if (sensorDataProblem(input.kind, input.data) !== undefined) {
        counted.badData = (counted.badData ?? 0) + 1;
        return { ok: false, reason: "bad-data" };
      }
      return { ok: true, observation: { ...input, arrivedMs: nowMs, observedMs: nowMs - (input.ageMs ?? 0) } };
    },
    count(source, outcome) {
      countsOf(source)[outcome] += 1;
    },
    sources: () => [...counts.values()].map((counted) => ({ ...counted })),
  };
}

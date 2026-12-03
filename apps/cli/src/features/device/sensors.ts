import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  SENSOR_EVENTS,
  SENSOR_FLOOD_BURST,
  SENSOR_FLOOD_PER_SECOND,
  isSensorKind,
  type SensorLimits,
  type SensorSourceCounts,
} from "@tavi/contracts";

/**
 * What the owner remembers of a device's sensors between observations: whether
 * the device's mute switch is on, when each kind last started a turn, how much
 * each source has sent, and what became of it. Only the switch is kept across
 * a restart (`DEVICE_MUTE_FILE`): a device muted before it is never heard
 * after, until the sidecar says the switch is off. The rest is forgotten.
 *
 * Every time here is the owner's monotonic clock (`performance.now()`), so a
 * wall clock stepped by a time sync never lets a kind start early or holds it
 * back.
 */
export interface SensorState {
  muted: boolean;
  /**
   * An observation from `source` arrived at `nowMs`: counted as received, and false when the source has sent more
   * than the owner takes (`SENSOR_FLOOD_PER_SECOND` sustained, bursts of `SENSOR_FLOOD_BURST`), counted `flooded`.
   * An `exempt` one (the mute switch, an alarm) is always taken, and spends nothing of the source's allowance.
   */
  admit(source: string, nowMs: number, at: string, exempt?: boolean): boolean;
  /** What became of an observation from `source` that was admitted. */
  count(source: string, outcome: SensorOutcome): void;
  /** Why `kind` may not start a turn at `nowMs` under `limits`; undefined when it may. */
  refusal(kind: string, nowMs: number, limits: SensorLimits): "debounced" | "rate-limited" | undefined;
  /** `kind` started a turn at `nowMs`: counted against the next ones. */
  started(kind: string, nowMs: number): void;
  /** The last turn a sensor started, until a person's next utterance: stopped then if it is still the one running. */
  lastTurn: { readonly home: string; readonly operationKey: string } | undefined;
  /** The kinds the sidecar said it can report (`settings`' `capabilities`), when it said. */
  capabilities: readonly string[] | undefined;
  /** Each source's counts, in the order they were first seen. */
  sources(): readonly SensorSourceCounts[];
}

/** What became of an admitted observation, beside being received. */
export type SensorOutcome = "started" | "debounced" | "rateLimited" | "quiet" | "notWanted" | "unknown";

const HOUR_MS = 3_600_000;
/** The most sources counted apart; any after share one line, so a sidecar inventing sources cannot grow the owner. */
const MAX_COUNTED_SOURCES = 64;
const OTHER_SOURCES = "device:other";

type Counts = { -readonly [Key in keyof SensorSourceCounts]: SensorSourceCounts[Key] };

export function createSensorState(): SensorState {
  const turns = new Map<string, number[]>();
  const counts = new Map<string, Counts>();
  const buckets = new Map<string, { tokens: number; atMs: number }>();
  const recentOf = (kind: string, nowMs: number): number[] => {
    const recent = (turns.get(kind) ?? []).filter((at) => nowMs - at < HOUR_MS);
    turns.set(kind, recent);
    return recent;
  };
  const countsOf = (source: string): Counts => {
    const key = counts.has(source) || counts.size < MAX_COUNTED_SOURCES ? source : OTHER_SOURCES;
    let known = counts.get(key);
    if (known === undefined) {
      known = { source: key, received: 0, started: 0, debounced: 0, rateLimited: 0, quiet: 0, notWanted: 0, flooded: 0, unknown: 0 };
      counts.set(key, known);
    }
    return known;
  };
  return {
    muted: false,
    lastTurn: undefined,
    capabilities: undefined,
    admit(source, nowMs, at, exempt = false) {
      const counted = countsOf(source);
      counted.received += 1;
      counted.lastSeen = at;
      if (exempt) return true;
      // A token bucket per source: refilled at the sustained rate, holding at most a burst.
      const bucket = buckets.get(counted.source) ?? { tokens: SENSOR_FLOOD_BURST, atMs: nowMs };
      bucket.tokens = Math.min(SENSOR_FLOOD_BURST, bucket.tokens + (Math.max(0, nowMs - bucket.atMs) / 1000) * SENSOR_FLOOD_PER_SECOND);
      bucket.atMs = nowMs;
      buckets.set(counted.source, bucket);
      if (bucket.tokens < 1) {
        counted.flooded += 1;
        return false;
      }
      bucket.tokens -= 1;
      return true;
    },
    count(source, outcome) {
      countsOf(source)[outcome] += 1;
    },
    refusal(kind, nowMs, limits) {
      const recent = recentOf(kind, nowMs);
      const last = recent.at(-1);
      if (last !== undefined && nowMs - last < limits.debounceMs) return "debounced";
      return recent.length >= limits.turnsPerHour ? "rate-limited" : undefined;
    },
    started(kind, nowMs) {
      recentOf(kind, nowMs).push(nowMs);
    },
    sources: () => [...counts.values()].map((counted) => ({ ...counted })),
  };
}

/** Each owner's device sensors, kept while it runs (`SensorState`): every connection of the device shares them. */
const sensorStates = new WeakMap<object, SensorState>();
export function sensorStateOf(runtime: object): SensorState {
  const known = sensorStates.get(runtime);
  if (known !== undefined) return known;
  const made = createSensorState();
  sensorStates.set(runtime, made);
  return made;
}

/** Where the mute switch is kept in the device folder, mode `0600`: `{ "muted": true }`. */
export const DEVICE_MUTE_FILE = "mute.json";

/** Whether the device folder says the device was muted; false with no file or one that cannot be read. */
export function readMuted(directory: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(directory, DEVICE_MUTE_FILE), "utf8")) as { muted?: unknown }).muted === true;
  } catch {
    return false;
  }
}

/** Keeps the mute switch in the device folder, replacing the file whole. */
export async function saveMuted(directory: string, muted: boolean): Promise<void> {
  const path = join(directory, DEVICE_MUTE_FILE);
  await writeFile(`${path}.tmp`, JSON.stringify({ muted }), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

/** How `simulate` names a sensor observation among its WAVs: `sensor:person.appeared`, `sensor:audio.direction`. */
export const SENSOR_PREFIX = "sensor:";

/** The event or kind (`SENSOR_EVENTS`, `SENSOR_KINDS`) a `sensor:<name>` entry names; undefined for anything else (a WAV). */
export function sensorOf(entry: string): string | undefined {
  const name = entry.startsWith(SENSOR_PREFIX) ? entry.slice(SENSOR_PREFIX.length) : undefined;
  return name !== undefined && ((SENSOR_EVENTS as readonly string[]).includes(name) || isSensorKind(name)) ? name : undefined;
}

/** The operation key of a sensor event's turn: one per event, whatever the retries. */
export const sensorOperationKey = (eventId: string): string => `sensor:${eventId}`;

import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SENSOR_EVENTS, isSensorKind, type SensorLimits } from "@tavi/contracts";
import type { SensorHub } from "@tavi/sensors";

/**
 * What the owner remembers of a device's sensors between observations, beside
 * what they tell it (the world state, `@tavi/sensors`): whether the device's
 * mute switch is on, and when each kind last started a turn. Only the switch
 * is kept across a restart (`DEVICE_MUTE_FILE`): a device muted before it is
 * never heard after, until the sidecar says the switch is off. The rest is
 * forgotten.
 *
 * Every time here is the owner's monotonic clock (`performance.now()`), so a
 * wall clock stepped by a time sync never lets a kind start early or holds it
 * back.
 */
export interface SensorState {
  muted: boolean;
  /** Why `kind` may not start a turn at `nowMs` under `limits`; undefined when it may. */
  refusal(kind: string, nowMs: number, limits: SensorLimits): "debounced" | "rate-limited" | undefined;
  /** `kind` started a turn at `nowMs`: counted against the next ones. */
  started(kind: string, nowMs: number): void;
  /** The last turn a sensor started, until a person's next utterance: stopped then if it is still the one running. */
  lastTurn: { readonly home: string; readonly operationKey: string } | undefined;
  /** The kinds the sidecar said it can report (`settings`' `capabilities`), when it said. */
  capabilities: readonly string[] | undefined;
}

const HOUR_MS = 3_600_000;

export function createSensorState(): SensorState {
  const turns = new Map<string, number[]>();
  const recentOf = (kind: string, nowMs: number): number[] => {
    const recent = (turns.get(kind) ?? []).filter((at) => nowMs - at < HOUR_MS);
    turns.set(kind, recent);
    return recent;
  };
  return {
    muted: false,
    lastTurn: undefined,
    capabilities: undefined,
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

/** The owner's monotonic clock: what every sensor time is counted on. */
export const monotonicMs = (): number => performance.now();

/**
 * Each owner's sensor hub (`@tavi/sensors`: the ingress and the world state), loaded the first time a sensor or a
 * device needs it: an owner with neither never imports the package.
 */
const sensorHubs = new WeakMap<object, { hub?: SensorHub; loading: Promise<SensorHub> }>();
export async function sensorHubOf(runtime: object): Promise<SensorHub> {
  let known = sensorHubs.get(runtime);
  if (known === undefined) {
    const entry: { hub?: SensorHub; loading: Promise<SensorHub> } = {
      loading: import("@tavi/sensors").then(({ createSensorHub }) => {
        const hub = createSensorHub({ monotonicMs });
        entry.hub = hub;
        return hub;
      }),
    };
    known = entry;
    sensorHubs.set(runtime, known);
  }
  return await known.loading;
}

/** The owner's sensor hub when it is loaded already; undefined when nothing needed it yet. */
export const loadedSensorHub = (runtime: object): SensorHub | undefined => sensorHubs.get(runtime)?.hub;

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

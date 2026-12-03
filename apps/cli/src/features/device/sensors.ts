import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SENSOR_DEBOUNCE_MS, SENSOR_EVENTS, SENSOR_TURNS_PER_HOUR, isSensorKind, type SensorTurnEvent } from "@tavi/contracts";

/**
 * What the owner remembers of a device's sensors between events: whether the
 * device's mute switch is on, and when each sensor event last started a turn.
 * Only the switch is kept across a restart (`DEVICE_MUTE_FILE`): a device
 * muted before it is never heard after, until the sidecar says the switch is
 * off. The turns' times are forgotten.
 */
export interface SensorState {
  muted: boolean;
  /** Why `event` may not start a turn at `nowMs`; undefined when it may. */
  refusal(event: SensorTurnEvent, nowMs: number): "debounced" | "rate-limited" | undefined;
  /** `event` started a turn at `nowMs`: counted against the next ones. */
  started(event: SensorTurnEvent, nowMs: number): void;
  /** The last turn a sensor started, until a person's next utterance: stopped then if it is still the one running. */
  lastTurn: { readonly home: string; readonly operationKey: string } | undefined;
  /** The kinds the sidecar said it can report (`settings`' `capabilities`), when it said. */
  capabilities: readonly string[] | undefined;
  /** How many observations were of a kind the owner does not know, or carried data their kind does not (`unknown-kind`). */
  unknownKinds: number;
}

const HOUR_MS = 3_600_000;

export function createSensorState(): SensorState {
  const turns = new Map<SensorTurnEvent, number[]>();
  const recentOf = (event: SensorTurnEvent, nowMs: number): number[] => {
    const recent = (turns.get(event) ?? []).filter((at) => nowMs - at < HOUR_MS);
    turns.set(event, recent);
    return recent;
  };
  return {
    muted: false,
    lastTurn: undefined,
    capabilities: undefined,
    unknownKinds: 0,
    refusal(event, nowMs) {
      const recent = recentOf(event, nowMs);
      const last = recent.at(-1);
      if (last !== undefined && nowMs - last < SENSOR_DEBOUNCE_MS) return "debounced";
      return recent.length >= SENSOR_TURNS_PER_HOUR ? "rate-limited" : undefined;
    },
    started(event, nowMs) {
      recentOf(event, nowMs).push(nowMs);
    },
  };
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

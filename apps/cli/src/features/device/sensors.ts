import { SENSOR_DEBOUNCE_MS, SENSOR_EVENTS, SENSOR_TURNS_PER_HOUR, type SensorEvent, type SensorTurnEvent } from "@tavi/contracts";

/**
 * What the owner remembers of a device's sensors between events, for as long
 * as it runs: whether the device's mute switch is on, and when each sensor
 * event last started a turn. Nothing of it is stored: a restart forgets it,
 * and the sidecar reports its switch again when it reconnects.
 */
export interface SensorState {
  muted: boolean;
  /** Why `event` may not start a turn at `nowMs`; undefined when it may. */
  refusal(event: SensorTurnEvent, nowMs: number): "debounced" | "rate-limited" | undefined;
  /** `event` started a turn at `nowMs`: counted against the next ones. */
  started(event: SensorTurnEvent, nowMs: number): void;
  /** The last turn a sensor started, until a person's next utterance: stopped then if it is still the one running. */
  lastTurn: { readonly home: string; readonly operationKey: string } | undefined;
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

/** How `simulate` names a sensor event among its WAVs: `sensor:person.appeared`. */
export const SENSOR_PREFIX = "sensor:";

/** The event a `sensor:<event>` entry names; undefined for anything else (a WAV). */
export function sensorOf(entry: string): SensorEvent | undefined {
  const event = entry.startsWith(SENSOR_PREFIX) ? entry.slice(SENSOR_PREFIX.length) : undefined;
  return (SENSOR_EVENTS as readonly string[]).includes(event ?? "") ? (event as SensorEvent) : undefined;
}

/** The operation key of a sensor event's turn: one per event, whatever the retries. */
export const sensorOperationKey = (eventId: string): string => `sensor:${eventId}`;

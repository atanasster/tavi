import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { DOOR_SOUND_LABELS, SENSOR_EVENTS, isSensorKind, type DeviceChimeName } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";
import type { SensorEffect, SensorHub } from "@tavi/sensors";

/**
 * What the owner remembers of a device's sensors between observations, beside
 * what they tell it (the world state, and how often each kind started
 * something, in `@tavi/sensors`): whether the device's mute switch is on. Only
 * the switch is kept across a restart (`DEVICE_MUTE_FILE`): a device muted
 * before it is never heard after, until the sidecar says the switch is off.
 * The rest is forgotten.
 */
export interface SensorState {
  muted: boolean;
  /** The effects the newest sensor events were answered with, by event: a retry is answered alike. */
  readonly effects: Map<string, SensorEffect>;
  /** The last turn a sensor started, until a person's next utterance: stopped then if it is still the one running. */
  lastTurn: { readonly home: string; readonly operationKey: string } | undefined;
  /** The kinds the sidecar said it can report (`settings`' `capabilities`), when it said. */
  capabilities: readonly string[] | undefined;
}

export function createSensorState(): SensorState {
  return { muted: false, effects: new Map(), lastTurn: undefined, capabilities: undefined };
}

/**
 * The owner's monotonic clock: what every sensor time is counted on, so a wall clock stepped by a time sync never
 * lets a kind start early or holds it back.
 */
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

/**
 * What an observation does with no turn, when it does something: an alarm chimes `alarm` and says which, a doorbell
 * or a knock chimes `doorbell` and says someone is at the door. Undefined for every other kind and sound.
 */
export function sensorEffectOf(
  kind: string,
  data: Readonly<Record<string, unknown>> | undefined,
  locale: Locale,
): SensorEffect | undefined {
  const say = coreIn(locale);
  const effect = (chime: DeviceChimeName, text: string): SensorEffect => ({
    kind: "effect",
    text,
    lang: locale,
    effects: [{ kind: "chime", name: chime }],
  });
  if (kind === "safety.smoke" || kind === "safety.co" || kind === "safety.water") return effect("alarm", say(`sensor.say.${kind}`));
  const label = data?.["label"];
  if (kind === "audio.event" && typeof label === "string" && DOOR_SOUND_LABELS.includes(label))
    return effect("doorbell", say("sensor.say.doorbell"));
  return undefined;
}

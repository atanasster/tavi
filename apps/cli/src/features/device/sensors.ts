import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DOOR_SOUND_LABELS, SENSOR_EVENTS, isSensorKind, type DeviceChimeName, type FirstCall, type VoiceSector } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";
import { writeFileAtomicAsync } from "@tavi/node-kit";
import type { SensorEffect, SensorHub } from "@tavi/sensors";

import type { SensorDecisionLine } from "./decisions.js";
import type { DeviceAnswer } from "./owner.js";
import { OWNER_TIME } from "./device-time.js";

/**
 * What the owner remembers of a device's sensors between observations, beside
 * what they tell it (the world state, and how often each kind started
 * something, in `@tavi/sensors`): whether the device's mute switch is on, and
 * whether the person paused the sensors. Only those two are kept across a
 * restart (`DEVICE_MUTE_FILE`): a device muted before it is never heard after,
 * until the sidecar says the switch is off, and paused sensors stay paused
 * until the person resumes them. The rest is forgotten.
 */
export interface SensorState {
  muted: boolean;
  /** The person said to pause the sensors ("pause the sensors"), until they say to resume them: only an alarm passes. */
  paused: boolean;
  /** The effects the newest sensor events were answered with, by event: a retry is answered alike. */
  readonly effects: Map<string, SensorEffect>;
  /** The answers the newest spoken commands were given, by operation key: a retry is answered alike and moves nothing. */
  readonly commands: Map<string, DeviceAnswer>;
  /** Those about the home's lights that are being done now, by operation key: they wait for other devices and for the lamp. */
  readonly saying: Map<string, Promise<DeviceAnswer | { readonly firstCall: FirstCall } | undefined>>;
  /** The last turn a sensor started, until a person's next utterance: stopped then if it is still the one running. */
  lastTurn: { readonly home: string; readonly operationKey: string } | undefined;
  /** The kinds the sidecar said it can report (`settings`' `capabilities`), when it said. */
  capabilities: readonly string[] | undefined;
  /** The last decision that started something, until the person dismisses it or something else starts. */
  lastActed: SensorDecisionLine | undefined;
  /** Whether the sidecar said it takes recognition hints (`settings`' `capabilities.hints`), once it said what it can do. */
  hintsTaken: boolean | undefined;
  /** Whether the sidecar said it has a screen for cards (`settings`' `capabilities.cards`). */
  cardsTaken: boolean;
  /** Whether it said that it has a screen with the pages of a home (`settings`' `capabilities.home`). */
  homeTaken: boolean;
  /** And that this has the pages of what the home draws and of the lights of its room (`capabilities.things`). */
  thingsTaken: boolean;
  /** How many things a page of its screen has room for, where it said that it has pages for what is asked (`settings`' `capabilities.pages`). */
  pagesHold: number | undefined;
  /** The last request acted on from a direction, rounded to 5°, on the monotonic clock: what a "stop" or "not you" soon after dismisses. */
  lastVoice: { readonly azimuthDeg: number; readonly atMs: number } | undefined;
  /** Speech not acted on since the owner started, for where it came from: by sector (`formatVoiceSector`), and by beam. */
  readonly ignoredSpeech: IgnoredSpeechCounts;
}

/** How much speech the owner did not act on for its direction (`voice.ignoreDirections`, `voice.ignoreBeams`). */
export interface IgnoredSpeechCounts {
  total: number;
  readonly sectors: Map<string, { readonly sector: VoiceSector; count: number }>;
  beams: number;
}

function createSensorState(): SensorState {
  return {
    muted: false,
    paused: false,
    effects: new Map(),
    commands: new Map(),
    saying: new Map(),
    lastTurn: undefined,
    capabilities: undefined,
    lastActed: undefined,
    hintsTaken: undefined,
    cardsTaken: false,
    homeTaken: false,
    thingsTaken: false,
    pagesHold: undefined,
    lastVoice: undefined,
    ignoredSpeech: { total: 0, sectors: new Map(), beams: 0 },
  };
}

/**
 * The owner's monotonic clock: what every sensor time is counted on, so a wall clock stepped by a time sync never
 * lets a kind start early or holds it back.
 */
export const monotonicMs = (): number => OWNER_TIME.monotonicMs();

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

/** Where the mute switch and the sensor pause are kept in the owner's state folder, mode `0600`: `{ "muted": true, "paused": false }`. */
export const DEVICE_MUTE_FILE = "mute.json";

/** The switches kept across a restart. */
export interface DeviceSwitches {
  readonly muted: boolean;
  readonly paused: boolean;
}

/**
 * What the state folder says of the switches: each off with no file. A file that is there but cannot be read or
 * parsed fails closed: muted (`onUnreadable` is told why), for a device must never hear after a switch it cannot read.
 */
export function readSwitches(directory: string, onUnreadable: (error: unknown) => void = () => {}): DeviceSwitches {
  let text: string;
  try {
    text = readFileSync(join(directory, DEVICE_MUTE_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { muted: false, paused: false };
    onUnreadable(error);
    return { muted: true, paused: false };
  }
  try {
    const kept = JSON.parse(text) as { muted?: unknown; paused?: unknown } | null;
    if (typeof kept !== "object" || kept === null || Array.isArray(kept)) throw new Error(`${DEVICE_MUTE_FILE} is not an object`);
    return { muted: kept.muted !== false, paused: kept.paused === true };
  } catch (error) {
    onUnreadable(error);
    return { muted: true, paused: false };
  }
}

/** Keeps the switches in the state folder, replacing the file whole. */
export async function saveSwitches(directory: string, switches: DeviceSwitches): Promise<void> {
  const path = join(directory, DEVICE_MUTE_FILE);
  await writeFileAtomicAsync(path, JSON.stringify({ muted: switches.muted, paused: switches.paused }), { durable: true });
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

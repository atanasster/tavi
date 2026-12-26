import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

import {
  CAMERA_ZONES,
  DEFAULT_CAMERA_ID,
  HEARD_ELSEWHERE,
  SENSOR_EVENTS,
  SensorDetailsShape,
  TaviError,
  type DevicePayload,
  type SensorEvent,
  type ClientEvent,
  type DeviceInterruptResult,
  type DeviceInputResult,
  type DisplayCapabilities,
  type DeviceSensorResult,
  type DeviceQosLevel,
  type DeviceQosReason,
  type DeviceWatchResult,
  DEVICE_MAX_FRAME_BYTES,
  type DeviceSettingsResult,
  type DeviceSpokenResult,
  type DeviceUtteranceResult,
  type DeviceWakeResult,
  SpeechSourceSchema,
  type EmbodimentCue,
  SPEECH_FRAME_MS,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { z } from "zod";
import type { IpcClient } from "@tavi/runtime";

import { isFrameOf, type CameraFrame } from "./camera.js";
import { attachSimulatedScreen, type ScreenApproval, touchOf } from "./display-sim.js";
import { SENSOR_PREFIX, sensorOf } from "./sensors.js";
import { SAMPLE_RATE, samplesOf, toneWav, wavOf } from "./audio.js";
import { measuredLevels } from "./speech-track.js";
import { type DeviceTime, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * A stand-in for the `tavi-device` sidecar, so the whole voice loop runs with
 * no microphone, speaker or speech models: WAV files in, the device's spoken
 * replies out as WAV files. Its engines are fakes, behind the interface a real
 * one fills: it "hears" a WAV by reading the transcript beside it
 * (`hello.wav` → `hello.txt`) and "speaks" a chunk as a tone as long as the
 * words would take. Everything else is what the sidecar does on the device
 * endpoint: utterances, barge-in, approvals by voice or button, and its own
 * phrases in the workspace's language.
 */

/** What hears and speaks for the simulator. The fakes below stand in for sherpa-onnx's recogniser and voice. */
export interface SpeechEngines {
  /** The final transcript of `path`, and how long its speech lasts. */
  readonly hear: (path: string) => Promise<{ readonly text: string; readonly ms: number }>;
  /** `text` said aloud: 16 kHz mono 16-bit samples. */
  readonly speak: (text: string) => Promise<Int16Array>;
}

/** How long the fake voice takes per character: about the pace of speech. */
const SPOKEN_MS_PER_CHAR = 60;

/** How the simulated sidecar notes what the owner says of the board's load (`device.qos`). */
export function qosLine(level: DeviceQosLevel, reasons: readonly DeviceQosReason[]): string {
  const why = reasons.length === 0 ? "" : ` (${reasons.join(", ")})`;
  if (level === "normal") return `* the owner says the board is at ease${why}: detector and sound events at full rate`;
  if (level === "conserve") return `* the owner asks to conserve${why}: the detector runs less often, sound events are dropped`;
  return `* the owner asks for the minimum${why}: only the wake word and safety are kept`;
}

/** A cue the owner sent the device's own body, as the transcript shows it. */
function cueLine(cue: EmbodimentCue, expressive: boolean): string {
  const gesture = cue.gesture === undefined ? "" : `, ${cue.gesture.kind}`;
  return `* cue: ${cue.lifecycle}, ${cue.affect.expression}${gesture}${expressive ? "" : " (held still)"}`;
}

export const fakeSpeechEngines: SpeechEngines = {
  hear: async (path) => {
    const wav = readFileSync(path);
    const samples = samplesOf(wav);
    if (samples === undefined || !isSidecarFormat(wav))
      throw new TaviError("INVALID_INPUT", `${path} is not a 16 kHz mono 16-bit PCM WAV file, as the sidecar hears`);
    const transcript = path.replace(/\.wav$/i, ".txt");
    if (transcript === path || !existsSync(transcript))
      throw new TaviError("INVALID_INPUT", `${path} needs its transcript beside it, in ${basename(transcript)}`);
    const text = readFileSync(transcript, "utf8").trim();
    if (text === "") throw new TaviError("INVALID_INPUT", `${transcript} is empty: the simulator hears its words`);
    return { text, ms: Math.round((samples.length / SAMPLE_RATE) * 1000) };
  },
  speak: async (text) => samplesOf(toneWav(220, Math.max(0.2, (text.length * SPOKEN_MS_PER_CHAR) / 1000))) ?? new Int16Array(),
};

/** Whether `wav`'s format chunk is 16 kHz mono 16-bit PCM, what the sidecar's recogniser takes. */
function isSidecarFormat(wav: Buffer): boolean {
  for (let at = 12; at + 8 <= wav.length; ) {
    const size = wav.readUInt32LE(at + 4);
    if (wav.toString("ascii", at, at + 4) === "fmt ")
      return (
        at + 24 <= wav.length &&
        wav.readUInt16LE(at + 8) === 1 &&
        wav.readUInt16LE(at + 10) === 1 &&
        wav.readUInt32LE(at + 12) === SAMPLE_RATE &&
        wav.readUInt16LE(at + 22) === 16
      );
    at += 8 + size + (size % 2);
  }
  return false;
}

/**
 * How an approval the device is asked is answered: the confirm button, a spoken yes, a spoken no, or on the simulated
 * screen (`ScreenApproval`): a tap, a hold, or a tap on a card already replaced and then a hold.
 */
type SimulatedApproval = "button" | "voice" | "no" | ScreenApproval;

const ENGINE_MS = z.number().int().nonnegative().max(600_000);

/**
 * One step of a simulation script (`tavi device simulate --script`): what is said, a WAV or a `sensor:<event>`,
 * and how the device behaves around it.
 */
const SimulatedStepSchema = z.strictObject({
  say: z.string().min(1),
  /** A sensor observation's details, on a `sensor:<kind>` step: what the kind carries, how sure, from which sensor. */
  ...SensorDetailsShape,
  /** The language the recogniser heard it in (`utterance`'s `lang`): a switch from the workspace's own. */
  lang: z.enum(SUPPORTED_LOCALES).optional(),
  /**
   * Where the speech came from (`SpeechSource`: `azimuthDeg`, `beam`, `confidence`), sent with its wake, partials
   * and utterance; needs an owner at device protocol 10.
   */
  from: SpeechSourceSchema.optional(),
  /**
   * Speech heard over the reply: the WAV, the reply chunk (`speech.chunk`'s `chunkIndex`) it starts in, and how
   * many of that chunk's characters were said by then. The device pauses there and asks; on a backchannel it
   * resumes from that very character, else it falls silent.
   */
  over: z
    .strictObject({
      say: z.string().min(1),
      chunk: z.number().int().nonnegative().max(999),
      chars: z.number().int().nonnegative().max(10_000).optional(),
      /** How long the speech has lasted when the device asks (default: the WAV's length). */
      speechMs: ENGINE_MS.optional(),
      /** Where the speech over the reply came from (`SpeechSource`). */
      from: SpeechSourceSchema.optional(),
    })
    .optional(),
  /** When the device reports how far it said the reply (`device spoken`): as each chunk ends (default), after the turn ended, or never. */
  spoken: z.enum(["now", "late", "none"]).optional(),
  /** What the engine measured of the turn (`device timing`), reported once the turn is done. */
  timing: z.strictObject({ endpointMs: ENGINE_MS, sttMs: ENGINE_MS, firstAudioMs: ENGINE_MS, flushMs: ENGINE_MS }).partial().optional(),
});
export type SimulatedStep = z.infer<typeof SimulatedStepSchema>;

/** What a sensor step may say of its observation, beside its kind. */
const SENSOR_DETAILS = ["data", "confidence", "source", "ageMs", "ttlMs"] as const;

/** The `device sensor` payload a `sensor:<name>` step sends: one of the five events by `event`, anything else by `kind`. */
function sensorPayload(name: string, step: SimulatedStep, eventId: string): Extract<DevicePayload, { action: "sensor" }> {
  const { source, ageMs, confidence, ttlMs, data } = step;
  return {
    action: "sensor",
    ...(isSensorEvent(name) ? { event: name } : { kind: name }),
    eventId,
    ...definedOnly({ source, ageMs, confidence, ttlMs, data }),
  };
}

const isSensorEvent = (name: string): name is SensorEvent => (SENSOR_EVENTS as readonly string[]).includes(name);

/** The most steps one script takes, as the most WAV files the command line does. */
const MAX_SCRIPT_STEPS = 50;

/**
 * A simulation script: a JSON array of steps (`SimulatedStep`). Its WAVs are found beside it unless their paths are
 * absolute. `isUtterance` says whether a name is a WAV or a sensor event, as the command line checks them.
 */
export function readSimulatorScript(path: string, isUtterance: (name: string) => boolean): readonly SimulatedStep[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new TaviError("INVALID_INPUT", `${path} is not a JSON simulation script: ${errorMessage(error)}`);
  }
  // `{ "sensor": "audio.direction", ... }` is `{ "say": "sensor:audio.direction", ... }`.
  const steps = Array.isArray(raw)
    ? raw.map((step: unknown) => {
        if (typeof step !== "object" || step === null || !("sensor" in step)) return step;
        const { sensor, ...rest } = step as { readonly sensor: unknown };
        return typeof sensor === "string" && !("say" in rest) ? { say: `${SENSOR_PREFIX}${sensor}`, ...rest } : step;
      })
    : raw;
  const parsed = z.array(SimulatedStepSchema).min(1).max(MAX_SCRIPT_STEPS).safeParse(steps);
  if (!parsed.success)
    throw new TaviError(
      "INVALID_INPUT",
      `${path}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
    );
  const beside = (name: string): string =>
    sensorOf(name) !== undefined || touchOf(name) !== undefined || isAbsolute(name) ? name : join(dirname(path), name);
  return parsed.data.map((step, index) => {
    if (!isUtterance(step.say))
      throw new TaviError(
        "INVALID_INPUT",
        `${path}: step ${String(index + 1)} says ${JSON.stringify(step.say)}, not a WAV, a sensor event or a touch`,
      );
    const sensor = sensorOf(step.say) !== undefined;
    if (touchOf(step.say) !== undefined && Object.keys(step).length > 1)
      throw new TaviError("INVALID_INPUT", `${path}: step ${String(index + 1)} is a touch on the screen, which takes nothing more`);
    if (
      sensor &&
      (step.over !== undefined ||
        step.lang !== undefined ||
        step.timing !== undefined ||
        step.spoken !== undefined ||
        step.from !== undefined)
    )
      throw new TaviError(
        "INVALID_INPUT",
        `${path}: step ${String(index + 1)} is a sensor event, which takes no lang, from, over, spoken or timing`,
      );
    if (!sensor && touchOf(step.say) === undefined && SENSOR_DETAILS.some((key) => step[key] !== undefined))
      throw new TaviError(
        "INVALID_INPUT",
        `${path}: step ${String(index + 1)} is speech, which takes no ${SENSOR_DETAILS.join(", ")}: those are a sensor's`,
      );
    if (step.over !== undefined && (sensorOf(step.over.say) !== undefined || !isUtterance(step.over.say)))
      throw new TaviError(
        "INVALID_INPUT",
        `${path}: step ${String(index + 1)} is said over by ${JSON.stringify(step.over.say)}, not a WAV`,
      );
    return { ...step, say: beside(step.say), ...(step.over === undefined ? {} : { over: { ...step.over, say: beside(step.over.say) } }) };
  });
}

export interface SimulatorOptions {
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
  /**
   * WAV files, said one after another, each once the device has finished with
   * the one before; a `sensor:<event>` entry (`sensor:person.appeared`) is that
   * sensor event, in its place. A step (`readSimulatorScript`) says one with its language, speech over its
   * reply, when its `spoken` reports go and its engine timings.
   */
  readonly utterances: readonly (string | SimulatedStep)[];
  /** Where the device's speech is written: `00-start.wav`, then one `NN-reply.wav` per utterance, and `transcript.txt`. */
  readonly outDirectory: string;
  /** Aborted by Ctrl-C or a stop: the run ends there, its transcript written with what it got to (SER8 DEV-1). */
  readonly stopped?: AbortSignal;
  readonly approve?: SimulatedApproval;
  /**
   * Barge in: once a reply has said this many chunks, the next WAV is spoken
   * over it. The owner stops the turn unless that speech is a backchannel.
   */
  readonly interruptAfter?: number;
  /** How long to wait for the owner's next event before giving up. */
  readonly eventTimeoutMs?: number;
  /** Print each cue the owner sends the device's own body (`device.cue`), as a light ring or a head would show it. */
  readonly cues?: boolean;
  /** Send the loudness of each reply chunk, measured of the audio made for it, as it begins (`device spoken`'s `track`). */
  readonly measuredTrack?: boolean;
  /** A JPEG or PNG the simulated camera "sees": with it, the device watches, and each `camera.look` is answered with it. */
  readonly camera?: string;
  /** How late the simulated camera answers each capture: a slow camera. */
  readonly cameraDelayMs?: number;
  /** How old the simulated camera says each picture was when sent: a stale one. */
  readonly cameraAgeMs?: number;
  /** The text of a QR code the simulated camera reads in view: a code read is answered with it, or with none. */
  readonly cameraCode?: string;
  /** A simulated screen, on a connection of its own: its frames go to the transcript, and it is touched as scripted. */
  readonly screen?: { readonly client: IpcClient; readonly capabilities: DisplayCapabilities };
  /** Send what the recogniser hears of each utterance before it ends (`device partial`), as a streaming recogniser does. */
  readonly partials?: boolean;
  /**
   * Connect again, reading the folder's discovery file and cookie anew, when the owner closes the connection: the
   * device asks for its settings and watches again, then goes on with the call the close cut off. Absent: a closed
   * connection ends the run.
   */
  readonly reconnect?: () => Promise<IpcClient>;
}

export interface SimulatedTurn {
  readonly heard: string;
  readonly from: string;
  /**
   * `sensor`: a sensor event that started no turn (`ignored`), or the mute switch (`muted`). `muted`: an utterance
   * the owner refused, the microphone being off. `ignored`: an utterance the owner did not act on, for where it came
   * from (`ignored: direction`) or because another device brought it first (`ignored: elsewhere`).
   */
  readonly kind: "intent" | "turn" | "sensor" | "muted" | "ignored" | "touch";
  /** A touch on the screen (`touch:<action>`): what the owner's gate answered. */
  readonly touched?: DeviceInputResult;
  readonly ignored?: Extract<DeviceSensorResult | DeviceUtteranceResult, { kind: "ignored" }>["reason"];
  readonly muted?: boolean;
  readonly intent?: string;
  /** The chunks the device said, in order; none after a barge-in stopped it, and of the chunk it stopped in, what it said. */
  readonly spoken: readonly string[];
  /** The languages the device said the turn in, in order, each once: an intent's, or its reply chunks'. */
  readonly languages?: readonly Locale[];
  /** The `spoken` reports the device sent, and whether the owner recorded each. */
  readonly reports?: readonly {
    readonly chunkIndex: number;
    readonly chars?: number;
    readonly done: boolean;
    readonly recorded: boolean;
  }[];
  /** The reports were sent after the turn ended (the step's `spoken: "late"`). */
  readonly reportedLate?: boolean;
  /** Whether the owner recorded the engine's timings (`device timing`), when the step had some. */
  readonly timed?: boolean;
  /** The step's speech over the reply (`over`) was never said: the reply had no such chunk, or there was no reply. */
  readonly overMissed?: boolean;
  readonly effects?: readonly string[];
  readonly ended?: "completed" | "failed" | "stopped";
  /** Why the turn failed, as the owner said. */
  readonly failure?: { readonly code: string; readonly message: string };
  /**
   * Speech said over the reply: whether it stopped the turn, and when not, why. A scripted one (`over`) names where
   * the device paused: the chunk and how many of its characters it had said.
   */
  readonly bargeIn?: {
    readonly heard: string;
    readonly at?: { readonly chunkIndex: number; readonly chars: number };
  } & DeviceInterruptResult;
  readonly approvals: readonly {
    readonly tool: string;
    readonly approved: boolean;
    readonly by: "button" | "voice" | "touch";
    /** On the screen: each touch and what the gate answered. */
    readonly touches?: readonly string[];
  }[];
  /** The WAV the device's speech for this utterance was written to; absent when it said nothing. */
  readonly output?: string;
}

export interface SimulatedRun {
  readonly settings: DeviceSettingsResult;
  readonly turns: readonly SimulatedTurn[];
  /** How many frames the simulated camera was asked for; absent with no camera. */
  readonly looks?: number;
}

const DEFAULT_EVENT_TIMEOUT_MS = 60_000;
/** How long the device tries to connect again once the owner closed the connection, and how often. */
const RECONNECT_MS = 10_000;
const RECONNECT_EVERY_MS = 100;

/** What a streaming recogniser sends of `text` before it ends: the first half of its words, unstable, then all, stable. */
function partialsOf(text: string): readonly (readonly [string, boolean])[] {
  const words = text.split(/\s+/u).filter((word) => word !== "");
  const half = words.slice(0, Math.ceil(words.length / 2)).join(" ");
  return half === words.join(" ")
    ? [[half, true]]
    : [
        [half, false],
        [words.join(" "), true],
      ];
}
const TERMINAL = { "task.completed": "completed", "task.failed": "failed", "task.stopped": "stopped" } as const;

/** Run `options.utterances` through the device endpoint `client` is connected to, as the sidecar would. */
export async function simulateDevice(
  client: IpcClient,
  options: SimulatorOptions,
  engines: SpeechEngines = fakeSpeechEngines,
): Promise<SimulatedRun> {
  const log: string[] = [];
  try {
    const turns = simulateTurns(client, options, engines, log);
    const { stopped } = options;
    if (stopped === undefined) return await turns;
    // Left behind once stopped: its calls fail as the connection closes, with nobody to tell.
    turns.catch(() => undefined);
    const ended = new Promise<never>((_resolve, reject) => {
      const stop = () =>
        reject(
          new TaviError(
            "ABORTED",
            `stopped before the run ended: what was heard and said so far is in ${join(options.outDirectory, "transcript.txt")}`,
          ),
        );
      if (stopped.aborted) stop();
      else stopped.addEventListener("abort", stop, { once: true });
    });
    return await Promise.race([turns, ended]);
  } catch (error) {
    log.push(`! ${errorMessage(error)}`);
    throw error;
  } finally {
    // Written however the run ends: a turn the owner never finished is where the transcript matters most.
    if (log.length > 0 && existsSync(options.outDirectory))
      writeFileSync(join(options.outDirectory, "transcript.txt"), `${log.join("\n")}\n`);
  }
}

async function simulateTurns(client: IpcClient, options: SimulatorOptions, engines: SpeechEngines, log: string[]): Promise<SimulatedRun> {
  const time = options.time ?? REAL_DEVICE_TIME;
  // Every file is heard before the owner is: one that cannot be leaves nothing half done on it.
  const steps: readonly SimulatedStep[] = options.utterances.map((step) => (typeof step === "string" ? { say: step } : step));
  const heardFiles = new Map<string, { readonly text: string; readonly ms: number }>();
  for (const path of steps.flatMap((step) => [step.say, ...(step.over === undefined ? [] : [step.over.say])]))
    if (sensorOf(path) === undefined && touchOf(path) === undefined && !heardFiles.has(path))
      heardFiles.set(path, await engines.hear(path));
  const hear = (path: string) => heardFiles.get(path) as { readonly text: string; readonly ms: number };
  mkdirSync(options.outDirectory, { recursive: true });
  const run = randomBytes(4).toString("hex");
  // The connection, as the device holds it: events from whichever connection is open go to every listener, and a
  // call the owner's close cut off is sent again once the device has connected again (`reconnect`).
  let current = client;
  let dropped = false;
  const listeners = new Set<(frame: Parameters<Parameters<IpcClient["onEvent"]>[0]>[0]) => void>();
  const follow = (connection: IpcClient): void => {
    connection.onEvent((frame) => {
      if (connection === current) for (const listener of [...listeners]) listener(frame);
    });
    connection.onClose(() => {
      if (connection !== current) return;
      dropped = true;
      // A turn the close cut off has no subscription left: it ends now, not at the event timeout. One the owner has not
      // answered yet has none to lose: its call is sent again, and its events come on the new connection.
      for (const queue of queues) if (queue.subscriptionId !== undefined) queue.close();
    });
  };
  follow(current);
  const onEvent = (listener: (frame: Parameters<Parameters<IpcClient["onEvent"]>[0]>[0]) => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  /** The turns waiting on their events now. */
  const queues = new Set<EventQueue>();
  let reconnecting: Promise<void> | undefined;
  /** Connects again, as often as it takes within `RECONNECT_MS`, then asks for settings and watches again. */
  const reconnect = async (connect: () => Promise<IpcClient>): Promise<void> => {
    reconnecting ??= (async () => {
      const until = time.now() + RECONNECT_MS;
      for (;;) {
        try {
          current = await connect();
          break;
        } catch (error) {
          if (time.now() >= until)
            throw new TaviError("UNAVAILABLE", `the owner closed the connection and did not come back: ${errorMessage(error)}`);
          await new Promise<void>((resolve) => time.setTimeout(resolve, RECONNECT_EVERY_MS));
        }
      }
      dropped = false;
      follow(current);
      log.push("* the owner closed the connection: connected again, with the folder's new cookie");
      // Straight on the new connection: these calls are the reconnect's own, and do not wait for it.
      await ask<DeviceSettingsResult>({ action: "settings" }, undefined, true);
      await watch(true);
    })().finally(() => {
      reconnecting = undefined;
    });
    await reconnecting;
  };
  /**
   * How long to wait for the owner's next event: `--within`, else the default, raised to the reply wait the owner's
   * settings give for a local chat model, which may load first (SER8 DEV-1).
   */
  let waitMs = options.eventTimeoutMs ?? DEFAULT_EVENT_TIMEOUT_MS;
  let requests = 0;
  /** The owner's answer to `payload`: sent again once connected again when the owner's close cut it off. */
  const answerOf = async (payload: unknown, onResponse?: (result: unknown) => void, reconnectsOwn = false) => {
    requests += 1;
    const requestId = `sim-${run}-${String(requests)}`;
    for (let attempt = 0; ; attempt += 1) {
      if (reconnectsOwn)
        return await current.request("device", payload, requestId, {
          timeoutMs: waitMs,
          ...(onResponse === undefined ? {} : { onResponse: (response) => onResponse(response.result) }),
        });
      if (reconnecting !== undefined) await reconnecting;
      if (dropped && options.reconnect !== undefined) await reconnect(options.reconnect);
      // A call the close cut off is answered as refused, or throws: either way, sent again once connected again.
      try {
        const answer = await current.request("device", payload, requestId, {
          timeoutMs: waitMs,
          ...(onResponse === undefined ? {} : { onResponse: (response) => onResponse(response.result) }),
        });
        if (answer.ok || !dropped || options.reconnect === undefined || attempt > 0) return answer;
      } catch (error) {
        if (!dropped || options.reconnect === undefined || attempt > 0) throw error;
      }
    }
  };
  const ask = async <Result>(payload: unknown, onResponse?: (result: unknown) => void, reconnectsOwn = false): Promise<Result> => {
    const answer = await answerOf(payload, onResponse, reconnectsOwn);
    if (!answer.ok) throw new TaviError("UNAVAILABLE", `the owner refused: ${answer.error?.message ?? "no reason given"}`);
    return answer.result as Result;
  };
  /** Says `text`: synthesised, then (`starting`, as it begins to sound) said aloud. */
  const say = async (into: Int16Array[], text: string, starting?: (samples: Int16Array) => Promise<void>): Promise<void> => {
    const samples = await engines.speak(text);
    await starting?.(samples);
    log.push(`< ${text}`);
    into.push(samples);
  };
  const record = (name: string, audio: readonly Int16Array[]): string | undefined => {
    if (audio.length === 0) return undefined;
    const path = join(options.outDirectory, name);
    writeFileSync(path, wavOf(concat(audio)));
    return path;
  };

  /** The engine's timings of the utterance `utteranceId` said, once its turn is done: whether the owner recorded them. */
  const reportTiming = async (step: SimulatedStep, utteranceId: string): Promise<boolean | undefined> => {
    if (step.timing === undefined) return undefined;
    return (await ask<{ readonly recorded: boolean }>({ action: "timing", utteranceId, ...step.timing })).recorded;
  };
  const picture = options.camera === undefined ? undefined : cameraPictureOf(options.camera);
  const settings = await ask<DeviceSettingsResult>({ action: "settings" });
  if (options.eventTimeoutMs === undefined && settings.replyWithinMs !== undefined) waitMs = Math.max(waitMs, settings.replyWithinMs);
  let looks = 0;
  // The simulated sidecar listens as a real one does: for the board's load always, for the camera when it has a picture.
  // It holds one camera that crops every zone: it answers with the same picture, and says which zone it was asked for.
  // Listening before it asks, and knowing its subscription as the answer comes: what follows the answer at once
  // (the cue in force) is not lost.
  let watching: string | undefined;
  const stopWatching = onEvent((frame) => {
    if (watching === undefined || frame.subscriptionId !== watching) return;
    const { event } = frame;
    if (event.kind === "device.qos") {
      log.push(qosLine(event.level, event.reasons));
      return;
    }
    // The agent's cue, for a body the sidecar drives: printed only when asked, as it comes at its own pace.
    if (event.kind === "device.cue") {
      if (options.cues === true) log.push(cueLine(event.cue, event.expressive));
      return;
    }
    // The words to expect changed (device protocol 10): a recogniser would bias toward them from now.
    if (event.kind === "device.hints") {
      log.push(`* the owner sent ${String(event.hints.phrases.length)} recognition hints (revision ${String(event.hints.revision)})`);
      return;
    }
    // A touch on the screen woke the device: it listens, as at the wake word.
    if (event.kind === "device.effect" && event.effects.length > 0 && event.effects.every((effect) => effect.kind === "listen")) {
      log.push("* a touch on the screen woke the device: it listens");
      return;
    }
    // A notice the owner held, released now that the person is free.
    if (event.kind === "device.effect") {
      log.push(
        `* the owner released a held notice${event.effects.length === 0 ? "" : ` (${event.effects.map((effect) => effect.kind).join(", ")})`}`,
      );
      log.push(`< ${event.text}`);
      return;
    }
    if (event.kind !== "camera.capture" || picture === undefined) return;
    looks += 1;
    const ageMs = options.cameraAgeMs ?? 0;
    if (event.read === "code") {
      log.push(`* the camera read ${options.cameraCode === undefined ? "no code" : "a QR code"}`);
      void ask({
        action: "codes",
        captureId: event.captureId,
        cameraId: event.cameraId ?? DEFAULT_CAMERA_ID,
        ageMs,
        codes: options.cameraCode === undefined ? [] : [{ format: "qr_code", text: options.cameraCode }],
      }).catch(() => {});
      return;
    }
    const parts = [
      ...(picture.width === undefined ? [] : [`${String(picture.width)}x${String(picture.height)}`]),
      `asked for ${String(event.maxEdge)} px`,
      ...(event.zone === undefined ? [] : [`the ${event.zone}`]),
      ...(ageMs === 0 ? [] : [`${String(ageMs)} ms old`]),
      ...(options.cameraDelayMs === undefined ? [] : [`${String(options.cameraDelayMs)} ms late`]),
    ];
    log.push(`* the camera took a picture (${parts.join(", ")})`);
    const answer = () =>
      void ask({
        action: "frame",
        captureId: event.captureId,
        cameraId: event.cameraId ?? DEFAULT_CAMERA_ID,
        mediaType: picture.mediaType,
        data: picture.data,
        ...definedOnly({ width: picture.width, height: picture.height }),
        ageMs,
      }).catch(() => {});
    if (options.cameraDelayMs === undefined) answer();
    else time.setTimeout(answer, options.cameraDelayMs).unref?.();
  });
  async function watch(reconnectsOwn = false): Promise<void> {
    await ask<DeviceWatchResult>(
      picture === undefined
        ? { action: "watch", camera: false }
        : { action: "watch", camera: true, cameras: [{ id: DEFAULT_CAMERA_ID, zones: [...CAMERA_ZONES] }] },
      (result) => {
        watching = (result as DeviceWatchResult).subscriptionId;
      },
      reconnectsOwn,
    );
  }
  await watch();
  const screen =
    options.screen === undefined
      ? undefined
      : await attachSimulatedScreen(
          options.screen.client,
          options.screen.capabilities,
          (line) => log.push(line),
          (name) => `sim-${run}-screen-${name}-${String((requests += 1))}`,
          time,
        );
  const start: Int16Array[] = [];
  await say(start, settings.phrases.startingUp);
  record("00-start.wav", start);

  const turns: SimulatedTurn[] = [];
  const queue = [...steps];
  for (let index = 1; queue.length > 0; index += 1) {
    const step = queue.shift() as SimulatedStep;
    const from = step.say;
    const touch = touchOf(from);
    if (touch !== undefined) {
      log.push(`* touched the screen: ${touch}`);
      if (screen === undefined) throw new TaviError("INVALID_INPUT", `${from} needs a simulated screen (--display)`);
      turns.push({ heard: touch, from, kind: "touch", touched: await screen.touch(touch), spoken: [], approvals: [] });
      continue;
    }
    const sensor = sensorOf(from);
    // A sensor event is "heard" as its name: what the device saw, not what anyone said.
    const heard = sensor === undefined ? hear(from) : { text: sensor, ms: 0 };
    log.push(sensor === undefined ? `> ${heard.text}` : `* ${sensor}`);
    const audio: Int16Array[] = [];
    const utteranceId = `sim-${run}-u${String(index)}`;
    const events = new EventQueue(waitMs, time);
    queues.add(events);
    const off = onEvent((frame) => {
      if (frame.subscriptionId !== undefined && frame.subscriptionId === events.subscriptionId) events.push(frame.event);
    });
    try {
      // Spoken, as if the wake word began it: the agent shows it listens before the words come. A refused wake is
      // only noted: the words still go.
      if (sensor === undefined) {
        const woke = await answerOf({ action: "wake", ...definedOnly({ lang: step.lang, source: step.from }) });
        if (!woke.ok) log.push(`* the owner refused the wake (${woke.error?.message ?? "no reason given"}): the device goes on`);
        else if ((woke.result as DeviceWakeResult | undefined)?.ignored !== undefined)
          log.push("* the owner did not wake for it: it came from a direction it ignores");
      }
      // What a streaming recogniser hears before the utterance ends: the first half of its words, then all of them.
      if (sensor === undefined && options.partials === true)
        for (const [text, stable] of partialsOf(heard.text))
          await ask({ action: "partial", utteranceId, text, stable, ...definedOnly({ lang: step.lang, source: step.from }) });
      const answer = await ask<DeviceUtteranceResult | DeviceSensorResult>(
        sensor === undefined
          ? { action: "utterance", text: heard.text, utteranceId, ...definedOnly({ lang: step.lang, source: step.from }) }
          : sensorPayload(sensor, step, `sim-${run}-s${String(index)}`),
        (result) => {
          events.subscriptionId = (result as { subscriptionId?: string } | undefined)?.subscriptionId;
        },
      );
      if (answer.kind === "ignored" && sensor === undefined) {
        // Speech from a direction the owner ignores: nothing said, nothing started.
        log.push(
          answer.reason === HEARD_ELSEWHERE
            ? "* ignored: another device heard the same words first"
            : "* ignored: it came from a direction the owner ignores",
        );
        turns.push({ heard: heard.text, from, kind: "ignored", ignored: answer.reason, spoken: [], approvals: [] });
        continue;
      }
      if (answer.kind === "effect") {
        // A sensor answered with no turn: its phrase or text said, and its effects done, as a fast intent's.
        if (answer.text !== "") await say(audio, answer.text);
        turns.push({
          heard: heard.text,
          from,
          kind: "sensor",
          spoken: answer.text === "" ? [] : [answer.text],
          ...(answer.text === "" ? {} : { languages: [answer.lang] }),
          effects: answer.effects.map((effect) => effect.kind),
          approvals: [],
          ...outputOf(record(replyName(index), audio)),
        });
        continue;
      }
      if (answer.kind === "noted" || answer.kind === "ignored") {
        turns.push({
          heard: heard.text,
          from,
          kind: "sensor",
          spoken: [],
          approvals: [],
          ...(answer.kind === "ignored" ? { ignored: answer.reason } : { muted: answer.muted }),
        });
        continue;
      }
      if (answer.kind === "muted") {
        await say(audio, settings.phrases.muted);
        turns.push({
          heard: heard.text,
          from,
          kind: "muted",
          spoken: [settings.phrases.muted],
          approvals: [],
          ...outputOf(record(replyName(index), audio)),
        });
        continue;
      }
      if (answer.kind === "intent") {
        if (answer.text !== "") await say(audio, answer.text);
        const timed = await reportTiming(step, utteranceId);
        turns.push({
          heard: heard.text,
          from,
          kind: "intent",
          intent: answer.intent,
          spoken: answer.text === "" ? [] : [answer.text],
          ...(answer.text === "" ? {} : { languages: [answer.lang] }),
          ...(step.over === undefined ? {} : { overMissed: true }),
          effects: answer.effects.map((effect) => effect.kind),
          approvals: [],
          ...definedOnly({ timed }),
          ...outputOf(record(replyName(index), audio)),
        });
        continue;
      }
      const taskId = answer.taskId;
      const spoken: string[] = [];
      const languages: Locale[] = [];
      const reports: { chunkIndex: number; chars?: number; done: boolean; recorded: boolean }[] = [];
      const held: { chunkIndex: number; chars?: number; done: boolean }[] = [];
      const report = async (position: { chunkIndex: number; chars?: number; done: boolean }): Promise<void> => {
        if (step.spoken === "none") return;
        if (step.spoken === "late") {
          held.push(position);
          return;
        }
        const result = await ask<DeviceSpokenResult>({ action: "spoken", taskId, ...position });
        reports.push({ ...position, recorded: result.recorded });
      };
      // The chunk begins to sound: said at once, as a sidecar that can does, with its loudness when asked.
      const begin = async (chunkIndex: number, samples: Int16Array): Promise<void> => {
        if (step.spoken === "none" || step.spoken === "late") return;
        await ask<DeviceSpokenResult>({
          action: "spoken",
          taskId,
          chunkIndex,
          chars: 0,
          done: false,
          started: true,
          ...(options.measuredTrack === true && samples.length > 0
            ? { track: { frameMs: SPEECH_FRAME_MS, levels: measuredLevels(samples, SAMPLE_RATE) } }
            : {}),
        });
      };
      const approvals: SimulatedTurn["approvals"][number][] = [];
      let bargeIn: SimulatedTurn["bargeIn"];
      let flushed = false;
      let ended: SimulatedTurn["ended"];
      let failure: SimulatedTurn["failure"];
      while (ended === undefined && events.subscriptionId !== undefined) {
        const event = await events.next();
        // The owner closed the connection under the turn: it failed, and the next step connects again.
        if (event === undefined) {
          if (options.reconnect === undefined) throw new TaviError("UNAVAILABLE", "the owner closed the connection mid-turn");
          failure = { code: "DISCONNECTED", message: "the owner closed the connection mid-turn" };
          ended = "failed";
          break;
        }
        if (event.kind === "task.failed") failure = { code: event.errorCode, message: event.message };
        if (event.kind in TERMINAL) ended = TERMINAL[event.kind as keyof typeof TERMINAL];
        else if (event.kind === "speech.chunk" && !flushed) {
          // A filler or a phrase is the device's own: never part of the reply, nor reported as said.
          const ofReply = event.filler === undefined && event.phrase === undefined;
          if (ofReply && !languages.includes(event.lang)) languages.push(event.lang);
          const overlap = step.over;
          if (ofReply && bargeIn === undefined && overlap !== undefined && event.chunkIndex === overlap.chunk) {
            // Paused mid-chunk: what was said of it so far, then the device asks whether it was talked over.
            const chars = Math.min(overlap.chars ?? 0, event.text.length);
            const before = event.text.slice(0, chars).trimEnd();
            if (before !== "") await say(audio, before, (samples) => begin(event.chunkIndex, samples));
            const speech = hear(overlap.say);
            log.push(`~ paused at chunk ${String(event.chunkIndex)}, character ${String(chars)}`);
            log.push(`> (over the reply) ${speech.text}`);
            const result = await ask<DeviceInterruptResult>({
              action: "interrupt",
              speechMs: overlap.speechMs ?? speech.ms,
              transcript: speech.text,
              heard: { taskId, chunkIndex: event.chunkIndex, chars },
              ...definedOnly({ lang: step.lang, source: overlap.from }),
            });
            bargeIn = { heard: speech.text, at: { chunkIndex: event.chunkIndex, chars }, ...result };
            flushed = result.interrupted || result.reason === "idle";
            if (flushed) {
              if (before !== "") spoken.push(before);
              await report({ chunkIndex: event.chunkIndex, chars, done: false });
            } else {
              // A backchannel or a cough: on from the very character it paused at.
              log.push("~ resumed");
              const after = event.text.slice(chars).trimStart();
              if (after !== "") await say(audio, after);
              spoken.push(event.text);
              await report({ chunkIndex: event.chunkIndex, done: true });
            }
            continue;
          }
          spoken.push(event.text);
          await say(audio, event.text, ofReply ? (samples) => begin(event.chunkIndex, samples) : undefined);
          if (ofReply) await report({ chunkIndex: event.chunkIndex, done: true });
          const over = queue[0];
          if (bargeIn === undefined && over !== undefined && sensorOf(over.say) === undefined && spoken.length === options.interruptAfter) {
            queue.shift();
            const speech = hear(over.say);
            log.push(`> (over the reply) ${speech.text}`);
            const result = await ask<DeviceInterruptResult>({ action: "interrupt", speechMs: speech.ms, transcript: speech.text });
            bargeIn = { heard: speech.text, ...result };
            // Stopped: what is queued is never said. A backchannel or a cough: keep talking.
            flushed = result.interrupted;
          }
        } else if (event.kind === "approval.required") {
          const how = options.approve ?? "no";
          if (how === "tap" || how === "hold" || how === "stale-tap") {
            // Answered on the screen, through the owner's gate, as a person at the device would.
            if (screen === undefined) throw new TaviError("INVALID_INPUT", `--approve ${how} needs a simulated screen (--display)`);
            const answered = await screen.answerApproval(how);
            if (answered.decided)
              approvals.push({ tool: event.toolName, approved: answered.approved, by: "touch", touches: answered.touches });
            else {
              // The screen did not answer it: declined with the button, so the turn does not wait on it for ever.
              await ask({ action: "decide", approvalId: event.approvalId, approved: false, by: "button" });
              log.push("* the screen did not answer the approval: declined with the button");
              approvals.push({ tool: event.toolName, approved: false, by: "button", touches: answered.touches });
            }
          } else {
            const answer = await approve(event, how, settings, (text) => say(audio, text));
            await ask({ action: "decide", approvalId: event.approvalId, ...answer });
            approvals.push({ tool: event.toolName, ...answer });
          }
        }
      }
      // Late: the reports arrive after the turn ended, the last first.
      for (const position of held.reverse()) {
        const result = await ask<DeviceSpokenResult>({ action: "spoken", taskId, ...position });
        reports.push({ ...position, recorded: result.recorded });
      }
      const timed = await reportTiming(step, utteranceId);
      turns.push({
        heard: heard.text,
        from,
        kind: "turn",
        spoken,
        ...(languages.length === 0 ? {} : { languages }),
        ...(reports.length === 0 ? {} : { reports }),
        ...(step.spoken === "late" ? { reportedLate: true } : {}),
        ...(step.over !== undefined && bargeIn?.at === undefined ? { overMissed: true } : {}),
        ...definedOnly({ ended, failure, bargeIn, timed }),
        approvals,
        ...outputOf(record(replyName(index), audio)),
      });
    } finally {
      queues.delete(events);
      off();
    }
  }
  stopWatching();
  screen?.close();
  return { settings, turns, ...(picture === undefined ? {} : { looks }) };
}

/**
 * How the sidecar answers an approval: the button approves anything; a spoken
 * yes only a call the event marks `voiceApprovable`, and for any other the
 * device asks for the button instead, which here is never pressed.
 */
async function approve(
  event: Extract<ClientEvent, { kind: "approval.required" }>,
  how: "button" | "voice" | "no",
  settings: DeviceSettingsResult,
  say: (text: string) => Promise<void>,
): Promise<{ approved: boolean; by: "button" | "voice" }> {
  if (how === "button") return { approved: true, by: "button" };
  if (how === "voice" && event.voiceApprovable === true) return { approved: true, by: "voice" };
  if (how === "voice") await say(settings.phrases.confirmOnDevice);
  return { approved: false, by: "voice" };
}

/** The picture the simulated camera answers with: a JPEG or a PNG, within what a device may send, and its size. */
function cameraPictureOf(path: string): {
  readonly mediaType: CameraFrame["mediaType"];
  readonly data: string;
  readonly width?: number;
  readonly height?: number;
} {
  const data = readFileSync(path);
  const mediaType = /\.png$/i.test(path) ? "image/png" : "image/jpeg";
  if (data.length > DEVICE_MAX_FRAME_BYTES || !isFrameOf(mediaType, data))
    throw new TaviError("INVALID_INPUT", `${path} is not a JPEG or PNG of at most ${String(DEVICE_MAX_FRAME_BYTES)} bytes`);
  // A picture whose header gives no size is sent without one, as an older sidecar's is.
  return { mediaType, data: data.toString("base64"), ...pictureSizeOf(data) };
}

/** A PNG's or a baseline/progressive JPEG's pixel size, read from its header; undefined when it has none. */
export function pictureSizeOf(data: Uint8Array): { readonly width: number; readonly height: number } | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === 0x89 && data.length >= 24) return { width: view.getUint32(16), height: view.getUint32(20) };
  // A JPEG: walk its segments to the first start-of-frame marker (C0-CF, but not C4, C8 or CC).
  let at = 2;
  while (at + 9 <= data.length && data[at] === 0xff) {
    // Fill bytes: a marker may be preceded by any number of 0xFF.
    while (data[at + 1] === 0xff) at += 1;
    const marker = data[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    at += 2 + view.getUint16(at + 2);
  }
  return undefined;
}

const replyName = (index: number): string => `${String(index).padStart(2, "0")}-reply.wav`;
const outputOf = (path: string | undefined): { output?: string } => (path === undefined ? {} : { output: path });

function concat(parts: readonly Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** One subscription's events, taken in order as they arrive. */
class EventQueue {
  subscriptionId: string | undefined;
  private readonly events: ClientEvent[] = [];
  private wake: (() => void) | undefined;
  private closed = false;
  private readonly timeoutMs: number;
  private readonly time: DeviceTime;

  constructor(timeoutMs: number, time: DeviceTime) {
    this.timeoutMs = timeoutMs;
    this.time = time;
  }

  push(event: ClientEvent): void {
    this.events.push(event);
    this.wake?.();
  }

  /** The connection closed: once what came is taken, `next` answers undefined. */
  close(): void {
    this.closed = true;
    this.wake?.();
  }

  /** The next event, or undefined once the connection closed and every event that came was taken. */
  async next(): Promise<ClientEvent | undefined> {
    for (;;) {
      const event = this.events.shift();
      if (event !== undefined) return event;
      if (this.closed) return undefined;
      const arrived = await new Promise<boolean>((resolve) => {
        const timer = this.time.setTimeout(() => resolve(false), this.timeoutMs);
        this.wake = () => {
          this.time.clearTimeout(timer);
          resolve(true);
        };
      });
      this.wake = undefined;
      if (!arrived)
        throw new TaviError(
          "UNAVAILABLE",
          `the owner sent nothing for ${String(this.timeoutMs)} ms (a slow local model may need longer: --within <ms>)`,
        );
    }
  }
}

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  TaviError,
  type ClientEvent,
  type DeviceInterruptResult,
  type DeviceSensorResult,
  type DeviceWatchResult,
  DEVICE_MAX_FRAME_BYTES,
  type DeviceSettingsResult,
  type DeviceUtteranceResult,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { IpcClient } from "@tavi/runtime";

import { isFrameOf, type CameraFrame } from "./camera.js";
import { sensorOf } from "./sensors.js";
import { SAMPLE_RATE, samplesOf, toneWav, wavOf } from "./audio.js";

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

/** How an approval the device is asked is answered: the confirm button, a spoken yes, or a spoken no. */
type SimulatedApproval = "button" | "voice" | "no";

export interface SimulatorOptions {
  /**
   * WAV files, said one after another, each once the device has finished with
   * the one before; a `sensor:<event>` entry (`sensor:person.appeared`) is that
   * sensor event, in its place.
   */
  readonly utterances: readonly string[];
  /** Where the device's speech is written: `00-start.wav`, then one `NN-reply.wav` per utterance, and `transcript.txt`. */
  readonly outDirectory: string;
  readonly approve?: SimulatedApproval;
  /**
   * Barge in: once a reply has said this many chunks, the next WAV is spoken
   * over it. The owner stops the turn unless that speech is a backchannel.
   */
  readonly interruptAfter?: number;
  /** How long to wait for the owner's next event before giving up. */
  readonly eventTimeoutMs?: number;
  /** A JPEG or PNG the simulated camera "sees": with it, the device watches, and each `camera.look` is answered with it. */
  readonly camera?: string;
}

export interface SimulatedTurn {
  readonly heard: string;
  readonly from: string;
  /**
   * `sensor`: a sensor event that started no turn (`ignored`), or the mute switch (`muted`). `muted`: an utterance
   * the owner refused, the microphone being off.
   */
  readonly kind: "intent" | "turn" | "sensor" | "muted";
  readonly ignored?: Extract<DeviceSensorResult, { kind: "ignored" }>["reason"];
  readonly muted?: boolean;
  readonly intent?: string;
  /** The chunks the device said, in order; none after a barge-in stopped it. */
  readonly spoken: readonly string[];
  readonly effects?: readonly string[];
  readonly ended?: "completed" | "failed" | "stopped";
  /** Why the turn failed, as the owner said. */
  readonly failure?: { readonly code: string; readonly message: string };
  /** Speech said over the reply: whether it stopped the turn, and when not, why. */
  readonly bargeIn?: { readonly heard: string } & DeviceInterruptResult;
  readonly approvals: readonly { readonly tool: string; readonly approved: boolean; readonly by: "button" | "voice" }[];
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
const TERMINAL = { "task.completed": "completed", "task.failed": "failed", "task.stopped": "stopped" } as const;

/** Run `options.utterances` through the device endpoint `client` is connected to, as the sidecar would. */
export async function simulateDevice(
  client: IpcClient,
  options: SimulatorOptions,
  engines: SpeechEngines = fakeSpeechEngines,
): Promise<SimulatedRun> {
  // Every file is heard before the owner is: one that cannot be leaves nothing half done on it.
  const heardFiles = new Map<string, { readonly text: string; readonly ms: number }>();
  for (const path of options.utterances)
    if (sensorOf(path) === undefined && !heardFiles.has(path)) heardFiles.set(path, await engines.hear(path));
  const hear = (path: string) => heardFiles.get(path) as { readonly text: string; readonly ms: number };
  mkdirSync(options.outDirectory, { recursive: true });
  const run = randomBytes(4).toString("hex");
  let requests = 0;
  const ask = async <Result>(payload: unknown, onResponse?: (result: unknown) => void): Promise<Result> => {
    requests += 1;
    const answer = await client.request("device", payload, `sim-${run}-${String(requests)}`, {
      timeoutMs: options.eventTimeoutMs ?? DEFAULT_EVENT_TIMEOUT_MS,
      ...(onResponse === undefined ? {} : { onResponse: (response) => onResponse(response.result) }),
    });
    if (!answer.ok) throw new TaviError("UNAVAILABLE", `the owner refused: ${answer.error?.message ?? "no reason given"}`);
    return answer.result as Result;
  };
  const log: string[] = [];
  const say = async (into: Int16Array[], text: string): Promise<void> => {
    log.push(`< ${text}`);
    into.push(await engines.speak(text));
  };
  const record = (name: string, audio: readonly Int16Array[]): string | undefined => {
    if (audio.length === 0) return undefined;
    const path = join(options.outDirectory, name);
    writeFileSync(path, wavOf(concat(audio)));
    return path;
  };

  const picture = options.camera === undefined ? undefined : cameraPictureOf(options.camera);
  const settings = await ask<DeviceSettingsResult>({ action: "settings" });
  let looks = 0;
  let stopWatching = (): void => {};
  if (picture !== undefined) {
    const watch = await ask<DeviceWatchResult>({ action: "watch" });
    stopWatching = client.onEvent((frame) => {
      if (frame.subscriptionId !== watch.subscriptionId || frame.event.kind !== "camera.capture") return;
      looks += 1;
      log.push("* the camera took a picture");
      void ask({ action: "frame", captureId: frame.event.captureId, ...picture }).catch(() => {});
    });
  }
  const start: Int16Array[] = [];
  await say(start, settings.phrases.startingUp);
  record("00-start.wav", start);

  const turns: SimulatedTurn[] = [];
  const queue = [...options.utterances];
  for (let index = 1; queue.length > 0; index += 1) {
    const from = queue.shift() as string;
    const sensor = sensorOf(from);
    // A sensor event is "heard" as its name: what the device saw, not what anyone said.
    const heard = sensor === undefined ? hear(from) : { text: sensor, ms: 0 };
    log.push(sensor === undefined ? `> ${heard.text}` : `* ${sensor}`);
    const audio: Int16Array[] = [];
    const events = new EventQueue(options.eventTimeoutMs ?? DEFAULT_EVENT_TIMEOUT_MS);
    const off = client.onEvent((frame) => {
      if (frame.subscriptionId !== undefined && frame.subscriptionId === events.subscriptionId) events.push(frame.event);
    });
    try {
      const answer = await ask<DeviceUtteranceResult | DeviceSensorResult>(
        sensor === undefined
          ? { action: "utterance", text: heard.text, utteranceId: `sim-${run}-u${String(index)}` }
          : { action: "sensor", event: sensor, eventId: `sim-${run}-s${String(index)}` },
        (result) => {
          events.subscriptionId = (result as { subscriptionId?: string } | undefined)?.subscriptionId;
        },
      );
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
        turns.push({
          heard: heard.text,
          from,
          kind: "intent",
          intent: answer.intent,
          spoken: answer.text === "" ? [] : [answer.text],
          effects: answer.effects.map((effect) => effect.kind),
          approvals: [],
          ...outputOf(record(replyName(index), audio)),
        });
        continue;
      }
      const spoken: string[] = [];
      const approvals: { tool: string; approved: boolean; by: "button" | "voice" }[] = [];
      let bargeIn: SimulatedTurn["bargeIn"];
      let flushed = false;
      let ended: SimulatedTurn["ended"];
      let failure: SimulatedTurn["failure"];
      while (ended === undefined && events.subscriptionId !== undefined) {
        const event = await events.next();
        if (event.kind === "task.failed") failure = { code: event.errorCode, message: event.message };
        if (event.kind in TERMINAL) ended = TERMINAL[event.kind as keyof typeof TERMINAL];
        else if (event.kind === "speech.chunk" && !flushed) {
          spoken.push(event.text);
          await say(audio, event.text);
          const over = queue[0];
          if (bargeIn === undefined && over !== undefined && sensorOf(over) === undefined && spoken.length === options.interruptAfter) {
            queue.shift();
            const speech = hear(over);
            log.push(`> (over the reply) ${speech.text}`);
            const result = await ask<DeviceInterruptResult>({ action: "interrupt", speechMs: speech.ms, transcript: speech.text });
            bargeIn = { heard: speech.text, ...result };
            // Stopped: what is queued is never said. A backchannel or a cough: keep talking.
            flushed = result.interrupted;
          }
        } else if (event.kind === "approval.required") {
          const answer = await approve(event, options.approve ?? "no", settings, (text) => say(audio, text));
          await ask({ action: "decide", approvalId: event.approvalId, ...answer });
          approvals.push({ tool: event.toolName, ...answer });
        }
      }
      turns.push({
        heard: heard.text,
        from,
        kind: "turn",
        spoken,
        ...definedOnly({ ended, failure, bargeIn }),
        approvals,
        ...outputOf(record(replyName(index), audio)),
      });
    } finally {
      off();
    }
  }
  stopWatching();
  writeFileSync(join(options.outDirectory, "transcript.txt"), `${log.join("\n")}\n`);
  return { settings, turns, ...(picture === undefined ? {} : { looks }) };
}

/**
 * How the sidecar answers an approval: the button approves anything; a spoken
 * yes only a call the event marks `voiceApprovable`, and for any other the
 * device asks for the button instead, which here is never pressed.
 */
async function approve(
  event: Extract<ClientEvent, { kind: "approval.required" }>,
  how: SimulatedApproval,
  settings: DeviceSettingsResult,
  say: (text: string) => Promise<void>,
): Promise<{ approved: boolean; by: "button" | "voice" }> {
  if (how === "button") return { approved: true, by: "button" };
  if (how === "voice" && event.voiceApprovable === true) return { approved: true, by: "voice" };
  if (how === "voice") await say(settings.phrases.confirmOnDevice);
  return { approved: false, by: "voice" };
}

/** The picture the simulated camera answers with: a JPEG or a PNG, within what a device may send. */
function cameraPictureOf(path: string): { readonly mediaType: CameraFrame["mediaType"]; readonly data: string } {
  const data = readFileSync(path);
  const mediaType = /\.png$/i.test(path) ? "image/png" : "image/jpeg";
  if (data.length > DEVICE_MAX_FRAME_BYTES || !isFrameOf(mediaType, data))
    throw new TaviError("INVALID_INPUT", `${path} is not a JPEG or PNG of at most ${String(DEVICE_MAX_FRAME_BYTES)} bytes`);
  return { mediaType, data: data.toString("base64") };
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
  private readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    this.timeoutMs = timeoutMs;
  }

  push(event: ClientEvent): void {
    this.events.push(event);
    this.wake?.();
  }

  async next(): Promise<ClientEvent> {
    for (;;) {
      const event = this.events.shift();
      if (event !== undefined) return event;
      const arrived = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), this.timeoutMs);
        this.wake = () => {
          clearTimeout(timer);
          resolve(true);
        };
      });
      this.wake = undefined;
      if (!arrived) throw new TaviError("UNAVAILABLE", `the owner sent nothing for ${String(this.timeoutMs)} ms`);
    }
  }
}

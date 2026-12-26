import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { createConnection } from "node:net";

import {
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_ATTEND_PER_SECOND,
  MOTION_HELLO_RESEND_MS,
  MOTION_MAX_LINE,
  motionLineReader,
  MOTION_PROTOCOL_MIN_VERSION,
  MOTION_NO_LIMITS,
  MOTION_PROTOCOL_VERSION,
  MOTION_V3_LIVENESS_MS,
  MOTION_V3_MAX_DEADMAN_MS,
  motionBeatMs,
  type ControllerMotionFrame,
  type DeviceMotionStatus,
  type DisplayCapabilities,
  type DisplayFrame,
  type DisplayInput,
  type EmbodimentCue,
  type EmbodimentExpression,
  type EmbodimentLifecycle,
  expressiveEnvelope,
  type MotionCueKind,
  type MotionEnvelope,
  type EmbodimentGaze,
  type MotionGoal,
  type MotionLimits,
  type MotionOutcome,
  type OwnerMotionFrame,
  type SpeechTrack,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { isPipeEndpoint } from "@tavi/node-kit";

import { openSerialLine } from "./serial-line.js";
import { type DeviceTime, type DeviceTimer, REAL_DEVICE_TIME } from "./device-time.js";

/** It was told to stop, and did not say that it did. */
const UNANSWERED = Symbol("unanswered");
type GoalEnd = MotionOutcome | Error | typeof UNANSWERED;

/**
 * The owner's end of the line to a device's actuator controller
 * (`motion-protocol.ts` in `@tavi/contracts`): a USB serial device such as
 * `/dev/ttyACM0` (a microcontroller's native USB, so its baud rate does not
 * matter), or a unix socket for the simulated controller. It connects when a
 * motion tool first needs it, says hello, and beats every
 * `MOTION_HEARTBEAT_MS` while connected (at a third of a version 3
 * controller's own deadman, numbered), so the controller stops the motors
 * when the owner hangs or dies; a version 3 controller answers each beat, so
 * one that hangs with its line open is dropped after `MOTION_V3_LIVENESS_MS`
 * and its round trip is known. A dropped line is connected again on the next
 * call, or on its own after `reconnectMs` when the owner keeps it open for
 * telemetry. With a version 2 controller it says which reflexes are on as it
 * connects, and hands each telemetry frame to `onTelemetry`.
 */
export interface MotionLink {
  /** One goal, to its end: the controller's outcome, or refused when the controller cannot be reached or does not answer. */
  goal(
    goal: GoalRequest,
    options: {
      readonly timeoutMs: number;
      readonly signal?: AbortSignal;
      /** The goal went out; or it was told to stop and did not say that it did, and is taken as stopped. */
      readonly told?: (what: "sent" | "unanswered") => void;
    },
  ): Promise<MotionOutcome>;
  /**
   * Stop every motor now. Sent only when connected: a controller the owner
   * cannot reach has stopped on its own. A goal still waiting for the line is
   * not sent at all. False when nothing was sent.
   */
  stop(): boolean;
  /** The controller's limits, once it has said hello. */
  readonly limits: MotionLimits | undefined;
  /** The protocol version spoken on the line, once the controller has said hello. */
  readonly version: number | undefined;
  /**
   * Whether the board that last said hello has anything to move: false for a version 4 board with a screen and no
   * limits, which is offered no motion; unknown until one has said hello, and kept while its line is down.
   */
  readonly moves: boolean | undefined;
  /** How many of the controller's frames never arrived, counted from the gaps in their numbers since the link was made. */
  readonly lostFrames: number;
  /** How the line is, for `tavi device status`: attached, its version, and on version 3 its round trip and deadman. */
  status(): DeviceMotionStatus;
  /** Whether a goal was under way within the last `withinMs`: sent, and its outcome back no longer ago than that. */
  movedWithin(withinMs: number): boolean;
  /** Connect now rather than at the first goal, so telemetry flows and the reflexes are set. */
  open(): Promise<void>;
  /** Read the reflexes again (`reflexesOf`) and send them, when connected to a version 2 controller. */
  refreshReflexes(): Promise<void>;
  /**
   * Where the agent attends (version 3): the voice's direction, which the controller's `faceVoice` and expressive
   * motion turn toward. At most `MOTION_ATTEND_PER_SECOND` a second, only the latest kept between; one the line is
   * too busy for is dropped, not queued. The latest is said again as a version 3 line opens. A controller of an older
   * version is told nothing.
   */
  attend(gaze: EmbodimentGaze): void;
  /**
   * Whether motion nobody asked for may run now (the arbiter's gate: not after a stop, in quiet hours, asleep...):
   * with the `expressive` reflex on, a version 3 controller that declared an envelope is told it again (`reflex`).
   */
  expressive(on: boolean): void;
  /**
   * What the agent is doing (version 3): its lifecycle and mood, levels said again as a line opens and kept as the
   * latest only when the line is busy; a gesture, done once and never replayed, only while expressive motion may
   * run. A controller of an older version is told nothing.
   */
  cue(cue: EmbodimentCue): void;
  /**
   * A chunk of speech's loudness track (version 3), so the head sways with the voice: sent as it comes, and again
   * with a new age when the chunk's start is known better (the same `chunkId`); a busy line drops it, as a track is
   * soon stale. A controller of an older version is told nothing.
   */
  speech(track: SpeechTrack): void;
  /** Stop every motor, refuse every goal from now on, and close the line: the owner is shutting down. */
  close(): void;
}

/** A goal without its id: the link names each one. */
export type GoalRequest = MotionGoal extends infer Goal ? (Goal extends MotionGoal ? Omit<Goal, "goalId"> : never) : never;

/** Which of the controller's own behaviours are on, as the owner sends them (`reflex`). */
export interface MotionReflexState {
  readonly faceVoice: boolean;
  readonly stopOnPickup: boolean;
  /** Version 3: motion nobody asked for, inside the envelope. */
  readonly expressive: boolean;
}

/** What a version 2 controller reports of itself. */
export type MotionTelemetry = Omit<Extract<ControllerMotionFrame, { type: "telemetry" }>, "type">;

export interface MotionLinkOptions {
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
  /** The reflexes to set, read as each line opens and on `refreshReflexes`. */
  readonly reflexesOf?: () => Promise<MotionReflexState>;
  readonly onTelemetry?: (telemetry: MotionTelemetry) => void;
  /** The controller said hello (true), or its line dropped (false). */
  readonly onAttached?: (attached: boolean) => void;
  /** Open the line again this long after it dropped, or failed to open, until the link is closed. */
  readonly reconnectMs?: number;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
  /** A serial line's rate (`--motion-baud`), for a board behind a UART bridge; native USB and a socket ignore it. */
  readonly baud?: number;
  /** A version 4 board named a screen in its hello (its line, to attach as a sink), or the line with it dropped. */
  readonly onScreen?: (screen: MotionScreen | undefined) => void;
  /** A touch or a button on the board's screen, for the owner's one gate. */
  readonly onInput?: (input: DisplayInput) => void;
}

/** A version 4 board's screen, on its line: what it said it is, and the frames of the scene it is sent. */
export interface MotionScreen {
  readonly capabilities: DisplayCapabilities;
  /** The most bytes a frame's fields may take on this line, its header and checksum aside. */
  readonly lineBytes: number;
  /**
   * The scene's own frames (`scene`, `caption`, `card`, `status`, `clear`) are written on the line; false when the
   * line is busy or gone. The cue, attention and voice reach the board as a head's do (`cue`, `attend`, `speech`), so
   * they are taken and not written again.
   */
  send(frame: DisplayFrame): boolean;
}

/** A line's header and checksum: its version, a sequence number of up to ten digits, the longest type, `*` and the CRC. */
const LINE_OVERHEAD_BYTES = 32;

/** The bytes a frame's fields may take on a line of `maxLine` bytes. */
function screenLineBytes(maxLine: number): number {
  return maxLine - LINE_OVERHEAD_BYTES;
}

/** How long the controller has to answer hello. */
const HELLO_TIMEOUT_MS = 3_000;

export interface MotionLine {
  /** False when the frame could not be written now: the line is busy or gone. */
  write(text: string): boolean;
  onLine(listener: (line: string) => void): void;
  onClose(listener: () => void): void;
  destroy(): void;
  /** A serial device, not a socket. */
  readonly serial: boolean;
}

/**
 * How long a goal the owner told to stop has to say it ended. Past it the goal is settled `stopped`, `stop` is said
 * once more, and the line is dropped, so the controller's own deadman stops what is left: a lost answer never holds
 * a turn for the goal's whole timeout.
 */
const STOP_ANSWER_MS = 500;
/** How soon a frame a busy line refused is tried again. */
const BUSY_RETRY_MS = 20;
/** The shortest gap between two `attend` frames (`MOTION_ATTEND_PER_SECOND`). */
const ATTEND_GAP_MS = 1_000 / MOTION_ATTEND_PER_SECOND;

/** How long a socket being let go has to take what was written to it. */
const SOCKET_FLUSH_MS = 200;

/** How soon a `stop` the line was too busy to take is written again. */
const STOP_RETRY_MS = 5;

/** `path` opened as a line: a unix socket or, on Windows, a named pipe (the simulated controller), else a serial device (`serial-line.ts`). */
export async function openMotionLine(path: string, baud: number | undefined, time: DeviceTime = REAL_DEVICE_TIME): Promise<MotionLine> {
  const lineListeners: ((line: string) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners) listener();
  };
  const onData = motionLineReader((line) => {
    // Let go, but still taking what was written: what the controller says meanwhile is nobody's.
    if (closed) return;
    for (const listener of lineListeners) listener(line);
  });
  let write: (text: string) => boolean;
  let release: () => void;
  // A named pipe is the socket on Windows, and has no file to stat.
  const serial = !isPipeEndpoint(path) && !statSync(path).isSocket();
  if (!serial) {
    const socket = createConnection(path);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    socket.setEncoding("utf8");
    socket.on("data", onData);
    socket.on("close", close);
    socket.on("end", close);
    socket.on("error", close);
    // A socket that has not drained is busy, as a full serial buffer is.
    write = (text) => {
      if (socket.writableNeedDrain || socket.destroyed) return false;
      socket.write(text);
      return true;
    };
    // What was written goes first: a named pipe's writes are finished in the background, so one destroyed at once
    // loses the `stop` the owner says as it closes. A controller that takes nothing does not hold the line.
    release = () => {
      const giveUp = time.setTimeout(() => socket.destroy(), SOCKET_FLUSH_MS);
      giveUp.unref?.();
      socket.end(() => {
        time.clearTimeout(giveUp);
        socket.destroy();
      });
    };
  } else {
    const serial = await openSerialLine(path, baud === undefined ? { time } : { baud, time });
    serial.onData(onData);
    serial.onClose(close);
    write = (text) => serial.write(text);
    release = () => serial.destroy();
  }
  return {
    write: (text) => !closed && write(text),
    onLine: (listener) => lineListeners.push(listener),
    onClose: (listener) => closeListeners.push(listener),
    destroy: () => {
      release();
      close();
    },
    serial,
  };
}

interface Connected {
  readonly line: MotionLine;
  readonly limits: MotionLimits;
  /** The version both sides speak: the lower of the two. */
  readonly version: number;
  /** The frame's sequence number, or undefined when the line was too busy to take it. */
  readonly send: (frame: OwnerMotionFrame) => number | undefined;
  /** `stop`, written again every few milliseconds until the line takes it or closes. */
  readonly stop: () => void;
  readonly waiting: Map<string, (outcome: GoalEnd) => void>;
  readonly sentGoals: Map<number, string>;
  /** The controller's frames lost on this line: gaps in their numbers. */
  readonly lost: () => number;
  /** The deadman a version 3 controller named; absent for an older one. */
  readonly deadmanMs?: number;
  /** The room a version 3 controller gives motion nobody asked for; absent, it makes none. */
  readonly envelope?: MotionEnvelope;
  /** The cues a version 3 controller said it shows; absent, it said nothing, and is sent them all. */
  readonly shows?: ReadonlySet<MotionCueKind>;
  /** The screen a version 4 board named; absent, it has none. */
  readonly display?: DisplayCapabilities;
  /** A version 4 board with a screen and no limits: nothing on it moves. */
  readonly screenOnly?: true;
  /** Beats (numbered on a version 3 line): what it says the owner is alive, and how long since it last answered one. */
  readonly beat: () => void;
  readonly silentMs: () => number;
  /** The last answered beat's round trip, in ms. */
  readonly roundTripMs: () => number | undefined;
}

/**
 * Whether a board's screen draws a face (a procedural one or a picture a mood) and nothing on it moves: its face's
 * gestures and mouth need no room to move. A board that is a head too is held as a head is.
 */
const drawsFace = (link: Connected): boolean =>
  link.screenOnly === true && link.display !== undefined && link.display.catalog.includes("face") && link.display.face !== "none";

/** Whether a board's screen draws a face that moves: it is sent the voice's levels, as a head that sways is. */
const animatesFace = (link: Connected): boolean => drawsFace(link) && link.display?.update === "fast";

/**
 * A speech track as a line is sent it, given the face it animates (none for a head): the mouth's shapes only to a face
 * that draws them and only while the frame still fits the line; a head has no mouth to shape, and a frame too long
 * would be dropped whole.
 */
export function withShapesFor(face: DisplayCapabilities | undefined, track: SpeechTrack): SpeechTrack {
  const { shapes, ...levels } = track;
  if (shapes === undefined || face?.mouthShapes !== true) return levels;
  return Buffer.byteLength(JSON.stringify(track)) <= screenLineBytes(face.maxLine ?? MOTION_MAX_LINE) ? track : levels;
}

/** Whether a controller shows a kind of cue: one that named none is sent every kind. */
const shows = (link: Connected, kind: MotionCueKind): boolean => link.shows === undefined || link.shows.has(kind);

/** The levels a controller shows, of those in force. */
function levelsFor(
  link: Connected,
  levels: { readonly lifecycle: EmbodimentLifecycle; readonly expression: EmbodimentExpression },
): { readonly lifecycle?: EmbodimentLifecycle; readonly expression?: EmbodimentExpression } {
  return {
    ...(shows(link, "lifecycle") ? { lifecycle: levels.lifecycle } : {}),
    ...(shows(link, "expression") ? { expression: levels.expression } : {}),
  };
}

export function createMotionLink(path: string, options: MotionLinkOptions = {}): MotionLink {
  const time = options.time ?? REAL_DEVICE_TIME;
  let connected: Connected | undefined;
  let connecting: Promise<Connected> | undefined;
  let beat: DeviceTimer | undefined;
  let reconnect: DeviceTimer | undefined;
  /** When the last goal's outcome came back, on the monotonic clock. */
  let lastEndedMs: number | undefined;
  /** Counts each stop: a goal still waiting for the line when one comes is never sent. */
  let stops = 0;
  /** Once closed, no goal is sent again, and a line still being opened is shut as it opens. */
  let closed = false;
  /** The controller's frames lost on lines already dropped. */
  let lostBefore = 0;
  /** Whether the board that last said hello moves anything. */
  let moves: boolean | undefined;
  /** Where the agent attends now, said again on each new version 3 line; and when it was last sent, and a send waiting. */
  let gazeNow: EmbodimentGaze | undefined;
  let gazeSentMs: number | undefined;
  let gazeLater: DeviceTimer | undefined;

  /** The reflexes as last read, and the arbiter's gate on motion nobody asked for. */
  let reflexesNow: MotionReflexState | undefined;
  let expressiveGate = true;
  /** The reflexes a busy line refused, written again shortly. */
  let reflexLater: DeviceTimer | undefined;
  /** The cue's levels in force (lifecycle and mood), the ones last written and on which line, and a retry waiting. */
  let levelsNow: { readonly lifecycle: EmbodimentLifecycle; readonly expression: EmbodimentExpression } | undefined;
  let levelsSent: { readonly link: Connected; readonly levels: NonNullable<typeof levelsNow> } | undefined;
  let levelsLater: DeviceTimer | undefined;
  /** The gaze last written, and the line it went on: said once per line. */
  let gazeSent: { readonly link: Connected; readonly gaze: EmbodimentGaze } | undefined;

  /**
   * The one place an `attend` is sent: where the agent attends now, on a version 3 line, once per line, and never
   * sooner than the rate cap allows; too soon, or dropped by a busy line, the latest is tried again when the gap has
   * passed, so nothing queues and the controller still ends up told the latest.
   */
  const offerGaze = () => {
    const link = connected;
    if (gazeNow === undefined || link === undefined || link.version < 3 || !shows(link, "attend") || gazeLater !== undefined) return;
    if (gazeSent?.link === link && gazeSent.gaze === gazeNow) return;
    const sinceMs = gazeSentMs === undefined ? ATTEND_GAP_MS : time.monotonicMs() - gazeSentMs;
    if (sinceMs >= ATTEND_GAP_MS) {
      gazeSentMs = time.monotonicMs();
      if (link.send({ type: "attend", ...gazeNow }) !== undefined) {
        gazeSent = { link, gaze: gazeNow };
        return;
      }
    }
    gazeLater = time.setTimeout(
      () => {
        gazeLater = undefined;
        offerGaze();
      },
      Math.max(0, ATTEND_GAP_MS - (time.monotonicMs() - (gazeSentMs ?? 0))),
    );
    gazeLater.unref?.();
  };

  const drop = (reason: Error) => {
    const was = connected;
    connected = undefined;
    if (beat !== undefined) time.clearInterval(beat);
    beat = undefined;
    if (was === undefined) return;
    for (const settle of was.waiting.values()) settle(reason);
    was.waiting.clear();
    was.line.destroy();
    const lost = was.lost();
    lostBefore += lost;
    if (lost > 0) options.onDiagnostic?.("the motion controller's line lost frames", { lost });
    if (was.display !== undefined) options.onScreen?.(undefined);
    options.onAttached?.(false);
    keepOpen();
  };

  /** Stop, and bound the wait for the goals now waiting to say they ended (`STOP_ANSWER_MS`). */
  const stopAndConfirm = (link: Connected) => {
    link.stop();
    const told = [...link.waiting.keys()];
    if (told.length === 0) return;
    const check = time.setTimeout(() => {
      const unanswered = told.filter((goalId) => link.waiting.has(goalId));
      if (unanswered.length === 0 || connected !== link) return;
      for (const goalId of unanswered) {
        link.waiting.get(goalId)?.(UNANSWERED);
        link.waiting.delete(goalId);
      }
      link.stop();
      drop(new TaviError("UNAVAILABLE", "the motion controller did not answer a stop"));
    }, STOP_ANSWER_MS);
    check.unref?.();
  };

  /** With `reconnectMs`, the line is opened again on its own, so telemetry comes back with the controller. */
  const keepOpen = () => {
    if (options.reconnectMs === undefined || closed || reconnect !== undefined) return;
    reconnect = time.setTimeout(() => {
      reconnect = undefined;
      if (!closed && connected === undefined) void ready().catch(() => keepOpen());
    }, options.reconnectMs);
    reconnect.unref?.();
  };

  /** Whether expressive motion may run now, on a version 3 line to a controller that declared an envelope. */
  const expressiveNow = (link: Connected) =>
    link.version >= 3 && link.envelope !== undefined && reflexesNow?.expressive === true && expressiveGate;

  /**
   * The reflexes as last read, written on `link`: on a version 3 line, whether motion nobody asked for may run, and its
   * envelope. A busy line takes them a moment later, as it takes a stop: a hold must never be lost.
   */
  const writeReflexes = (link: Connected) => {
    if (reflexesNow === undefined || connected !== link) return;
    if (reflexLater !== undefined) time.clearTimeout(reflexLater);
    reflexLater = undefined;
    const { faceVoice, stopOnPickup } = reflexesNow;
    const sent = link.send({
      type: "reflex",
      faceVoice,
      stopOnPickup,
      ...(link.version >= 3 ? { expressive: expressiveNow(link) } : {}),
      ...(link.version >= 3 && link.envelope !== undefined ? { envelope: expressiveEnvelope(link.envelope) } : {}),
    });
    if (sent !== undefined) return;
    reflexLater = time.setTimeout(() => {
      reflexLater = undefined;
      if (connected !== undefined) writeReflexes(connected);
    }, BUSY_RETRY_MS);
    reflexLater.unref?.();
  };

  /** The reflexes, read and sent on a version 2 line; a failure to read them is reported and nothing is sent. */
  const sendReflexes = async (link: Connected) => {
    if (link.version < 2 || options.reflexesOf === undefined) return;
    try {
      reflexesNow = await options.reflexesOf();
      writeReflexes(link);
    } catch (error) {
      options.onDiagnostic?.("the motion controller's reflexes could not be read", { error: errorMessage(error) });
    }
  };

  /** The cue's levels, said on a version 3 line until written: the latest only, tried again after a busy line. */
  const offerLevels = () => {
    const link = connected;
    if (levelsNow === undefined || link === undefined || link.version < 3 || levelsLater !== undefined) return;
    if (levelsSent?.link === link && levelsSent.levels === levelsNow) return;
    const levels = levelsFor(link, levelsNow);
    // A controller that shows neither level is told neither.
    if (levels.lifecycle === undefined && levels.expression === undefined) {
      levelsSent = { link, levels: levelsNow };
      return;
    }
    if (link.send({ type: "cue", ...levels }) !== undefined) {
      levelsSent = { link, levels: levelsNow };
      return;
    }
    levelsLater = time.setTimeout(() => {
      levelsLater = undefined;
      offerLevels();
    }, BUSY_RETRY_MS);
    levelsLater.unref?.();
  };

  const connect = async (): Promise<Connected> => {
    let line: MotionLine;
    try {
      line = await openMotionLine(path, options.baud, time);
    } catch (error) {
      throw new TaviError("UNAVAILABLE", `the motion controller at ${path} cannot be reached: ${errorMessage(error)}`);
    }
    let seq = 0;
    // Hello in the oldest version, which every controller reads; the rest in the version both speak.
    let version = MOTION_PROTOCOL_MIN_VERSION;
    let lineClosed = false;
    // A frame the line could not take keeps its number unused, so the controller sees no gap for it.
    const send = (frame: OwnerMotionFrame): number | undefined => {
      if (!line.write(`${encodeMotionFrame(seq + 1, frame, version)}\n`)) return undefined;
      seq += 1;
      return seq;
    };
    // The one frame never dropped: a busy line takes it a moment later.
    const stop = () => {
      if (send({ type: "stop" }) !== undefined) return;
      const retry = time.setInterval(() => {
        if (lineClosed || send({ type: "stop" }) !== undefined) time.clearInterval(retry);
      }, STOP_RETRY_MS);
      retry.unref?.();
    };
    const waiting = new Map<string, (outcome: GoalEnd) => void>();
    const sentGoals = new Map<number, string>();
    let hello: ((frame: Extract<ControllerMotionFrame, { type: "hello" }> | Error, seq?: number) => void) | undefined;
    /** Hellos said again that may still be answered after the first answer, and that answer's number. */
    let lateHellos = 0;
    let answeredSeq = 0;
    /** The highest version read: this owner's until hello is answered, then the one both speak. */
    let readable = MOTION_PROTOCOL_VERSION;
    /** The number of the controller's last frame read, and the frames missing between the ones read. */
    let lastSeq: number | undefined;
    let lost = 0;
    /** Version 3: beats numbered, when each unanswered one went, when the controller last answered, and the last round trip. */
    let beats = 0;
    const beatsSent = new Map<number, number>();
    let answeredMs = time.monotonicMs();
    let roundTripMs: number | undefined;
    line.onLine((text) => {
      const decoded = decodeMotionLine(text, ControllerMotionFrameSchema, readable);
      // A frame that fails its checksum, or is not this protocol's, is dropped: the controller's next one counts.
      if (!decoded.ok) {
        if (decoded.error === "version") hello?.(new TaviError("UNAVAILABLE", "the motion controller speaks another protocol version"));
        return;
      }
      const { frame } = decoded;
      // A hello starts the numbers again (a restart's from 1); a jump past the next number is frames lost.
      if (frame.type !== "hello" && lastSeq !== undefined && decoded.seq > lastSeq + 1) lost += decoded.seq - lastSeq - 1;
      lastSeq = decoded.seq;
      if (frame.type === "hello") {
        // Unasked, on a line already open: the controller restarted with the line kept, so what it was doing
        // is gone. Fail every goal waiting and let the next one say hello again and take its limits.
        // A controller numbers its frames from 1 again as it boots, so a later answer to a hello said again
        // carries a higher number than the first answer did, and a restart's does not.
        if (hello !== undefined) hello(frame, decoded.seq);
        else if (lateHellos > 0 && decoded.seq > answeredSeq) {
          lateHellos -= 1;
          answeredSeq = decoded.seq;
        } else if (connected?.line === line) drop(new TaviError("UNAVAILABLE", "the motion controller restarted"));
      } else if (frame.type === "status") {
        waiting.get(frame.goalId)?.(frame.outcome);
        waiting.delete(frame.goalId);
      } else if (frame.type === "telemetry") {
        const { type: _type, ...telemetry } = frame;
        options.onTelemetry?.(telemetry);
      } else if (frame.type === "beat") {
        // A version 3 controller's answer to a beat: it is alive, and the beat's round trip. Beats before it are
        // answered by it too, as a controller may skip one.
        const sentMs = beatsSent.get(frame.n);
        if (sentMs !== undefined) {
          answeredMs = time.monotonicMs();
          roundTripMs = Math.round(answeredMs - sentMs);
          for (const n of beatsSent.keys()) if (n <= frame.n) beatsSent.delete(n);
        }
      } else if (frame.type === "input") {
        // A touch on a version 4 board's screen, once it has said hello with one: the owner's gate decides it.
        if (connected?.line === line && connected.display !== undefined) options.onInput?.(frame.input);
      } else if (frame.seq !== undefined && sentGoals.has(frame.seq)) {
        // A refused goal: the frame it names never reached the motors.
        const goalId = sentGoals.get(frame.seq) as string;
        waiting.get(goalId)?.(
          new TaviError("UNAVAILABLE", `the motion controller refused the goal (${frame.error})`, { details: { notMoved: "refused" } }),
        );
        waiting.delete(goalId);
      } else {
        // A frame refused that the owner cannot name (its checksum failed, so its number is unknown): it may
        // have been a stop. Stop again, and fail every goal waiting, rather than guess which one it was.
        stop();
        for (const settle of waiting.values())
          settle(new TaviError("UNAVAILABLE", `the motion controller refused a frame (${frame.error})`));
        waiting.clear();
      }
    });
    line.onClose(() => {
      lineClosed = true;
      if (connected?.line === line) drop(new TaviError("UNAVAILABLE", "the motion controller went away"));
      hello?.(new TaviError("UNAVAILABLE", "the motion controller closed the line"));
    });
    const answer = await new Promise<Extract<ControllerMotionFrame, { type: "hello" }> | Error>((resolve) => {
      // On a serial port, an owner killed without closing can leave its `cat` reader behind; it exits on the
      // next byte it cannot hand on, but may take the controller's answer with it.
      const silent = line.serial
        ? `the motion controller did not say hello (if another process still reads ${path}, such as a leftover cat, stop it)`
        : "the motion controller did not say hello";
      let said = 0;
      const sayHello = () => {
        if (send({ type: "hello" }) !== undefined) said += 1;
      };
      // A board that resets as its port opens is still booting when the first hello comes; one said once would
      // never be answered, and reopening the port would reset it again.
      const again = time.setInterval(sayHello, MOTION_HELLO_RESEND_MS);
      const timer = time.setTimeout(() => {
        time.clearInterval(again);
        resolve(new TaviError("UNAVAILABLE", silent));
      }, HELLO_TIMEOUT_MS);
      hello = (frame, seq) => {
        time.clearTimeout(timer);
        time.clearInterval(again);
        hello = undefined;
        lateHellos = Math.max(0, said - 1);
        answeredSeq = seq ?? 0;
        resolve(frame);
      };
      sayHello();
    });
    if (answer instanceof Error) {
      line.destroy();
      throw answer;
    }
    version = Math.min(answer.version, MOTION_PROTOCOL_VERSION);
    readable = version;
    if (closed) {
      line.destroy();
      throw new TaviError("UNAVAILABLE", "the owner is closing");
    }
    const deadmanMs = version >= 3 ? answer.deadmanMs : undefined;
    // Wheels that may run on this long after the owner falls silent: allowed, but said (check-controller fails it).
    // A version 4 board with a screen and no motors names no limits: it moves nothing.
    const limits = answer.limits ?? MOTION_NO_LIMITS;
    const wheels = limits.turnDeg > 0 || limits.moveCm > 0;
    moves = answer.limits !== undefined;
    if (version >= 3 && wheels && (deadmanMs === undefined || deadmanMs > MOTION_V3_MAX_DEADMAN_MS))
      options.onDiagnostic?.("the motion controller's wheels run on too long after the owner falls silent", {
        deadmanMs: deadmanMs ?? "not named",
        atMostMs: MOTION_V3_MAX_DEADMAN_MS,
      });
    answeredMs = time.monotonicMs();
    const made: Connected = {
      line,
      limits,
      version,
      send,
      stop,
      waiting,
      sentGoals,
      lost: () => lost,
      ...(deadmanMs === undefined ? {} : { deadmanMs }),
      ...(version >= 3 && answer.envelope !== undefined ? { envelope: answer.envelope } : {}),
      ...(version >= 3 && answer.cues !== undefined ? { shows: new Set(answer.cues) } : {}),
      ...(version >= 4 && answer.display !== undefined ? { display: answer.display } : {}),
      ...(version >= 4 && answer.display !== undefined && answer.limits === undefined ? { screenOnly: true as const } : {}),
      beat: () => {
        if (version < 3) {
          send({ type: "beat" });
          return;
        }
        beats += 1;
        if (send({ type: "beat", n: beats }) !== undefined) beatsSent.set(beats, time.monotonicMs());
      },
      silentMs: () => time.monotonicMs() - answeredMs,
      roundTripMs: () => roundTripMs,
    };
    connected = made;
    beat = time.setInterval(() => {
      // A version 3 controller answers every beat: one silent this long has hung with its line open, and its
      // goals would otherwise wait for their timeouts. Its own deadman has stopped its motors already.
      if (version >= 3 && made.silentMs() > MOTION_V3_LIVENESS_MS) {
        if (connected === made) drop(new TaviError("UNAVAILABLE", "the motion controller stopped answering"));
        return;
      }
      made.beat();
    }, motionBeatMs(deadmanMs));
    beat.unref?.();
    options.onAttached?.(true);
    if (made.display !== undefined) {
      const stateFrame = (frame: DisplayFrame): frame is Extract<DisplayFrame, OwnerMotionFrame> =>
        frame.type !== "cue" && frame.type !== "attend" && frame.type !== "speech";
      options.onScreen?.({
        capabilities: made.display,
        lineBytes: screenLineBytes(made.display.maxLine ?? MOTION_MAX_LINE),
        send: (frame) => !stateFrame(frame) || (connected === made && made.send(frame) !== undefined),
      });
    }
    await sendReflexes(made);
    offerLevels();
    offerGaze();
    return made;
  };

  const ready = async (): Promise<Connected> => {
    if (connected !== undefined) return connected;
    connecting ??= connect().finally(() => {
      connecting = undefined;
    });
    return await connecting;
  };

  return {
    get limits() {
      return connected?.limits;
    },
    get lostFrames() {
      return lostBefore + (connected?.lost() ?? 0);
    },
    get version() {
      return connected?.version;
    },
    get moves() {
      return moves;
    },
    status() {
      const link = connected;
      const lostFrames = lostBefore + (link?.lost() ?? 0);
      if (link === undefined) return { attached: false, lostFrames };
      const roundTripMs = link.roundTripMs();
      return {
        attached: true,
        version: link.version,
        ...(roundTripMs === undefined ? {} : { roundTripMs }),
        ...(link.deadmanMs === undefined ? {} : { deadmanMs: link.deadmanMs }),
        lostFrames,
      };
    },
    movedWithin(withinMs) {
      if ((connected?.waiting.size ?? 0) > 0) return true;
      return lastEndedMs !== undefined && time.monotonicMs() - lastEndedMs <= withinMs;
    },
    async open() {
      if (closed) throw new TaviError("UNAVAILABLE", "the owner is closing");
      try {
        await ready();
      } catch (error) {
        keepOpen();
        throw error;
      }
    },
    attend(gaze) {
      gazeNow = gaze;
      offerGaze();
    },
    expressive(on) {
      if (on === expressiveGate) return;
      expressiveGate = on;
      if (connected !== undefined && connected.version >= 3) writeReflexes(connected);
    },
    speech(track) {
      const link = connected;
      // A head sways with the voice while it may move; a screen alone moves its face's mouth whenever it animates.
      if (link === undefined || link.version < 3 || !(expressiveNow(link) || animatesFace(link)) || !shows(link, "speech")) return;
      link.send({ type: "speech", ...withShapesFor(animatesFace(link) ? link.display : undefined, track) });
    },
    cue(cue) {
      const levels = { lifecycle: cue.lifecycle, expression: cue.affect.expression };
      const changed = levelsNow?.lifecycle !== levels.lifecycle || levelsNow.expression !== levels.expression;
      if (changed) levelsNow = levels;
      const link = connected;
      // A gesture is motion nobody asked for: sent once, with the levels, only while it may run; never replayed.
      // A face's gesture is a move of the face, held as motion is (a stop, quiet hours) but needing no envelope.
      const gestures = link !== undefined && (expressiveNow(link) || (drawsFace(link) && expressiveGate));
      if (cue.gesture !== undefined && link !== undefined && gestures && shows(link, "gesture") && levelsLater === undefined) {
        if (link.send({ type: "cue", ...levelsFor(link, levels), gesture: cue.gesture }) !== undefined)
          levelsSent = { link, levels: levelsNow ?? levels };
        return;
      }
      if (changed) offerLevels();
    },
    async refreshReflexes() {
      if (connected !== undefined) await sendReflexes(connected);
    },
    async goal(request, { timeoutMs, signal, told }) {
      if (closed) throw new TaviError("UNAVAILABLE", "the owner is closing");
      const stopsBefore = stops;
      const aborted = (): boolean => signal?.aborted === true;
      if (aborted()) return "stopped";
      const link = await ready();
      // A stop, or the turn's own stop, that came while the line was opening: the goal is never sent.
      if (stops !== stopsBefore || aborted()) return "stopped";
      if (closed) throw new TaviError("UNAVAILABLE", "the owner is closing");
      const goalId = randomUUID().replaceAll("-", "").slice(0, 16);
      return await new Promise<MotionOutcome>((resolve, reject) => {
        const finish = (outcome: GoalEnd) => {
          lastEndedMs = time.monotonicMs();
          time.clearTimeout(timer);
          signal?.removeEventListener("abort", stopOnAbort);
          if (outcome instanceof Error) return reject(outcome);
          if (outcome === UNANSWERED) told?.("unanswered");
          resolve(outcome === UNANSWERED ? "stopped" : outcome);
        };
        const timer = time.setTimeout(() => {
          // Still waited on, with nothing left to tell, until the controller says the goal ended.
          link.waiting.set(goalId, () => {});
          stopAndConfirm(link);
          finish(
            new TaviError("UNAVAILABLE", `the motion controller did not finish within ${String(timeoutMs)} ms, so it was told to stop`),
          );
        }, timeoutMs);
        // A stopped turn stops its motion: the controller answers the goal `stopped`.
        const stopOnAbort = () => stopAndConfirm(link);
        signal?.addEventListener("abort", stopOnAbort, { once: true });
        link.waiting.set(goalId, finish);
        const seq = link.send({ type: "goal", goal: { ...request, goalId } as MotionGoal });
        if (seq === undefined) {
          link.waiting.delete(goalId);
          finish(
            new TaviError("UNAVAILABLE", "the motion controller's line is busy, so the goal was not sent", {
              details: { notMoved: "busy" },
            }),
          );
          return;
        }
        told?.("sent");
        link.sentGoals.set(seq, goalId);
        for (const old of [...link.sentGoals.keys()].slice(0, Math.max(0, link.sentGoals.size - 64))) link.sentGoals.delete(old);
      });
    },
    stop() {
      stops += 1;
      if (connected === undefined) return false;
      stopAndConfirm(connected);
      return true;
    },
    close() {
      stops += 1;
      closed = true;
      if (reconnect !== undefined) time.clearTimeout(reconnect);
      reconnect = undefined;
      if (gazeLater !== undefined) time.clearTimeout(gazeLater);
      gazeLater = undefined;
      if (levelsLater !== undefined) time.clearTimeout(levelsLater);
      levelsLater = undefined;
      if (reflexLater !== undefined) time.clearTimeout(reflexLater);
      reflexLater = undefined;
      connected?.stop();
      drop(new TaviError("UNAVAILABLE", "the owner is closing"));
    },
  };
}

/** The most telemetry frames a second the owner keeps from its controller (motion protocol 2). */
const TELEMETRY_PER_SECOND = 5;

/** Whether a telemetry frame received at `nowMs` (a monotonic clock) is kept. */
export type TelemetryGate = (telemetry: MotionTelemetry, nowMs: number) => boolean;

/** Keeps at most five frames a second; more are dropped, but never one that carries an event or a fault. */
export function createTelemetryGate(): TelemetryGate {
  let recent: number[] = [];
  return (telemetry, nowMs) => {
    if (telemetry.event !== undefined || telemetry.fault !== undefined) return true;
    recent = recent.filter((atMs) => nowMs - atMs < 1_000);
    if (recent.length >= TELEMETRY_PER_SECOND) return false;
    recent.push(nowMs);
    return true;
  };
}

import { randomUUID } from "node:crypto";
import { closeSync, openSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { isatty, ReadStream, WriteStream } from "node:tty";

import {
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_HEARTBEAT_MS,
  motionLineReader,
  MOTION_PROTOCOL_VERSION,
  type ControllerMotionFrame,
  type MotionGoal,
  type MotionLimits,
  type MotionOutcome,
  type OwnerMotionFrame,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

/**
 * The owner's end of the line to a device's actuator controller
 * (`motion-protocol.ts` in `@tavi/contracts`): a USB serial device such as
 * `/dev/ttyACM0` (a microcontroller's native USB, so its baud rate does not
 * matter), or a unix socket for the simulated controller. It connects when a
 * motion tool first needs it, says hello, and beats every
 * `MOTION_HEARTBEAT_MS` while connected, so the controller stops the motors
 * when the owner hangs or dies. A dropped line is connected again on the next
 * call.
 */
export interface MotionLink {
  /** One goal, to its end: the controller's outcome, or refused when the controller cannot be reached or does not answer. */
  goal(goal: GoalRequest, options: { readonly timeoutMs: number; readonly signal?: AbortSignal }): Promise<MotionOutcome>;
  /**
   * Stop every motor now. Sent only when connected: a controller the owner
   * cannot reach has stopped on its own. A goal still waiting for the line is
   * not sent at all. False when nothing was sent.
   */
  stop(): boolean;
  /** The controller's limits, once it has said hello. */
  readonly limits: MotionLimits | undefined;
  /** Stop every motor, refuse every goal from now on, and close the line: the owner is shutting down. */
  close(): void;
}

/** A goal without its id: the link names each one. */
export type GoalRequest = MotionGoal extends infer Goal ? (Goal extends MotionGoal ? Omit<Goal, "goalId"> : never) : never;

/** How long the controller has to answer hello. */
const HELLO_TIMEOUT_MS = 3_000;

interface Line {
  write(text: string): void;
  onLine(listener: (line: string) => void): void;
  onClose(listener: () => void): void;
  destroy(): void;
}

/** `path` opened as a line: a unix socket (the simulated controller), else a serial device in raw mode. */
async function openLine(path: string): Promise<Line> {
  let reader: NodeJS.ReadableStream & { destroy(): void };
  let write: (text: string) => void;
  let release = () => {};
  if (statSync(path).isSocket()) {
    const socket = createConnection(path);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    reader = socket;
    write = (text) => void socket.write(text);
  } else {
    const fd = openSync(path, "r+");
    if (!isatty(fd)) {
      closeSync(fd);
      throw new TaviError("INVALID_INPUT", `${path} is neither a serial device nor a socket`);
    }
    const input = new ReadStream(fd);
    input.setRawMode(true);
    const output = new WriteStream(fd);
    reader = input;
    write = (text) => void output.write(text);
    release = () => output.destroy();
    // An unplugged board fails the next write: that closes the line, never the owner.
    output.on("error", () => reader.destroy());
  }
  reader.setEncoding("utf8");
  const lineListeners: ((line: string) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners) listener();
  };
  reader.on(
    "data",
    motionLineReader((line) => {
      for (const listener of lineListeners) listener(line);
    }),
  );
  reader.on("close", close);
  reader.on("end", close);
  reader.on("error", close);
  return {
    write: (text) => {
      if (!closed) write(text);
    },
    onLine: (listener) => lineListeners.push(listener),
    onClose: (listener) => closeListeners.push(listener),
    destroy: () => {
      reader.destroy();
      release();
      close();
    },
  };
}

interface Connected {
  readonly line: Line;
  readonly limits: MotionLimits;
  readonly send: (frame: OwnerMotionFrame) => number;
  readonly waiting: Map<string, (outcome: MotionOutcome | Error) => void>;
  readonly sentGoals: Map<number, string>;
}

export function createMotionLink(path: string): MotionLink {
  let connected: Connected | undefined;
  let connecting: Promise<Connected> | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  /** Counts each stop: a goal still waiting for the line when one comes is never sent. */
  let stops = 0;
  /** Once closed, no goal is sent again, and a line still being opened is shut as it opens. */
  let closed = false;

  const drop = (reason: Error) => {
    const was = connected;
    connected = undefined;
    if (beat !== undefined) clearInterval(beat);
    beat = undefined;
    if (was === undefined) return;
    for (const settle of was.waiting.values()) settle(reason);
    was.waiting.clear();
    was.line.destroy();
  };

  const connect = async (): Promise<Connected> => {
    let line: Line;
    try {
      line = await openLine(path);
    } catch (error) {
      throw new TaviError("UNAVAILABLE", `the motion controller at ${path} cannot be reached: ${errorMessage(error)}`);
    }
    let seq = 0;
    const send = (frame: OwnerMotionFrame): number => {
      seq += 1;
      line.write(`${encodeMotionFrame(seq, frame)}\n`);
      return seq;
    };
    const waiting = new Map<string, (outcome: MotionOutcome | Error) => void>();
    const sentGoals = new Map<number, string>();
    let hello: ((frame: Extract<ControllerMotionFrame, { type: "hello" }> | Error) => void) | undefined;
    line.onLine((text) => {
      const decoded = decodeMotionLine(text, ControllerMotionFrameSchema);
      // A frame that fails its checksum, or is not this protocol's, is dropped: the controller's next one counts.
      if (!decoded.ok) {
        if (decoded.error === "version") hello?.(new TaviError("UNAVAILABLE", "the motion controller speaks another protocol version"));
        return;
      }
      const { frame } = decoded;
      if (frame.type === "hello") {
        // Unasked, on a line already open: the controller restarted with the line kept, so what it was doing
        // is gone. Fail every goal waiting and let the next one say hello again and take its limits.
        if (hello === undefined) {
          if (connected?.line === line) drop(new TaviError("UNAVAILABLE", "the motion controller restarted"));
        } else hello(frame);
      } else if (frame.type === "status") {
        waiting.get(frame.goalId)?.(frame.outcome);
        waiting.delete(frame.goalId);
      } else if (frame.seq !== undefined && sentGoals.has(frame.seq)) {
        // A refused goal: the frame it names never reached the motors.
        const goalId = sentGoals.get(frame.seq) as string;
        waiting.get(goalId)?.(new TaviError("UNAVAILABLE", `the motion controller refused the goal (${frame.error})`));
        waiting.delete(goalId);
      } else {
        // A frame refused that the owner cannot name (its checksum failed, so its number is unknown): it may
        // have been a stop. Stop again, and fail every goal waiting, rather than guess which one it was.
        send({ type: "stop" });
        for (const settle of waiting.values())
          settle(new TaviError("UNAVAILABLE", `the motion controller refused a frame (${frame.error})`));
        waiting.clear();
      }
    });
    line.onClose(() => {
      if (connected?.line === line) drop(new TaviError("UNAVAILABLE", "the motion controller went away"));
      hello?.(new TaviError("UNAVAILABLE", "the motion controller closed the line"));
    });
    const answer = await new Promise<Extract<ControllerMotionFrame, { type: "hello" }> | Error>((resolve) => {
      const timer = setTimeout(() => resolve(new TaviError("UNAVAILABLE", "the motion controller did not say hello")), HELLO_TIMEOUT_MS);
      hello = (frame) => {
        clearTimeout(timer);
        hello = undefined;
        resolve(frame);
      };
      send({ type: "hello" });
    });
    if (answer instanceof Error) {
      line.destroy();
      throw answer;
    }
    if (answer.version !== MOTION_PROTOCOL_VERSION) {
      line.destroy();
      throw new TaviError(
        "UNAVAILABLE",
        `the motion controller speaks protocol ${String(answer.version)}, not ${String(MOTION_PROTOCOL_VERSION)}`,
      );
    }
    if (closed) {
      line.destroy();
      throw new TaviError("UNAVAILABLE", "the owner is closing");
    }
    const made: Connected = { line, limits: answer.limits, send, waiting, sentGoals };
    connected = made;
    beat = setInterval(() => send({ type: "beat" }), MOTION_HEARTBEAT_MS);
    beat.unref();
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
    async goal(request, { timeoutMs, signal }) {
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
        const finish = (outcome: MotionOutcome | Error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", stopOnAbort);
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        };
        const timer = setTimeout(() => {
          link.waiting.delete(goalId);
          link.send({ type: "stop" });
          finish(
            new TaviError("UNAVAILABLE", `the motion controller did not finish within ${String(timeoutMs)} ms, so it was told to stop`),
          );
        }, timeoutMs);
        // A stopped turn stops its motion: the controller answers the goal `stopped`.
        const stopOnAbort = () => link.send({ type: "stop" });
        signal?.addEventListener("abort", stopOnAbort, { once: true });
        link.waiting.set(goalId, finish);
        const seq = link.send({ type: "goal", goal: { ...request, goalId } as MotionGoal });
        link.sentGoals.set(seq, goalId);
        for (const old of [...link.sentGoals.keys()].slice(0, Math.max(0, link.sentGoals.size - 64))) link.sentGoals.delete(old);
      });
    },
    stop() {
      stops += 1;
      if (connected === undefined) return false;
      connected.send({ type: "stop" });
      return true;
    },
    close() {
      stops += 1;
      closed = true;
      connected?.send({ type: "stop" });
      drop(new TaviError("UNAVAILABLE", "the owner is closing"));
    },
  };
}

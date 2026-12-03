import { createServer, type Server, type Socket } from "node:net";

import {
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_HEARTBEAT_TIMEOUT_MS,
  motionChecksum,
  motionLineReader,
  MOTION_PROTOCOL_VERSION,
  type ControllerMotionFrame,
  type MotionGoal,
  type MotionLimits,
  type MotionOutcome,
  OwnerMotionFrameSchema,
} from "@tavi/contracts";

import { discardStaleSocket } from "../../server/device-endpoint.js";
import type { GoalRequest } from "./motion.js";

/**
 * A simulated actuator controller on a unix socket: what `tavi device
 * simulate-controller` runs and the tests talk to. It keeps the real
 * controller's rules: a frame that fails its checksum or is of another
 * version is refused with `error`, a goal past its limits is held at the
 * limit, a new goal stops the one before it, and when no frame comes for
 * `MOTION_HEARTBEAT_TIMEOUT_MS` it stops. Each goal takes `msPer` per degree
 * or centimetre. It says what happens, a line at a time, through `log`.
 */
export interface SimulatedController {
  readonly socketPath: string;
  /** Restart as a controller does whose USB line stays open: what it was doing stops, and it says hello unasked. */
  restart(): void;
  close(): Promise<void>;
}

export interface SimulatedControllerOptions {
  readonly socketPath: string;
  readonly limits?: MotionLimits;
  /** How long a goal takes per degree or centimetre. */
  readonly msPer?: number;
  /** A move longer than this many centimetres is blocked halfway, as by something in the way. */
  readonly blockAfterCm?: number;
  /** Speaks this protocol version, in every frame it writes: how a controller of another version is tried. */
  readonly version?: number;
  /** Names this version in its hello alone, its frames still the owner's version. */
  readonly helloVersion?: number;
  readonly heartbeatTimeoutMs?: number;
  readonly log?: (line: string) => void;
}

export const SIMULATED_LIMITS: MotionLimits = { panDeg: 90, tiltDeg: 30, turnDeg: 180, moveCm: 100 };

/** What a goal is, said for the log: "turn 90°", "move 30 cm", "look at 20°, -10°". */
export function goalText(goal: GoalRequest): string {
  if (goal.goal === "turn") return `turn ${String(goal.degrees)}°`;
  if (goal.goal === "move") return `move ${String(goal.distanceCm)} cm`;
  return `look at ${String(goal.panDeg)}°, ${String(goal.tiltDeg)}°`;
}

/** How far `goal` goes, and whether it is past `limits`. */
function extentOf(goal: MotionGoal, limits: MotionLimits): { readonly units: number; readonly pastLimit: boolean } {
  if (goal.goal === "turn")
    return { units: Math.min(Math.abs(goal.degrees), limits.turnDeg), pastLimit: Math.abs(goal.degrees) > limits.turnDeg };
  if (goal.goal === "move")
    return { units: Math.min(Math.abs(goal.distanceCm), limits.moveCm), pastLimit: Math.abs(goal.distanceCm) > limits.moveCm };
  return {
    units: Math.max(Math.min(Math.abs(goal.panDeg), limits.panDeg), Math.min(Math.abs(goal.tiltDeg), limits.tiltDeg)),
    pastLimit: Math.abs(goal.panDeg) > limits.panDeg || Math.abs(goal.tiltDeg) > limits.tiltDeg,
  };
}

export async function startSimulatedController(options: SimulatedControllerOptions): Promise<SimulatedController> {
  const limits = options.limits ?? SIMULATED_LIMITS;
  const msPer = options.msPer ?? 5;
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? MOTION_HEARTBEAT_TIMEOUT_MS;
  const log = options.log ?? (() => {});
  const sockets = new Set<Socket>();
  const restarts = new Set<() => void>();
  const helloFrame: ControllerMotionFrame = {
    type: "hello",
    version: options.helloVersion ?? options.version ?? MOTION_PROTOCOL_VERSION,
    limits,
  };
  // A frame of another protocol version: the same body under that version's header, and its checksum.
  const framed = (line: string): string => {
    if (options.version === undefined || options.version === MOTION_PROTOCOL_VERSION) return line;
    const body = `${String(options.version)}${line.slice(line.indexOf(" "), line.lastIndexOf("*"))}`;
    return `${body}*${motionChecksum(body)}`;
  };

  const serve = (socket: Socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let seq = 0;
    let running: { readonly goal: MotionGoal; readonly timer: ReturnType<typeof setTimeout> } | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const send = (frame: ControllerMotionFrame) => {
      seq += 1;
      if (!socket.destroyed) socket.write(`${framed(encodeMotionFrame(seq, frame))}\n`);
    };
    const end = (outcome: MotionOutcome, why?: string) => {
      if (running === undefined) return;
      const { goal, timer } = running;
      running = undefined;
      clearTimeout(timer);
      log(`${goalText(goal)}: ${outcome}${why === undefined ? "" : ` (${why})`}`);
      send({ type: "status", goalId: goal.goalId, outcome });
    };
    const heard = () => {
      if (silence !== undefined) clearTimeout(silence);
      silence = setTimeout(() => end("stopped", `no heartbeat for ${String(heartbeatTimeoutMs)} ms`), heartbeatTimeoutMs);
    };
    const start = (goal: MotionGoal) => {
      end("stopped", "a new goal");
      const { units, pastLimit } = extentOf(goal, limits);
      const blocked = goal.goal === "move" && options.blockAfterCm !== undefined && units > options.blockAfterCm;
      const takes = (blocked ? units / 2 : units) * msPer;
      log(goalText(goal));
      running = { goal, timer: setTimeout(() => end(blocked ? "blocked" : pastLimit ? "limit" : "done"), takes) };
    };
    socket.on(
      "data",
      motionLineReader((line) => {
        heard();
        const decoded = decodeMotionLine(line, OwnerMotionFrameSchema);
        if (!decoded.ok) {
          log(`refused a frame (${decoded.error})`);
          send({ type: "error", error: decoded.error, ...(decoded.seq === undefined ? {} : { seq: decoded.seq }) });
          return;
        }
        const { frame } = decoded;
        if (frame.type === "hello") {
          log("the owner said hello");
          send(helloFrame);
        } else if (frame.type === "goal") start(frame.goal);
        else if (frame.type === "stop") end("stopped", "told to stop");
      }),
    );
    const restart = () => {
      // What it was doing is forgotten, not reported: a controller that restarted knows of no goal.
      if (running !== undefined) clearTimeout(running.timer);
      running = undefined;
      seq = 0;
      log("restarted");
      send(helloFrame);
    };
    restarts.add(restart);
    socket.on("close", () => {
      restarts.delete(restart);
      sockets.delete(socket);
      if (silence !== undefined) clearTimeout(silence);
      end("stopped", "the owner went away");
    });
    socket.on("error", () => socket.destroy());
  };

  // Only a socket a stopped controller left behind is removed: anything else at the path is refused.
  discardStaleSocket(options.socketPath);
  const server: Server = createServer(serve);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.socketPath, resolve);
  });
  return {
    socketPath: options.socketPath,
    restart: () => {
      for (const restart of restarts) restart();
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      discardStaleSocket(options.socketPath);
    },
  };
}

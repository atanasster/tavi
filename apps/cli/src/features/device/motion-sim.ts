import { createServer, type Server, type Socket } from "node:net";

import {
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_HEARTBEAT_TIMEOUT_MS,
  motionChecksum,
  motionLineReader,
  MOTION_PROTOCOL_MIN_VERSION,
  MOTION_PROTOCOL_VERSION,
  type ControllerMotionFrame,
  type MotionGoal,
  type MotionEnvelope,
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
 * or centimetre. Speaking version 2, it reports its pose as each goal ends
 * (`telemetry`), takes the owner's reflexes, and stops when picked up while
 * `stopOnPickup` is on, as it is until the owner says otherwise. It says what
 * happens, a line at a time, through `log`.
 */
export interface SimulatedController {
  readonly socketPath: string;
  /** Restart as a controller does whose USB line stays open: what it was doing stops, and it says hello unasked. */
  restart(): void;
  /** Lifted off the desk: it stops what it is doing when `stopOnPickup` is on, and reports the pickup. */
  pickup(): void;
  /** Frozen, as a controller whose firmware hangs with its USB line still open: it reads and answers nothing more. */
  freeze(): void;
  close(): Promise<void>;
}

export interface SimulatedControllerOptions {
  readonly socketPath: string;
  readonly limits?: MotionLimits;
  /** How long a goal takes per degree or centimetre. */
  readonly msPer?: number;
  /** A move longer than this many centimetres is blocked halfway, as by something in the way. */
  readonly blockAfterCm?: number;
  /**
   * The highest protocol version it speaks, named in its hello (default 2). Past this owner's, every frame
   * it writes is framed in it: a controller the owner cannot read.
   */
  readonly version?: number;
  /** Its battery, reported in its telemetry. */
  readonly batteryPct?: number;
  /** Picked up once, this long after the owner first says hello. */
  readonly pickupAfterMs?: number;
  readonly heartbeatTimeoutMs?: number;
  /** Version 3: the deadman it names in its hello and keeps (default 300 ms); older versions keep `heartbeatTimeoutMs`. */
  readonly deadmanMs?: number;
  /** Version 3: the envelope it declares for motion nobody asked for (default `SIMULATED_ENVELOPE`); null, none. */
  readonly envelope?: MotionEnvelope | null;
  /** Deaf for this long after each connection opens, as a board that resets when its port opens is while it boots. */
  readonly bootMs?: number;
  readonly log?: (line: string) => void;
}

export const SIMULATED_LIMITS: MotionLimits = { panDeg: 90, tiltDeg: 30, turnDeg: 180, moveCm: 100 };
/** The version it speaks unless told otherwise: 2, until it shows the agent's cues as version 3 asks. */
export const SIMULATED_VERSION = 2;
/** The room a version 3 simulated controller gives motion nobody asked for: wider than the owner's cap, so the cap shows. */
export const SIMULATED_ENVELOPE: MotionEnvelope = { panDeg: 30, tiltDeg: 15, speedDegS: 60 };
/** The deadman a version 3 simulated controller names: inside `MOTION_V3_MAX_DEADMAN_MS`, as one with wheels must. */
export const SIMULATED_DEADMAN_MS = 300;

/** What a goal is, said for the log: "turn 90°", "move 30 cm", "look at 20°, -10°". */
function goalText(goal: GoalRequest): string {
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
  const log = options.log ?? (() => {});
  const sockets = new Set<Socket>();
  const restarts = new Set<() => void>();
  const speaks = options.version ?? SIMULATED_VERSION;
  const deadmanMs = speaks >= 3 ? (options.deadmanMs ?? SIMULATED_DEADMAN_MS) : undefined;
  const heartbeatTimeoutMs = deadmanMs ?? options.heartbeatTimeoutMs ?? MOTION_HEARTBEAT_TIMEOUT_MS;
  let frozen = false;
  const pickups = new Set<() => void>();
  /** The scripted pickup (`pickupAfterMs`), counted from the owner's first hello. */
  let scripted: ReturnType<typeof setTimeout> | undefined;
  const pickupAll = () => {
    for (const pickup of pickups) pickup();
  };
  const envelope = speaks >= 3 ? (options.envelope === undefined ? SIMULATED_ENVELOPE : (options.envelope ?? undefined)) : undefined;
  const helloFrame: ControllerMotionFrame = {
    type: "hello",
    version: speaks,
    limits,
    ...(deadmanMs === undefined ? {} : { deadmanMs }),
    ...(envelope === undefined ? {} : { envelope }),
  };
  // A frame of a version past the owner's: the same body under that version's header, and its checksum.
  const framed = (line: string): string => {
    if (speaks <= MOTION_PROTOCOL_VERSION) return line;
    const body = `${String(speaks)}${line.slice(line.indexOf(" "), line.lastIndexOf("*"))}`;
    return `${body}*${motionChecksum(body)}`;
  };

  const serve = (socket: Socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let seq = 0;
    let running: { readonly goal: MotionGoal; readonly timer: ReturnType<typeof setTimeout> } | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;
    /** The version it answers in: the one the owner last wrote in, up to its own. */
    let version = MOTION_PROTOCOL_MIN_VERSION;
    let stopOnPickup = true;
    let faceVoice = false;
    let pose = { panDeg: 0, tiltDeg: 0 };
    const bootedAt = performance.now() + (options.bootMs ?? 0);
    const send = (frame: ControllerMotionFrame) => {
      seq += 1;
      if (!socket.destroyed && !frozen) socket.write(`${framed(encodeMotionFrame(seq, frame, version))}\n`);
    };
    /** Its pose (and battery), and what happened, on a version 2 line. */
    const report = (event?: "pickup") => {
      if (version < 2) return;
      send({
        type: "telemetry",
        ...pose,
        ...(options.batteryPct === undefined ? {} : { batteryPct: options.batteryPct }),
        ...(event === undefined ? {} : { event }),
      });
    };
    const end = (outcome: MotionOutcome, why?: string) => {
      if (running === undefined) return;
      const { goal, timer } = running;
      running = undefined;
      clearTimeout(timer);
      log(`${goalText(goal)}: ${outcome}${why === undefined ? "" : ` (${why})`}`);
      send({ type: "status", goalId: goal.goalId, outcome });
      // Where the head ended: reached when done, else held where it was (the simulation does not go partway).
      if (goal.goal === "look_at" && outcome === "done") pose = { panDeg: goal.panDeg, tiltDeg: goal.tiltDeg };
      report();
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
        // Still booting: what came is lost, as bytes sent to a board in its bootloader are.
        if (performance.now() < bootedAt || frozen) return;
        heard();
        const decoded = decodeMotionLine(line, OwnerMotionFrameSchema, Math.min(speaks, MOTION_PROTOCOL_VERSION));
        if (!decoded.ok) {
          log(`refused a frame (${decoded.error})`);
          send({ type: "error", error: decoded.error, ...(decoded.seq === undefined ? {} : { seq: decoded.seq }) });
          return;
        }
        const { frame } = decoded;
        version = decoded.version;
        if (frame.type === "hello") {
          log("the owner said hello");
          if (options.pickupAfterMs !== undefined && scripted === undefined) scripted = setTimeout(pickupAll, options.pickupAfterMs);
          send(helloFrame);
        } else if (frame.type === "goal") start(frame.goal);
        else if (frame.type === "stop") end("stopped", "told to stop");
        // Version 3: each numbered beat answered with its number, which times the round trip.
        else if (frame.type === "beat") {
          if (frame.n !== undefined && version >= 3) send({ type: "beat", n: frame.n });
        } else if (frame.type === "cue") {
          // Version 3: what the agent is doing, said as it changes; a gesture once per id.
          const gesture = frame.gesture === undefined ? "" : `, ${frame.gesture.kind} ${frame.gesture.id}`;
          log(`cue ${frame.lifecycle ?? "-"} ${frame.expression ?? "-"}${gesture}`);
        } else if (frame.type === "attend") {
          // Version 3: where the voice came from. With faceVoice on, the head turns to it, within its pan limit.
          log(`attend ${String(frame.azimuthDeg)}° (weight ${String(frame.weight)})`);
          if (faceVoice && frame.weight > 0 && running === undefined) {
            const panDeg = Math.max(-limits.panDeg, Math.min(limits.panDeg, frame.azimuthDeg));
            pose = { ...pose, panDeg };
            log(`facing the voice at ${String(panDeg)}°`);
            report();
          }
        } else if (frame.type === "reflex") {
          stopOnPickup = frame.stopOnPickup;
          faceVoice = frame.faceVoice;
          const expressive =
            frame.expressive === undefined
              ? ""
              : `, expressive ${frame.expressive ? "on" : "off"}${frame.envelope === undefined ? "" : ` within ±${String(frame.envelope.panDeg)}° pan, ±${String(frame.envelope.tiltDeg)}° tilt, ${String(frame.envelope.speedDegS)}°/s`}`;
          log(`reflexes: faceVoice ${frame.faceVoice ? "on" : "off"}, stopOnPickup ${frame.stopOnPickup ? "on" : "off"}${expressive}`);
          report();
        }
      }),
    );
    const restart = () => {
      // What it was doing is forgotten, not reported: a controller that restarted knows of no goal.
      if (running !== undefined) clearTimeout(running.timer);
      running = undefined;
      seq = 0;
      version = MOTION_PROTOCOL_MIN_VERSION;
      stopOnPickup = true;
      log("restarted");
      send(helloFrame);
    };
    const pickup = () => {
      log("picked up");
      if (stopOnPickup) end("stopped", "picked up");
      report("pickup");
    };
    restarts.add(restart);
    pickups.add(pickup);
    socket.on("close", () => {
      restarts.delete(restart);
      pickups.delete(pickup);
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
    pickup: pickupAll,
    freeze: () => {
      frozen = true;
      log("frozen");
    },
    close: async () => {
      if (scripted !== undefined) clearTimeout(scripted);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      discardStaleSocket(options.socketPath);
    },
  };
}

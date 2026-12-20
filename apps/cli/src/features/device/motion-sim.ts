import { createServer, type Server, type Socket } from "node:net";

import {
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_HEARTBEAT_TIMEOUT_MS,
  MOTION_TELEMETRY_PER_SECOND,
  motionChecksum,
  motionLineReader,
  MOTION_PROTOCOL_MIN_VERSION,
  MOTION_PROTOCOL_VERSION,
  type ControllerMotionFrame,
  type DisplayCapabilities,
  initialRealiser,
  MOTION_NO_LIMITS,
  type MotionGoal,
  type MotionCueKind,
  type MotionEnvelope,
  type MotionFault,
  type MotionLimits,
  type MotionOutcome,
  type MotionTelemetryEvent,
  OwnerMotionFrameSchema,
  poseOf,
  realiseInput,
  realiseRestAt,
  realiseStep,
  REFERENCE_MOTION_LIMITS,
} from "@tavi/contracts";
import { TaviError } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { isPipeEndpoint } from "@tavi/node-kit";

import { discardStaleSocket } from "../../server/device-endpoint.js";
import type { GoalRequest } from "./motion.js";
import { type BoardScreen, createBoardScreen } from "./screen-sim.js";
import { type DeviceTime, type DeviceTimer, REAL_DEVICE_TIME } from "./device-time.js";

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
  /** The protocol version it speaks, named in its hello. */
  readonly version: number;
  /** Restart as a controller does whose USB line stays open: what it was doing stops, and it says hello unasked. */
  restart(): void;
  /** Lifted off the desk: it stops what it is doing when `stopOnPickup` is on, and reports the pickup. */
  pickup(): void;
  /** Tapped, or tipped over: it reports the moment in its telemetry (`tap`, `tilt`) and goes on with what it does. */
  felt(event: "tap" | "tilt"): void;
  /** Frozen, as a controller whose firmware hangs with its USB line still open: it reads and answers nothing more. */
  freeze(): void;
  /** A limit trips (version 3): it stops what it is doing and says so once in its telemetry, as a stall would. */
  fault(fault: MotionFault): void;
  close(): Promise<void>;
}

export interface SimulatedControllerOptions {
  readonly socketPath: string;
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
  readonly limits?: MotionLimits;
  /** How long a goal takes per degree or centimetre. */
  readonly msPer?: number;
  /** A move longer than this many centimetres is blocked halfway, as by something in the way. */
  readonly blockAfterCm?: number;
  /**
   * The highest protocol version it speaks, named in its hello (default 3). Past this owner's, every frame
   * it writes is framed in it: a controller the owner cannot read.
   */
  readonly version?: number;
  /** Its battery, reported in its telemetry. */
  readonly batteryPct?: number;
  /** Picked up once, this long after the owner first says hello. */
  readonly pickupAfterMs?: number;
  /** Tapped once, and tipped over once, this long after the line is agreed (the owner's first frame after its hello). */
  readonly tapAfterMs?: number;
  readonly tiltAfterMs?: number;
  readonly heartbeatTimeoutMs?: number;
  /** Version 3: the deadman it names in its hello and keeps (default 300 ms); older versions keep `heartbeatTimeoutMs`. */
  readonly deadmanMs?: number;
  /** Version 3: the envelope it declares for motion nobody asked for (default `SIMULATED_ENVELOPE`); null, none. */
  readonly envelope?: MotionEnvelope | null;
  /** Version 3: the cues its hello says it shows (`SIMULATED_CUES` by default); null, it names none, and is sent every kind. */
  readonly cues?: readonly MotionCueKind[] | null;
  /** Deaf for this long after each connection opens, as a board that resets when its port opens is while it boots. */
  readonly bootMs?: number;
  /** Version 4: the screen it drives, named in its hello (`screen-sim.ts`); it then speaks version 4 unless told a version. */
  readonly display?: DisplayCapabilities;
  /** With a screen: no head and no motors, so its hello names no limits and every goal ends at its limit. */
  readonly screenOnly?: boolean;
  /** With a screen: a simulated person at it, who accepts each card once it is armed and taps it when it lost the owner. */
  readonly touch?: boolean;
  readonly log?: (line: string) => void;
}

/** The simulated head's limits: the reference head the motion test vectors are made for. */
export const SIMULATED_LIMITS: MotionLimits = REFERENCE_MOTION_LIMITS;
/** The version it speaks unless told otherwise: 3, so it shows the agent's cues (`--protocol 2` stands in for an older board). */
const SIMULATED_VERSION = 3;
/** How often the simulated head steps its blending. */
const REALISE_FRAME_MS = 20;
/** The room a version 3 simulated controller gives motion nobody asked for: wider than the owner's cap, so the cap shows. */
const SIMULATED_ENVELOPE: MotionEnvelope = { panDeg: 30, tiltDeg: 15, speedDegS: 60 };
/** The deadman a version 3 simulated controller names: inside `MOTION_V3_MAX_DEADMAN_MS`, as one with wheels must. */
const SIMULATED_DEADMAN_MS = 300;
/** The cues a version 3 simulated head shows, as its hello says: not the mood, which a head with no face cannot. */
const SIMULATED_CUES: readonly MotionCueKind[] = ["lifecycle", "gesture", "attend", "speech"];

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
  const screenOnly = options.display !== undefined && options.screenOnly === true;
  const limits = screenOnly ? MOTION_NO_LIMITS : (options.limits ?? SIMULATED_LIMITS);
  const msPer = options.msPer ?? 5;
  const time = options.time ?? REAL_DEVICE_TIME;
  const log = options.log ?? (() => {});
  const sockets = new Set<Socket>();
  const restarts = new Set<() => void>();
  const speaks = options.version ?? (options.display === undefined ? SIMULATED_VERSION : MOTION_PROTOCOL_VERSION);
  const deadmanMs = speaks >= 3 ? (options.deadmanMs ?? SIMULATED_DEADMAN_MS) : undefined;
  const heartbeatTimeoutMs = deadmanMs ?? options.heartbeatTimeoutMs ?? MOTION_HEARTBEAT_TIMEOUT_MS;
  let frozen = false;
  const pickups = new Set<() => void>();
  const faults = new Set<(fault: MotionFault) => void>();
  /** The scripted pickup (`pickupAfterMs`), counted from the owner's first hello. */
  let scripted: DeviceTimer | undefined;
  const pickupAll = () => {
    for (const pickup of pickups) pickup();
  };
  const feelings = new Set<(event: "tap" | "tilt") => void>();
  const feelAll = (event: "tap" | "tilt") => {
    for (const feel of feelings) feel(event);
  };
  /** The scripted tap and tilt, each once, counted from the owner's first hello as the pickup is. */
  let scriptedFeelings = false;
  const envelope =
    speaks >= 3 && !screenOnly ? (options.envelope === undefined ? SIMULATED_ENVELOPE : (options.envelope ?? undefined)) : undefined;
  const display = speaks >= 4 ? options.display : undefined;
  const helloFrame: ControllerMotionFrame = {
    type: "hello",
    version: speaks,
    ...(screenOnly ? {} : { limits }),
    ...definedOnly({ display, deadmanMs, envelope }),
    // A board with a screen shows every kind of cue (its face has a mood), unless told which.
    ...(speaks >= 3 && options.cues !== null && (options.cues !== undefined || display === undefined)
      ? { cues: [...(options.cues ?? SIMULATED_CUES)] }
      : {}),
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
    let running: { readonly goal: MotionGoal; readonly timer: DeviceTimer } | undefined;
    let silence: DeviceTimer | undefined;
    /** The version it answers in: the one the owner last wrote in, up to its own. */
    let version = MOTION_PROTOCOL_MIN_VERSION;
    let stopOnPickup = true;
    let faceVoice = false;
    let pose = { panDeg: 0, tiltDeg: 0 };
    // Version 3: the head shows the agent's cues as a firmware would (`motion-realise.ts` in `@tavi/contracts`), stepped every
    // `REALISE_FRAME_MS` while no goal moves it, and reports where it is at most `MOTION_TELEMETRY_PER_SECOND` a second.
    let head = initialRealiser();
    let reportedMs = 0;
    let unreported = false;
    const realise = time.setInterval(() => {
      if (version < 3 || running !== undefined || frozen) return;
      head = realiseStep(head, limits, REALISE_FRAME_MS);
      const now = poseOf(head);
      if (Math.abs(now.panDeg - pose.panDeg) >= 0.05 || Math.abs(now.tiltDeg - pose.tiltDeg) >= 0.05) {
        pose = now;
        unreported = true;
      }
      // A change held back by the rate is reported when it allows, so the last pose always reaches the owner.
      if (unreported && time.monotonicMs() - reportedMs >= 1000 / MOTION_TELEMETRY_PER_SECOND) {
        reportedMs = time.monotonicMs();
        unreported = false;
        report();
      }
    }, REALISE_FRAME_MS);
    realise.unref?.();
    /** The head takes the pose a goal left it in, at rest. */
    const settleHead = () => {
      head = realiseRestAt(head, pose);
    };
    const bootedAt = time.monotonicMs() + (options.bootMs ?? 0);
    const send = (frame: ControllerMotionFrame) => {
      seq += 1;
      if (!socket.destroyed && !frozen) socket.write(`${framed(encodeMotionFrame(seq, frame, version))}\n`);
    };
    // Version 4: the board's screen, which keeps the scene as a renderer would; its touches go back on the line.
    const screen: BoardScreen | undefined =
      display === undefined
        ? undefined
        : createBoardScreen({
            capabilities: display,
            log,
            time,
            input: (input) => {
              if (version >= 4) send({ type: "input", input });
            },
            ...(options.touch === undefined ? {} : { touch: options.touch }),
          });
    /** Its pose (and battery), and what happened, on a version 2 line; on a version 3 one, whether it moves, and a fault. */
    const report = (event?: MotionTelemetryEvent, fault?: MotionFault) => {
      if (version < 2) return;
      send({
        type: "telemetry",
        ...pose,
        ...(options.batteryPct === undefined ? {} : { batteryPct: options.batteryPct }),
        ...(event === undefined ? {} : { event }),
        ...(version >= 3 ? { moving: running !== undefined } : {}),
        ...(version >= 3 && fault !== undefined ? { fault } : {}),
      });
    };
    const end = (outcome: MotionOutcome, why?: string) => {
      if (running === undefined) return;
      const { goal, timer } = running;
      running = undefined;
      time.clearTimeout(timer);
      log(`${goalText(goal)}: ${outcome}${why === undefined ? "" : ` (${why})`}`);
      send({ type: "status", goalId: goal.goalId, outcome });
      // Where the head ended: reached when done, else held where it was (the simulation does not go partway).
      if (goal.goal === "look_at" && outcome === "done") pose = { panDeg: goal.panDeg, tiltDeg: goal.tiltDeg };
      settleHead();
      report();
    };
    const heard = () => {
      if (silence !== undefined) time.clearTimeout(silence);
      silence = time.setTimeout(() => end("stopped", `no heartbeat for ${String(heartbeatTimeoutMs)} ms`), heartbeatTimeoutMs);
    };
    const start = (goal: MotionGoal) => {
      end("stopped", "a new goal");
      const { units, pastLimit } = extentOf(goal, limits);
      const blocked = goal.goal === "move" && options.blockAfterCm !== undefined && units > options.blockAfterCm;
      // As long as its extent takes, or (version 3) as long as the owner asked it to take, whichever is longer.
      const takes = Math.max((blocked ? units / 2 : units) * msPer, version >= 3 ? (goal.durationMs ?? 0) : 0);
      log(goalText(goal));
      running = { goal, timer: time.setTimeout(() => end(blocked ? "blocked" : pastLimit ? "limit" : "done"), takes) };
      // Version 3: that it moves now, so the time it stops can be told from its telemetry.
      if (version >= 3) report();
    };
    socket.on(
      "data",
      motionLineReader((line) => {
        // Still booting: what came is lost, as bytes sent to a board in its bootloader are.
        if (time.monotonicMs() < bootedAt || frozen) return;
        heard();
        const decoded = decodeMotionLine(line, OwnerMotionFrameSchema, Math.min(speaks, MOTION_PROTOCOL_VERSION), display?.maxLine);
        if (!decoded.ok) {
          log(`refused a frame (${decoded.error})`);
          send({ type: "error", error: decoded.error, ...(decoded.seq === undefined ? {} : { seq: decoded.seq }) });
          return;
        }
        const { frame } = decoded;
        version = decoded.version;
        screen?.take(frame);
        // The scripted tap and tilt count from the first frame in the version the line agreed, which telemetry needs.
        if (frame.type !== "hello" && !scriptedFeelings) {
          scriptedFeelings = true;
          if (options.tapAfterMs !== undefined) time.setTimeout(() => feelAll("tap"), options.tapAfterMs);
          if (options.tiltAfterMs !== undefined) time.setTimeout(() => feelAll("tilt"), options.tiltAfterMs);
        }
        if (frame.type === "hello") {
          log("the owner said hello");
          if (options.pickupAfterMs !== undefined && scripted === undefined) scripted = time.setTimeout(pickupAll, options.pickupAfterMs);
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
          head = realiseInput(head, frame);
        } else if (frame.type === "speech") {
          // Version 3: the voice's loudness, a chunk at a time; the head sways with it while expressive motion runs.
          log(`speech ${frame.chunkId} ${String(frame.levels.length)} levels (age ${String(frame.ageMs)} ms)`);
          head = realiseInput(head, frame);
        } else if (frame.type === "attend") {
          // Version 3: where the voice came from. With faceVoice on, the head turns to it, within its pan limit;
          // with expressive motion, a little, within its envelope.
          log(`attend ${String(frame.azimuthDeg)}° (weight ${String(frame.weight)})`);
          head = realiseInput(head, frame);
          if (faceVoice && frame.weight > 0 && running === undefined)
            log(`facing the voice at ${String(Math.max(-limits.panDeg, Math.min(limits.panDeg, frame.azimuthDeg)))}°`);
        } else if (frame.type === "reflex") {
          stopOnPickup = frame.stopOnPickup;
          faceVoice = frame.faceVoice;
          const expressive =
            frame.expressive === undefined
              ? ""
              : `, expressive ${frame.expressive ? "on" : "off"}${frame.envelope === undefined ? "" : ` within ±${String(frame.envelope.panDeg)}° pan, ±${String(frame.envelope.tiltDeg)}° tilt, ${String(frame.envelope.speedDegS)}°/s`}`;
          log(`reflexes: faceVoice ${frame.faceVoice ? "on" : "off"}, stopOnPickup ${frame.stopOnPickup ? "on" : "off"}${expressive}`);
          head = realiseInput(head, frame);
          report();
        }
      }, display?.maxLine),
    );
    const restart = () => {
      // What it was doing is forgotten, not reported: a controller that restarted knows of no goal.
      if (running !== undefined) time.clearTimeout(running.timer);
      running = undefined;
      seq = 0;
      version = MOTION_PROTOCOL_MIN_VERSION;
      stopOnPickup = true;
      head = initialRealiser();
      settleHead();
      log("restarted");
      send(helloFrame);
    };
    const pickup = () => {
      log("picked up");
      if (stopOnPickup) end("stopped", "picked up");
      report("pickup");
    };
    const feel = (event: "tap" | "tilt") => {
      log(event === "tap" ? "tapped" : "tipped over");
      report(event);
    };
    const fault = (tripped: MotionFault) => {
      log(`fault: ${tripped}`);
      end("stopped", tripped);
      // Said once, as it trips; the next report, with none, says it cleared.
      report(undefined, tripped);
    };
    restarts.add(restart);
    pickups.add(pickup);
    feelings.add(feel);
    faults.add(fault);
    socket.on("close", () => {
      restarts.delete(restart);
      pickups.delete(pickup);
      feelings.delete(feel);
      faults.delete(fault);
      sockets.delete(socket);
      time.clearInterval(realise);
      screen?.close();
      if (silence !== undefined) time.clearTimeout(silence);
      end("stopped", "the owner went away");
    });
    socket.on("error", () => socket.destroy());
  };

  // Only a socket a stopped controller left behind is removed: anything else at the path is refused. A Windows
  // named pipe leaves nothing behind, and a live one refuses this listen (EADDRINUSE), said as a socket's would be.
  const live = "another controller is listening there";
  const pipe = isPipeEndpoint(options.socketPath);
  if (!pipe) await discardStaleSocket(options.socketPath, live);
  const server: Server = createServer(serve);
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(pipe && error.code === "EADDRINUSE" ? new TaviError("UNAVAILABLE", `${options.socketPath} is in use: ${live}`) : error),
    );
    server.listen(options.socketPath, resolve);
  });
  return {
    socketPath: options.socketPath,
    version: speaks,
    restart: () => {
      for (const restart of restarts) restart();
    },
    pickup: pickupAll,
    felt: feelAll,
    fault: (tripped) => {
      for (const fault of faults) fault(tripped);
    },
    freeze: () => {
      frozen = true;
      log("frozen");
    },
    close: async () => {
      if (scripted !== undefined) time.clearTimeout(scripted);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!pipe) await discardStaleSocket(options.socketPath);
    },
  };
}

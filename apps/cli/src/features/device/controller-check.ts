import {
  type ControllerMotionFrame,
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_HEARTBEAT_TIMEOUT_MS,
  MOTION_HELLO_RESEND_MS,
  MOTION_MAX_LINE,
  MOTION_PROTOCOL_MIN_VERSION,
  MOTION_PROTOCOL_VERSION,
  MOTION_V3_MAX_DEADMAN_MS,
  type MotionEnvelope,
  type MotionGoal,
  type MotionLimits,
  type MotionOutcome,
  motionBeatMs,
  type OwnerMotionFrame,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { type MotionLine, openMotionLine } from "./motion.js";

/**
 * `tavi device check-controller`: a firmware's conformance, measured on the
 * board itself. It speaks the line directly, as the owner does, and times
 * what the owner relies on: the handshake, a beat's round trip (version 3),
 * how long a `stop` takes to be answered, that garbage and an oversized line
 * are refused without harm, that a new goal replaces one under way, and the
 * deadman: how long after the owner falls silent the motors stop. With
 * `reboot`, it asks for the board to be reset mid-goal and checks the goal
 * is not reported after it. It moves the head slowly, within the limits
 * the controller declares; a board with no head is turned, or driven a
 * little, instead.
 */
export interface ControllerCheck {
  readonly name: ControllerCheckName;
  /** Passed, failed, or could not be told (`skipped`, with why). */
  readonly result: "pass" | "fail" | "skipped";
  /** What was measured, in a sentence. */
  readonly detail: string;
  /** The measurement, in ms, when there is one. */
  readonly ms?: number;
}

export const CONTROLLER_CHECKS = ["handshake", "beat", "stop", "garbage", "retarget", "deadman", "reboot"] as const;
export type ControllerCheckName = (typeof CONTROLLER_CHECKS)[number];

export interface ControllerReport {
  readonly path: string;
  /** What the controller said of itself in its hello; absent when it never answered. */
  readonly controller?: {
    readonly version: number;
    readonly limits: MotionLimits;
    readonly deadmanMs?: number;
    readonly envelope?: MotionEnvelope;
    readonly cues?: readonly string[];
  };
  readonly checks: readonly ControllerCheck[];
  /** Every check passed or was skipped. */
  readonly ok: boolean;
}

export interface ControllerCheckOptions {
  readonly baud?: number;
  /** Asks for a reset mid-goal and waits this long for it; without it the reboot check is skipped. */
  readonly rebootWithinMs?: number;
  /** Said as the check runs: what it is doing, and what to do (press reset). */
  readonly say?: (line: string) => void;
  /** How long one answer is waited for. */
  readonly answerMs?: number;
  /** A stop answered later than this fails (default `STOP_ANSWER_TARGET_MS`). */
  readonly stopTargetMs?: number;
  /** How far from its deadman a board may stop and pass (default `DEADMAN_SLACK_MS`). */
  readonly deadmanSlackMs?: number;
}

/** How long the handshake is tried for, as the owner tries it: a board that resets as its port opens has booted by then. */
const HANDSHAKE_MS = 3_000;
const DEFAULT_ANSWER_MS = 2_000;
/** How many stops and beats are timed: the slowest is reported, and the middle one. */
const SAMPLES = 5;
/** A stop answered later than this fails: on native USB it is expected within a few milliseconds. */
export const STOP_ANSWER_TARGET_MS = 50;
/** How far from the deadman it names a board may stop and still pass: the line and the timers have some slack. */
export const DEADMAN_SLACK_MS = 50;
/** How slowly a timed goal is asked to move (version 3), so it is still under way when the check needs it to be. */
const SLOW_GOAL_MS = 3_000;
/** How often a line that closed (a native-USB board resetting) is opened again while a reboot is waited for. */
const REOPEN_EVERY_MS = 200;
/** How long the last `stop` is given to be written, and then to leave the port, before the line closes. */
const FINAL_STOP_MS = 500;
const DRAIN_MS = 100;

interface Session {
  line: MotionLine;
  /** The line closed under the check: every wait ends at once. */
  closed: boolean;
  version: number;
  seq: number;
  /** Each frame the controller sent, as it came, with when (`performance.now()`). */
  readonly heard: { readonly frame: ControllerMotionFrame; readonly atMs: number }[];
  readonly waiters: Set<() => void>;
}

function send(session: Session, frame: OwnerMotionFrame, version = session.version): boolean {
  session.seq += 1;
  return session.line.write(`${encodeMotionFrame(session.seq, frame, version)}\n`);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Writes `text`, again every few milliseconds while the line is busy, for up to `withinMs`: whether it was taken. */
async function writeSurely(session: Session, text: string, withinMs: number): Promise<boolean> {
  const until = performance.now() + withinMs;
  while (!session.closed) {
    if (session.line.write(text)) return true;
    if (performance.now() >= until) return false;
    await sleep(5);
  }
  return false;
}

/** The next frame `matches` takes, heard from now, or undefined after `withinMs` or once the line closed. */
async function next<Frame extends ControllerMotionFrame>(
  session: Session,
  matches: (frame: ControllerMotionFrame) => frame is Frame,
  withinMs: number,
  from = session.heard.length,
): Promise<{ readonly frame: Frame; readonly atMs: number } | undefined> {
  const deadline = performance.now() + withinMs;
  for (;;) {
    for (let index = from; index < session.heard.length; index += 1) {
      const heard = session.heard[index];
      if (heard !== undefined && matches(heard.frame)) return heard as { readonly frame: Frame; readonly atMs: number };
    }
    from = session.heard.length;
    const left = deadline - performance.now();
    if (left <= 0 || session.closed) return undefined;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        session.waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, left);
      session.waiters.add(wake);
    });
  }
}

const wakeAll = (session: Session) => {
  for (const wake of [...session.waiters]) wake();
};

const isHello = (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "hello" }> => frame.type === "hello";
const statusOf =
  (goalId: string) =>
  (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "status" }> =>
    frame.type === "status" && frame.goalId === goalId;

const isStill = (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "telemetry" }> =>
  frame.type === "telemetry" && frame.moving === false;

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const round = (ms: number) => Math.round(ms * 10) / 10;

/**
 * A goal that is still under way when the check needs it: the head (pan, else tilt) if it has one, else a turn, else
 * a short drive, within the controller's limits; on version 3 asked to take `slowMs`. Undefined: it can move nothing.
 */
function slowGoal(limits: MotionLimits, version: number, slowMs: number, goalId: string, sign = 1): MotionGoal | undefined {
  const duration = version >= 3 ? { durationMs: slowMs } : {};
  if (limits.panDeg > 0) return { goal: "look_at", goalId, panDeg: sign * limits.panDeg, tiltDeg: 0, ...duration };
  if (limits.tiltDeg > 0) return { goal: "look_at", goalId, panDeg: 0, tiltDeg: sign * limits.tiltDeg, ...duration };
  if (limits.turnDeg > 0) return { goal: "turn", goalId, degrees: sign * Math.min(90, limits.turnDeg), ...duration };
  if (limits.moveCm > 0) return { goal: "move", goalId, distanceCm: sign * Math.min(20, limits.moveCm), ...duration };
  return undefined;
}

/** Back to the centre, quickly, between checks; its outcome is not checked. Only a head has a centre to go back to. */
async function centre(session: Session, limits: MotionLimits, answerMs: number, id: string): Promise<void> {
  if (limits.panDeg <= 0 && limits.tiltDeg <= 0) return;
  send(session, { type: "goal", goal: { goal: "look_at", goalId: id, panDeg: 0, tiltDeg: 0 } });
  await next(session, statusOf(id), answerMs);
}

/** The line at `path`, open, or a refusal the person can act on (a wrong path, a port they may not open). */
async function openLine(path: string, baud: number | undefined): Promise<MotionLine> {
  try {
    return await openMotionLine(path, baud);
  } catch (error) {
    throw new TaviError("UNAVAILABLE", `the controller at ${path} cannot be opened: ${errorMessage(error)}`);
  }
}

export async function checkController(path: string, options: ControllerCheckOptions = {}): Promise<ControllerReport> {
  const say = options.say ?? (() => {});
  const answerMs = options.answerMs ?? DEFAULT_ANSWER_MS;
  const stopTargetMs = options.stopTargetMs ?? STOP_ANSWER_TARGET_MS;
  const slackMs = options.deadmanSlackMs ?? DEADMAN_SLACK_MS;
  const checks: ControllerCheck[] = [];
  const session: Session = {
    line: await openLine(path, options.baud),
    closed: false,
    version: MOTION_PROTOCOL_MIN_VERSION,
    seq: 0,
    heard: [],
    waiters: new Set(),
  };
  const listen = (line: MotionLine) => {
    line.onClose(() => {
      if (session.line !== line) return;
      session.closed = true;
      wakeAll(session);
    });
    line.onLine((text) => {
      if (session.line !== line) return;
      const decoded = decodeMotionLine(text, ControllerMotionFrameSchema, MOTION_PROTOCOL_VERSION);
      if (!decoded.ok) return;
      session.heard.push({ frame: decoded.frame, atMs: performance.now() });
      wakeAll(session);
    });
  };
  listen(session.line);
  /** Hello in version 1, as every controller reads it, again every 250 ms until it is answered or `withinMs` passes. */
  const handshake = async (withinMs: number) => {
    const from = performance.now();
    while (!session.closed && performance.now() - from < withinMs) {
      send(session, { type: "hello" }, MOTION_PROTOCOL_MIN_VERSION);
      const hello = await next(session, isHello, MOTION_HELLO_RESEND_MS);
      if (hello !== undefined) return hello;
    }
    return undefined;
  };
  let beats: ReturnType<typeof setInterval> | undefined;
  const report = (controller?: ControllerReport["controller"]): ControllerReport => ({
    path,
    ...(controller === undefined ? {} : { controller }),
    checks,
    ok: checks.every((check) => check.result !== "fail"),
  });
  try {
    // 1. The handshake.
    say("saying hello");
    const helloFrom = performance.now();
    const hello = (await handshake(HANDSHAKE_MS))?.frame;
    if (hello === undefined) {
      checks.push({
        name: "handshake",
        result: "fail",
        detail: session.closed ? "the line closed before it said hello" : `no hello answered within ${String(HANDSHAKE_MS)} ms`,
      });
      return report();
    }
    const helloMs = round(performance.now() - helloFrom);
    session.version = Math.min(hello.version, MOTION_PROTOCOL_VERSION);
    const { limits, deadmanMs } = hello;
    const wheels = limits.turnDeg > 0 || limits.moveCm > 0;
    const controller = {
      version: hello.version,
      limits,
      ...(deadmanMs === undefined ? {} : { deadmanMs }),
      ...(hello.envelope === undefined ? {} : { envelope: hello.envelope }),
      ...(hello.cues === undefined ? {} : { cues: hello.cues }),
    };
    // What the board keeps, and so what every wait is scaled by: its own deadman, or the one-second one before version 3.
    const kept = session.version >= 3 && deadmanMs !== undefined ? deadmanMs : MOTION_HEARTBEAT_TIMEOUT_MS;
    const beatMs = motionBeatMs(session.version >= 3 ? deadmanMs : undefined);
    const slowMs = Math.max(SLOW_GOAL_MS, kept * 3);
    const deadmanTooLong = session.version >= 3 && wheels && (deadmanMs === undefined || deadmanMs > MOTION_V3_MAX_DEADMAN_MS);
    checks.push({
      name: "handshake",
      result: deadmanTooLong ? "fail" : "pass",
      detail: deadmanTooLong
        ? `version ${String(hello.version)}, but its wheels can move and its deadman is ${deadmanMs === undefined ? "not named" : `${String(deadmanMs)} ms`}: at most ${String(MOTION_V3_MAX_DEADMAN_MS)} ms`
        : `version ${String(hello.version)} (speaking ${String(session.version)}), answered in ${String(helloMs)} ms`,
      ms: helloMs,
    });
    /** The line closed under a check: it fails, and nothing after it can be told. */
    const lost = (name: ControllerCheckName) => {
      checks.push({ name, result: "fail", detail: "the line closed during this check" });
      return report(controller);
    };

    // The owner's beat, numbered on a version 3 line, kept from now on except while the deadman is timed.
    let beatNumber = 0;
    const beatsSent = new Map<number, number>();
    const beat = () => {
      if (session.version >= 3) {
        beatNumber += 1;
        beatsSent.set(beatNumber, performance.now());
        send(session, { type: "beat", n: beatNumber });
      } else send(session, { type: "beat" });
    };
    const startBeats = () => {
      beat();
      beats = setInterval(beat, beatMs);
    };
    startBeats();

    // 2. A beat's round trip (version 3 answers each with its number).
    if (session.version < 3) checks.push({ name: "beat", result: "skipped", detail: "a controller older than version 3 answers no beat" });
    else {
      const from = session.heard.length;
      const waitMs = beatMs * (SAMPLES + 1) + answerMs;
      const answered = await next(
        session,
        (frame): frame is Extract<ControllerMotionFrame, { type: "beat" }> =>
          frame.type === "beat" && session.heard.filter((heard, index) => index >= from && heard.frame.type === "beat").length >= SAMPLES,
        waitMs,
        from,
      );
      if (session.closed) return lost("beat");
      const trips = session.heard
        .slice(from)
        .flatMap(({ frame, atMs }) => (frame.type === "beat" && beatsSent.has(frame.n) ? [atMs - (beatsSent.get(frame.n) as number)] : []));
      checks.push(
        answered === undefined || trips.length === 0
          ? { name: "beat", result: "fail", detail: `fewer than ${String(SAMPLES)} beats answered in ${String(waitMs)} ms` }
          : {
              name: "beat",
              result: "pass",
              detail: `round trip ${String(round(median(trips)))} ms (slowest ${String(round(Math.max(...trips)))} ms) over ${String(trips.length)} beats`,
              ms: round(median(trips)),
            },
      );
    }

    const movable = slowGoal(limits, session.version, slowMs, "probe") !== undefined;
    const nothingToMove = (name: ControllerCheckName) =>
      checks.push({ name, result: "skipped", detail: "its limits let it move nothing: no pan, tilt, turn or move" });

    // 3. A stop's round trip: a slow goal, stopped at once, timed to its `stopped`.
    if (!movable) nothingToMove("stop");
    else {
      say("timing a stop");
      const stops: number[] = [];
      let stopFailure: string | undefined;
      for (let sample = 0; sample < SAMPLES && stopFailure === undefined; sample += 1) {
        const goalId = `check-stop-${String(sample)}`;
        send(session, { type: "goal", goal: slowGoal(limits, session.version, slowMs, goalId, sample % 2 === 0 ? 1 : -1) as MotionGoal });
        await sleep(50);
        const from = session.heard.length;
        const sentAt = performance.now();
        send(session, { type: "stop" });
        const ended = await next(session, statusOf(goalId), answerMs, from);
        if (session.closed) return lost("stop");
        if (ended === undefined) stopFailure = `goal ${goalId} was not answered within ${String(answerMs)} ms of its stop`;
        else if (ended.frame.outcome !== "stopped") stopFailure = `goal ${goalId} ended ${ended.frame.outcome}, not stopped`;
        else stops.push(ended.atMs - sentAt);
      }
      await centre(session, limits, answerMs, "check-centre-1");
      const slowestStop = stops.length === 0 ? 0 : Math.max(...stops);
      checks.push(
        stopFailure !== undefined
          ? { name: "stop", result: "fail", detail: stopFailure }
          : {
              name: "stop",
              result: slowestStop <= stopTargetMs ? "pass" : "fail",
              detail: `answered in ${String(round(median(stops)))} ms (slowest ${String(round(slowestStop))} ms, at most ${String(stopTargetMs)} ms)`,
              ms: round(median(stops)),
            },
      );
    }

    // 4. Garbage: a frame whose checksum fails is refused, a line too long is dropped, and the line still works.
    say("sending garbage");
    const garbageFrom = session.heard.length;
    session.seq += 1;
    const good = encodeMotionFrame(session.seq, { type: "stop" }, session.version);
    const sent = [
      await writeSurely(session, `${good.slice(0, -4)}${good.endsWith("0000") ? "FFFF" : "0000"}\n`, answerMs),
      await writeSurely(session, `${"x".repeat(MOTION_MAX_LINE * 2)}\n`, answerMs),
      await writeSurely(session, "\u0000ÿ not a frame\r\n", answerMs),
    ];
    const refused = await next(
      session,
      (frame): frame is Extract<ControllerMotionFrame, { type: "error" }> => frame.type === "error" && frame.error === "checksum",
      answerMs,
      garbageFrom,
    );
    const afterId = "check-after-garbage";
    send(session, { type: "goal", goal: { goal: "look_at", goalId: afterId, panDeg: 0, tiltDeg: 0 } });
    const after = await next(session, statusOf(afterId), answerMs, garbageFrom);
    if (session.closed) return lost("garbage");
    const rebooted = session.heard.slice(garbageFrom).some(({ frame }) => frame.type === "hello");
    checks.push(
      sent.includes(false)
        ? { name: "garbage", result: "fail", detail: "the line was too busy to take the garbage: nothing was tested" }
        : refused === undefined
          ? { name: "garbage", result: "fail", detail: "a frame whose checksum failed was not refused (error checksum)" }
          : after === undefined || rebooted
            ? { name: "garbage", result: "fail", detail: rebooted ? "it restarted on garbage" : "it answered no goal after the garbage" }
            : { name: "garbage", result: "pass", detail: "refused a bad checksum, dropped a line too long, and still answers" },
    );

    // 5. A new goal replaces the one under way: the first ends stopped, the second ends on its own.
    if (!movable) nothingToMove("retarget");
    else {
      say("retargeting mid-move");
      const firstId = "check-retarget-1";
      const secondId = "check-retarget-2";
      const retargetFrom = session.heard.length;
      send(session, { type: "goal", goal: slowGoal(limits, session.version, slowMs, firstId, 1) as MotionGoal });
      await sleep(100);
      // Back toward the start, at its own speed: it ends on its own.
      const back = slowGoal(limits, 1, slowMs, secondId, -1) as MotionGoal;
      send(session, { type: "goal", goal: back.goal === "look_at" ? { ...back, panDeg: 0, tiltDeg: 0 } : back });
      const first = await next(session, statusOf(firstId), answerMs, retargetFrom);
      const second = await next(session, statusOf(secondId), answerMs + slowMs, retargetFrom);
      if (session.closed) return lost("retarget");
      const ended = (outcome: MotionOutcome | undefined) => outcome === "done" || outcome === "limit";
      checks.push(
        first?.frame.outcome === "stopped" && ended(second?.frame.outcome)
          ? { name: "retarget", result: "pass", detail: "the first goal ended stopped and the second was carried out" }
          : {
              name: "retarget",
              result: "fail",
              detail: `the first goal ended ${first?.frame.outcome ?? "unanswered"} (expected stopped), the second ${second?.frame.outcome ?? "unanswered"}`,
            },
      );
    }

    // 6. The deadman: a slow goal, then silence, timed from the last frame sent to when its motors stopped: its
    // telemetry's `moving` when it reports one (version 3), else the goal's `stopped`.
    if (!movable) nothingToMove("deadman");
    else {
      say("timing the deadman: the owner falls silent");
      const deadmanId = "check-deadman";
      clearInterval(beats);
      beats = undefined;
      send(session, { type: "goal", goal: slowGoal(limits, session.version, slowMs, deadmanId, -1) as MotionGoal });
      const silentFrom = performance.now();
      const silentIndex = session.heard.length;
      const found = await next(session, statusOf(deadmanId), kept + answerMs);
      if (session.closed) return lost("deadman");
      // Its motors stopped as its telemetry first says nothing moves after it said they did: a report of standing
      // still from before the goal began would time nothing.
      const began = session.heard.findIndex(
        ({ frame }, index) => index >= silentIndex && frame.type === "telemetry" && frame.moving === true,
      );
      const reportsMoving = began >= 0;
      const still = found === undefined || !reportsMoving ? undefined : await next(session, isStill, answerMs, began + 1);
      // Timed from the motors stopping when the board says so, else from its status.
      const stopped = found === undefined ? undefined : { frame: found.frame, atMs: Math.min(found.atMs, still?.atMs ?? found.atMs) };
      if (stopped === undefined)
        checks.push({
          name: "deadman",
          result: "fail",
          detail: `the goal went on ${String(kept + answerMs)} ms after the owner fell silent`,
        });
      else if (stopped.frame.outcome !== "stopped") {
        const ranMs = round(stopped.atMs - silentFrom);
        // Ended on its own: after the deadman had passed, the motors ran on; before it, nothing could be timed.
        checks.push(
          ranMs > kept + slackMs
            ? {
                name: "deadman",
                result: "fail",
                detail: `the goal ran on and ended ${stopped.frame.outcome} ${String(ranMs)} ms after the owner fell silent (it keeps ${String(kept)} ms)`,
                ms: ranMs,
              }
            : {
                name: "deadman",
                result: "skipped",
                detail: `the goal ended ${stopped.frame.outcome} before the deadman could be timed: a slower goal is needed`,
              },
        );
      } else {
        const tookMs = round(stopped.atMs - silentFrom);
        const within = Math.abs(tookMs - kept) <= slackMs;
        checks.push({
          name: "deadman",
          result: within ? "pass" : "fail",
          detail: `stopped ${String(tookMs)} ms after the owner fell silent${reportsMoving ? ", by its telemetry" : ""} (it keeps ${String(kept)} ms${within ? "" : `: more than ${String(slackMs)} ms ${tookMs < kept ? "sooner" : "later"}`})`,
          ms: tookMs,
        });
      }
      startBeats();
      await centre(session, limits, answerMs, "check-centre-2");
    }

    // 7. A reboot mid-goal, when asked: it says hello again, and never reports the goal it forgot.
    if (options.rebootWithinMs === undefined) checks.push({ name: "reboot", result: "skipped", detail: "not asked for (--reboot)" });
    else if (!movable) nothingToMove("reboot");
    else {
      const rebootId = "check-reboot";
      const rebootFrom = session.heard.length;
      send(session, { type: "goal", goal: slowGoal(limits, session.version, slowMs, rebootId, 1) as MotionGoal });
      say(`press the board's reset button now (waiting ${String(options.rebootWithinMs / 1000)} s)`);
      const until = performance.now() + options.rebootWithinMs;
      let again = await next(session, isHello, options.rebootWithinMs, rebootFrom);
      // A native-USB board drops its port as it resets: open it again, and say hello, until it answers or time is up.
      while (again === undefined && session.closed && performance.now() < until) {
        await sleep(REOPEN_EVERY_MS);
        const reopened = await openMotionLine(path, options.baud).catch(() => undefined);
        if (reopened === undefined) continue;
        session.line = reopened;
        session.closed = false;
        listen(reopened);
        const answered = await handshake(Math.max(0, until - performance.now()));
        if (answered !== undefined) again = answered;
      }
      if (again === undefined)
        checks.push({
          name: "reboot",
          result: "fail",
          detail: `no hello within ${String(options.rebootWithinMs)} ms: it did not restart, or said nothing after`,
        });
      else {
        const hello = again;
        await sleep(slowMs);
        const reportedAfter = session.heard
          .slice(rebootFrom)
          .some(({ frame, atMs }) => frame.type === "status" && frame.goalId === rebootId && atMs > hello.atMs);
        checks.push(
          reportedAfter
            ? { name: "reboot", result: "fail", detail: "after restarting it reported the goal it had forgotten" }
            : { name: "reboot", result: "pass", detail: "it said hello again, and reported nothing of the goal it forgot" },
        );
      }
    }
    return report(controller);
  } finally {
    if (beats !== undefined) clearInterval(beats);
    // Stopped before the line closes, so nothing the check began goes on: written until the line takes it, then
    // given a moment to leave the port.
    session.seq += 1;
    if (await writeSurely(session, `${encodeMotionFrame(session.seq, { type: "stop" }, session.version)}\n`, FINAL_STOP_MS))
      await sleep(DRAIN_MS);
    session.line.destroy();
  }
}

/** The report as `tavi device check-controller` prints it: one line a check, then the verdict. */
export function controllerReportText(report: ControllerReport): string {
  const lines = [`Controller at ${report.path}`];
  if (report.controller !== undefined) {
    const { version, limits, deadmanMs, envelope } = report.controller;
    lines.push(
      `  version ${String(version)}; limits pan ±${String(limits.panDeg)}°, tilt ±${String(limits.tiltDeg)}°, turn ±${String(limits.turnDeg)}°, move ±${String(limits.moveCm)} cm` +
        (deadmanMs === undefined ? "" : `; deadman ${String(deadmanMs)} ms`) +
        (envelope === undefined
          ? ""
          : `; envelope ±${String(envelope.panDeg)}° pan, ±${String(envelope.tiltDeg)}° tilt, ${String(envelope.speedDegS)}°/s`),
    );
  }
  for (const check of report.checks)
    lines.push(`  ${check.result === "pass" ? "ok  " : check.result === "fail" ? "FAIL" : "skip"} ${check.name}: ${check.detail}`);
  lines.push(report.ok ? "It conforms." : "It does not conform: see FAIL above.");
  return lines.join("\n");
}

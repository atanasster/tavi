import {
  type ControllerMotionFrame,
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_HELLO_RESEND_MS,
  MOTION_PROTOCOL_MIN_VERSION,
  MOTION_PROTOCOL_VERSION,
  type OwnerMotionFrame,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { sleep } from "@tavi/node-kit";

import { type MotionLine, openMotionLine } from "./motion.js";

/**
 * The runner `tavi device check-controller` and `tavi device check-display` share: a line opened as the owner opens
 * it, each frame the board sends kept with when it came, the owner's frames numbered and sent, the hello said again
 * until it is answered, and a wait for the next frame of a kind.
 */

/** One result of a conformance check: passed, failed, or could not be told (`skipped`, with why). */
export interface LineCheck<Name extends string> {
  readonly name: Name;
  readonly result: "pass" | "fail" | "skipped";
  /** What was measured, in a sentence. */
  readonly detail: string;
  /** The measurement, in ms, when there is one. */
  readonly ms?: number;
}

export interface CheckSession {
  line: MotionLine;
  /** The line closed under the check: every wait ends at once. */
  closed: boolean;
  version: number;
  seq: number;
  /** Each frame the board sent, as it came, with when (`performance.now()`). */
  readonly heard: { readonly frame: ControllerMotionFrame; readonly atMs: number }[];
  readonly waiters: Set<() => void>;
}

export function send(session: CheckSession, frame: OwnerMotionFrame, version = session.version): boolean {
  session.seq += 1;
  return session.line.write(`${encodeMotionFrame(session.seq, frame, version)}\n`);
}

/** Writes `text`, again every few milliseconds while the line is busy, for up to `withinMs`: whether it was taken. */
export async function writeSurely(session: CheckSession, text: string, withinMs: number): Promise<boolean> {
  const until = performance.now() + withinMs;
  while (!session.closed) {
    if (session.line.write(text)) return true;
    if (performance.now() >= until) return false;
    await sleep(5);
  }
  return false;
}

/** The next frame `matches` takes, heard from now, or undefined after `withinMs` or once the line closed. */
export async function next<Frame extends ControllerMotionFrame>(
  session: CheckSession,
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

const wakeAll = (session: CheckSession) => {
  for (const wake of [...session.waiters]) wake();
};

export const isHello = (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "hello" }> => frame.type === "hello";

export const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
export const round = (ms: number) => Math.round(ms * 10) / 10;

/** The line at `path`, open, or a refusal the person can act on (a wrong path, a port they may not open). */
export async function openCheckLine(path: string, baud: number | undefined, what: string): Promise<MotionLine> {
  try {
    return await openMotionLine(path, baud);
  } catch (error) {
    throw new TaviError("UNAVAILABLE", `${what} at ${path} cannot be opened: ${errorMessage(error)}`);
  }
}

/**
 * A session on the line at `path`: `listen` keeps what a line (this one, or one opened again) hears, and `handshake`
 * says hello in version 1, as every board reads it, again every 250 ms until it is answered or `withinMs` passes.
 */
export async function openCheckSession(path: string, baud: number | undefined, what: string) {
  const session: CheckSession = {
    line: await openCheckLine(path, baud, what),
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
  const handshake = async (withinMs: number) => {
    const from = performance.now();
    while (!session.closed && performance.now() - from < withinMs) {
      send(session, { type: "hello" }, MOTION_PROTOCOL_MIN_VERSION);
      const hello = await next(session, isHello, MOTION_HELLO_RESEND_MS);
      if (hello !== undefined) return hello;
    }
    return undefined;
  };
  /** The board's hello and how long it took, or why there was none, in a sentence. */
  const greet = async (withinMs: number) => {
    const from = performance.now();
    const hello = (await handshake(withinMs))?.frame;
    if (hello === undefined)
      return {
        missed: session.closed ? "the line closed before it said hello" : `no hello answered within ${String(withinMs)} ms`,
      } as const;
    return { hello, ms: round(performance.now() - from) } as const;
  };
  return { session, listen, handshake, greet };
}

/** A report's checks as the commands print them: one line a check. */
export function checkLines(checks: readonly LineCheck<string>[]): string[] {
  return checks.map(
    (check) => `  ${check.result === "pass" ? "ok  " : check.result === "fail" ? "FAIL" : "skip"} ${check.name}: ${check.detail}`,
  );
}

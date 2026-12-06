/**
 * The time a device's features read and wait on: the wall clock, a monotonic one, and timers. Every device feature takes
 * one in place of the globals, with the real one by default, so a test can drive them from outside. They pace real
 * links and real sound, so they keep real time when an owner's clock is stepped (`OWNER_TIME`).
 */

import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A timer's handle, as `setTimeout` and `setInterval` give it; `unref` lets the process exit while it waits. */
export interface DeviceTimer {
  unref?(): unknown;
}

export interface DeviceTime {
  /** Milliseconds since the epoch, as `Date.now()`. */
  now(): number;
  /** A clock that only moves forward, in milliseconds, as `performance.now()`. */
  monotonicMs(): number;
  setTimeout(run: () => void, ms: number): DeviceTimer;
  clearTimeout(timer: DeviceTimer | undefined): void;
  setInterval(run: () => void, ms: number): DeviceTimer;
  clearInterval(timer: DeviceTimer | undefined): void;
}

/** The real time: the process's own clocks and timers. */
export const REAL_DEVICE_TIME: DeviceTime = {
  now: () => Date.now(),
  monotonicMs: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout> | undefined),
  setInterval: (run, ms) => setInterval(run, ms),
  clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval> | undefined),
};

/** The owner's time as a test may step it: the real clocks moved by an offset; its timers stay the real ones. */
export interface SteppableDeviceTime extends DeviceTime {
  /** Sets the wall clock to `atMs`. The monotonic clock moves forward by as much, and never back. */
  set(atMs: number): void;
  /** Moves both clocks forward by `ms`. */
  advance(ms: number): void;
  /** How far the wall clock is from the real one, in milliseconds: 0 until it is stepped. */
  offsetMs(): number;
  /** Back to the real time, as at start. */
  reset(): void;
  /** `listener` is called after each step, so what waits on the wall clock can plan again; answers the stop. */
  onStep(listener: () => void): () => void;
}

/** A time that reads `real`, moved by however far it was stepped. Timers wait in real time: stepping fires none of them. */
export function steppableDeviceTime(real: DeviceTime = REAL_DEVICE_TIME): SteppableDeviceTime {
  let wall = 0;
  let monotonic = 0;
  const listeners = new Set<() => void>();
  const stepped = () => {
    for (const listener of [...listeners]) listener();
  };
  const forward = (ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`the clock only moves forward: ${String(ms)} ms`);
    wall += ms;
    monotonic += ms;
    stepped();
  };
  return {
    ...real,
    now: () => real.now() + wall,
    monotonicMs: () => real.monotonicMs() + monotonic,
    set: (atMs) => {
      if (!Number.isFinite(atMs)) throw new RangeError("the clock needs a time");
      const moved = atMs - (real.now() + wall);
      wall += moved;
      // A day set back keeps counting forward: debounce and caps are measured on this clock.
      if (moved > 0) monotonic += moved;
      stepped();
    },
    advance: forward,
    offsetMs: () => wall,
    reset: () => {
      const was = wall;
      wall = 0;
      monotonic = 0;
      if (was !== 0) stepped();
    },
    onStep: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * The time the owner reasons about the day with: the real one until an owner started with `--simulate` steps it
 * (`device clock`). One a process, as the owner is: the runtime's clock reads it, and so do the sensors' monotonic
 * clock, so the prompt's local time, quiet hours, debounce, caps and relearning follow the same stepped clock. The
 * device features' links and speech keep `REAL_DEVICE_TIME`: a step must not look like a controller gone silent.
 */
export const OWNER_TIME: SteppableDeviceTime = steppableDeviceTime();

/** Where a stepped owner keeps how far its clock was moved, so `tavi sensor review` stamps a reset in the same time. */
export const SIMULATED_CLOCK_FILE = "simulated-clock.json";

/** How far `directory`'s owner last stepped its clock, in milliseconds, or undefined when it was never stepped. */
export function readSimulatedClock(directory: string): number | undefined {
  try {
    const stored = JSON.parse(readFileSync(join(directory, SIMULATED_CLOCK_FILE), "utf8")) as { offsetMs?: unknown };
    return typeof stored.offsetMs === "number" && Number.isFinite(stored.offsetMs) ? stored.offsetMs : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps how far the clock was stepped, written whole: a reader sees the old offset or the new one. */
export function writeSimulatedClock(directory: string, offsetMs: number): void {
  const path = join(directory, SIMULATED_CLOCK_FILE);
  const temporary = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ offsetMs })}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

/** An owner started without `--simulate` reads real time, and so does the folder's `sensor review` from then on. */
export function removeSimulatedClock(directory: string): void {
  rmSync(join(directory, SIMULATED_CLOCK_FILE), { force: true });
}

/** The time `directory`'s device reads now: real, moved by however far its owner's clock was stepped. */
export function deviceNow(directory: string, realNow: () => number = Date.now): Date {
  return new Date(realNow() + (readSimulatedClock(directory) ?? 0));
}

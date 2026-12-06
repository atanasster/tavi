/**
 * The time a device's features read and wait on: the wall clock, a monotonic one, and timers. Every device feature takes
 * one in place of the globals, with the real one by default, so a test, or a later scaled or stepped clock, can drive
 * them all from outside. Nothing here changes behaviour.
 */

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

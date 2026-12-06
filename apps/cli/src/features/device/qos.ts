import { freemem, totalmem } from "node:os";

import type { DeviceQosLevel, DeviceQosReason } from "@tavi/contracts";

import { parseThrottled, readThrottledFile } from "../doctor/board.js";
import { type DeviceTime, type DeviceTimer, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * How hard a device's board is pressed, as its owner tells the sidecar (`device.qos` on its watch subscription): from
 * whether the CPU is throttled or capped now (a Raspberry Pi firmware's `get_throttled`, read from sysfs, never by
 * running a tool) and how much memory is available. Pressed harder at once; eased only after two readings in a row
 * say so, so a level does not flap.
 */

/** How often the board is read. */
export const DEVICE_QOS_INTERVAL_MS = 30_000;
/** Below this share of memory available, the sidecar is asked to conserve. */
const QOS_CONSERVE_AVAILABLE = 0.15;
/** Below this share, or throttled with less than `QOS_CONSERVE_AVAILABLE`, only the wake word and safety are kept. */
const QOS_MINIMAL_AVAILABLE = 0.05;
/** Readings in a row that must say "less" before the level eases. */
const EASE_AFTER_READINGS = 2;

export interface QosReading {
  /** The share of memory available, 0 to 1. */
  readonly availableRatio: number;
  /** Whether the CPU is throttled, capped or at its soft temperature limit now. */
  readonly throttled: boolean;
}

export interface QosState {
  readonly level: DeviceQosLevel;
  readonly reasons: readonly DeviceQosReason[];
}

const RANK: Readonly<Record<DeviceQosLevel, number>> = { normal: 0, conserve: 1, minimal: 2 };

/** The level one reading calls for, and why. */
export function qosLevelOf(reading: QosReading): QosState {
  const short = reading.availableRatio < QOS_CONSERVE_AVAILABLE;
  const reasons: DeviceQosReason[] = [...(reading.throttled ? (["throttled"] as const) : []), ...(short ? (["memory"] as const) : [])];
  if (reading.availableRatio < QOS_MINIMAL_AVAILABLE || (reading.throttled && short)) return { level: "minimal", reasons };
  return { level: reasons.length > 0 ? "conserve" : "normal", reasons };
}

/**
 * A reading that calls for each level, as a test forces it (`device simulate`): the reasons are the ones a board
 * pressed that hard gives.
 */
export const SIMULATED_QOS_READINGS: Readonly<Record<DeviceQosLevel, QosReading>> = {
  normal: { availableRatio: 1, throttled: false },
  conserve: { availableRatio: 1, throttled: true },
  minimal: { availableRatio: 0.01, throttled: true },
};

/** The owners started with `--simulate` (or `TAVI_SIMULATE=1`) under the device profile: `tavi doctor` says so. */
export const simulatingOwners = new WeakSet<object>();

/** Sends the sidecar the level; false when it could not be sent. */
export type QosSend = (state: QosState) => boolean;

export interface DeviceQos {
  /** The level the sidecar was last told, or would be. */
  readonly current: QosState;
  /**
   * The sidecar that listens, by its subscription; `undefined` when it stops. It starts at `normal`, so it is told the
   * level at once only when the board is pressed.
   */
  attach(send: QosSend | undefined): void;
  /** Reads the board with `read` from now on. */
  readWith(read: () => Promise<QosReading>): void;
  /** Whether a sidecar listens now. */
  readonly attached: boolean;
  /** Whether `send` is the one attached now: a closing connection lets go only of its own. */
  sendIs(send: QosSend): boolean;
  /**
   * Reads the board once, and tells the sidecar when the level changed; `immediately`, an easing is not waited for
   * (a forced level is in force at once).
   */
  check(options?: { readonly immediately?: boolean }): Promise<void>;
  /** Reads the board every `DEVICE_QOS_INTERVAL_MS` until `stop`. */
  start(): void;
  stop(): void;
}

/**
 * This board's reading on Linux: the memory available (the kernel's MemAvailable), and throttling from the Pi
 * firmware's sysfs file. Elsewhere, at ease: a board is a Linux one, and macOS counts only free pages as free.
 */
export async function readBoard(platform: NodeJS.Platform = process.platform): Promise<QosReading> {
  if (platform !== "linux") return { availableRatio: 1, throttled: false };
  const now = parseThrottled((await readThrottledFile()) ?? "")?.now ?? [];
  return {
    availableRatio: freemem() / totalmem(),
    throttled: now.some((state) => state === "throttled" || state === "frequency-capped" || state === "soft-temperature-limit"),
  };
}

export function createDeviceQos(
  initialRead: () => Promise<QosReading> = async () => await readBoard(),
  intervalMs = DEVICE_QOS_INTERVAL_MS,
  /** Each reading, as it is taken: the owner's world state keeps whether the board is throttled. */
  onReading?: (reading: QosReading) => void,
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  time: DeviceTime = REAL_DEVICE_TIME,
  /** Each change of the level or its reasons, as it is set. */
  onChange?: (state: QosState) => void,
): DeviceQos {
  let read = initialRead;
  let current: QosState = { level: "normal", reasons: [] };
  let send: QosSend | undefined;
  let easing = 0;
  /** The level last set could not be sent: the next reading tries again. */
  let unsent = false;
  let timer: DeviceTimer | undefined;
  const same = (a: QosState, b: QosState): boolean => a.level === b.level && a.reasons.join() === b.reasons.join();
  return {
    get current() {
      return current;
    },
    get attached() {
      return send !== undefined;
    },
    attach(next) {
      send = next;
      unsent = false;
      if (current.level !== "normal") unsent = send?.(current) === false;
    },
    readWith(next) {
      read = next;
    },
    sendIs(candidate) {
      return send === candidate;
    },
    async check(options) {
      // A board that could not be read is at ease, but whether it is throttled stays unknown.
      const reading = await read().then(
        (taken) => {
          onReading?.(taken);
          return taken;
        },
        () => ({ availableRatio: 1, throttled: false }),
      );
      const next = qosLevelOf(reading);
      if (RANK[next.level] < RANK[current.level] && options?.immediately !== true) {
        easing += 1;
        if (easing < EASE_AFTER_READINGS) return;
      }
      easing = 0;
      if (same(next, current) && !unsent) return;
      const changed = !same(next, current);
      current = next;
      unsent = send?.(current) === false;
      if (changed) onChange?.(current);
    },
    start() {
      if (timer !== undefined) return;
      timer = time.setInterval(() => void this.check(), intervalMs);
      timer.unref?.();
      void this.check();
    },
    stop() {
      if (timer !== undefined) time.clearInterval(timer);
      timer = undefined;
    },
  };
}

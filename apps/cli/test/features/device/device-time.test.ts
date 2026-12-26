import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  type DeviceTime,
  type DeviceTimer,
  deviceNow,
  readSimulatedClock,
  removeSimulatedClock,
  SIMULATED_CLOCK_FILE,
  steppableDeviceTime,
  writeSimulatedClock,
} from "../../../src/features/device/device-time.js";
import { createDeviceQos } from "../../../src/features/device/qos.js";

const directories = temporaryDirectories({ prefix: "tavi-device-time-" });
afterEach(() => directories.cleanup());

const DEVICE = fileURLToPath(new URL("../../../src/features/device/", import.meta.url));
/**
 * The port's own default; the check commands, which measure the real thing and keep the real clock; and the commands that
 * wait at a person's terminal for the owner to see a board, whose tests give them their waits.
 */
const EXEMPT = /^(device-time|line-check|sidecar-check|controller-check|display-check|join-unit|plug-port)\.ts$/u;

/** A clock a test moves by hand: timers fire as it passes them. */
function steppedTime(): DeviceTime & { advance(ms: number): void } {
  let at = 0;
  const timers = new Set<{ due: number; every?: number; run: () => void }>();
  return {
    now: () => at,
    monotonicMs: () => at,
    setTimeout: (run, ms) => {
      const timer = { due: at + ms, run };
      timers.add(timer);
      return timer as DeviceTimer;
    },
    clearTimeout: (timer) => void timers.delete(timer as never),
    setInterval: (run, ms) => {
      const timer = { due: at + ms, every: ms, run };
      timers.add(timer);
      return timer as DeviceTimer;
    },
    clearInterval: (timer) => void timers.delete(timer as never),
    advance(ms) {
      at += ms;
      for (const timer of [...timers].sort((a, b) => a.due - b.due))
        while (timers.has(timer) && timer.due <= at) {
          if (timer.every === undefined) timers.delete(timer);
          else timer.due += timer.every;
          timer.run();
        }
    },
  };
}

describe("the device's time", () => {
  it("is read through the port: no device feature calls the timers or the monotonic clock itself", () => {
    const bare = readdirSync(DEVICE)
      .filter((file) => file.endsWith(".ts") && !EXEMPT.test(file))
      .flatMap((file) =>
        readFileSync(join(DEVICE, file), "utf8")
          .split("\n")
          .flatMap((line, index) =>
            /(^|[^\w.])(setTimeout|setInterval|clearTimeout|clearInterval|sleep)\(|performance\.now\(/u.test(line)
              ? [`${file}:${String(index + 1)}`]
              : [],
          ),
      );
    expect(bare).toEqual([]);
  });

  it("keeps the device features on real time: a stepped owner clock reaches only the sensors' clock", () => {
    const stepped = readdirSync(DEVICE)
      .filter((file) => file.endsWith(".ts") && file !== "device-time.ts" && file !== "sensors.ts")
      .filter((file) => /\bOWNER_TIME\b/u.test(readFileSync(join(DEVICE, file), "utf8")));
    // A step must not look like a controller gone silent or speech gone late.
    expect(stepped).toEqual([]);
  });

  it("drives a feature from outside: the board's load is read on the clock it is given", async () => {
    const time = steppedTime();
    let readings = 0;
    const qos = createDeviceQos(
      async () => {
        readings += 1;
        return { availableRatio: 1, throttled: false };
      },
      1_000,
      undefined,
      time,
    );
    qos.start();
    // The first reading is taken at once; the next ones only as the clock passes the interval.
    await Promise.resolve();
    expect(readings).toBe(1);
    time.advance(999);
    expect(readings).toBe(1);
    time.advance(2_001);
    expect(readings).toBe(4);
    qos.stop();
    time.advance(5_000);
    expect(readings).toBe(4);
  });
});

describe("a steppable clock", () => {
  /** A real clock frozen where a test puts it. */
  const frozen = (wall: number, monotonic: number): DeviceTime => ({
    now: () => wall,
    monotonicMs: () => monotonic,
    setTimeout: () => ({}),
    clearTimeout: () => {},
    setInterval: () => ({}),
    clearInterval: () => {},
  });

  it("is set and advanced, and its monotonic clock never runs back", () => {
    const time = steppableDeviceTime(frozen(Date.parse("2026-12-06T12:00:00.000Z"), 500));
    expect(time.offsetMs()).toBe(0);
    time.set(Date.parse("2026-12-07T02:10:00.000Z"));
    expect(new Date(time.now()).toISOString()).toBe("2026-12-07T02:10:00.000Z");
    expect(time.monotonicMs()).toBe(500 + 14 * 60 * 60 * 1000 + 10 * 60 * 1000);
    time.advance(60_000);
    expect(new Date(time.now()).toISOString()).toBe("2026-12-07T02:11:00.000Z");
    const counted = time.monotonicMs();
    // A day set back: the wall clock goes back, the monotonic one stays.
    time.set(Date.parse("2026-12-01T00:00:00.000Z"));
    expect(new Date(time.now()).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(time.monotonicMs()).toBe(counted);
    expect(() => time.advance(-1)).toThrow(RangeError);
    time.reset();
    expect(time.now()).toBe(Date.parse("2026-12-06T12:00:00.000Z"));
    expect(time.monotonicMs()).toBe(500);
  });

  it("keeps a step in the device folder, so the folder's other readers share it", () => {
    const folder = directories.create();
    expect(readSimulatedClock(folder)).toBeUndefined();
    const real = () => Date.parse("2026-12-06T12:00:00.000Z");
    expect(deviceNow(folder, real).toISOString()).toBe("2026-12-06T12:00:00.000Z");
    writeSimulatedClock(folder, 3_600_000);
    expect(readSimulatedClock(folder)).toBe(3_600_000);
    expect(deviceNow(folder, real).toISOString()).toBe("2026-12-06T13:00:00.000Z");
    removeSimulatedClock(folder);
    expect(existsSync(join(folder, SIMULATED_CLOCK_FILE))).toBe(false);
    expect(deviceNow(folder, real).toISOString()).toBe("2026-12-06T12:00:00.000Z");
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { DeviceTime, DeviceTimer } from "../../../src/features/device/device-time.js";
import { createDeviceQos } from "../../../src/features/device/qos.js";

const DEVICE = fileURLToPath(new URL("../../../src/features/device/", import.meta.url));
/** The port's own default, and the check commands, which measure the real thing and keep the real clock. */
const EXEMPT = /^(device-time|line-check|sidecar-check|controller-check|display-check)\.ts$/u;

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

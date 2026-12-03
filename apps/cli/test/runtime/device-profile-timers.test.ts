import { createFixtureModel } from "@tavi/test-support/fakes";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Each periodic tick set on the shared due planner's timer (`every`): its period and where it was set. */
const plannerTicks = vi.hoisted((): { ms: number; stack: string }[] => []);
vi.mock("../../src/runtime/wakeups.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/runtime/wakeups.js")>();
  return {
    ...actual,
    createDuePlanner: (input: Parameters<typeof actual.createDuePlanner>[0]) => {
      const planner = actual.createDuePlanner(input);
      return {
        register: planner.register,
        changed: planner.changed,
        after: planner.after,
        every: (tick: () => void, ms: number) => {
          plannerTicks.push({ ms, stack: new Error().stack ?? "" });
          return planner.every(tick, ms);
        },
      };
    },
  };
});

import { DEFAULT_RETENTION_SWEEP_INTERVAL_MS, DEVICE_RETENTION_SWEEP_INTERVAL_MS } from "../../src/features/maintenance/retention.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { DEVICE_PROFILE_OFF } from "../../src/server/device-profile.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * What `serve --profile device` turns off sets no timer at all: no interval is left to wake a small device for work
 * that would never run. Each interval the owner sets as it composes, and each tick on the shared due planner's timer, is
 * recorded with where it was set, so one from a host the profile disables is caught by its stack, and the retention
 * sweep's by its period.
 */

const directories = temporaryDirectories({ prefix: "tavi-device-timers-" });
afterEach(() => {
  vi.restoreAllMocks();
  directories.cleanup();
});

/** The hosts the device profile disables, each as its frame appears in an interval's stack. */
const DISABLED_HOSTS: Readonly<Record<string, RegExp>> = {
  memory: /startMemoryTick/u,
  summaries: /startTaskSummarizer/u,
  ideas: /ideas-host/u,
};

/** The hosts `serve` turns on that set timers (`server/command.ts`). */
const AS_SERVE: Partial<TaviRuntimeOptions> = {
  retentionSweepEnabled: true,
  heartbeatEnabled: true,
  ideasEnabled: true,
  memoryHostEnabled: true,
  taskSummariesEnabled: true,
};

/** Every interval and planner tick set while the owner composes with `overrides` and starts: its period and where it was set. */
async function intervalsOf(overrides: Partial<TaviRuntimeOptions>): Promise<readonly { readonly ms: number; readonly stack: string }[]> {
  const set: { ms: number; stack: string }[] = [];
  plannerTicks.length = 0;
  const real = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation(((handler: () => void, ms?: number) => {
    set.push({ ms: ms ?? 0, stack: new Error().stack ?? "" });
    return real(handler, ms);
  }) as typeof setInterval);
  const runtime = await composeTaviRuntime(fixtureRuntimeOptions(directories.create(), { ...AS_SERVE, ...overrides }), {
    modelOverride: createFixtureModel({ turns: [] }),
  });
  await runtime.close();
  vi.restoreAllMocks();
  return [...set, ...plannerTicks];
}

describe("the device profile's timers", () => {
  it("sets no interval for a host it disables, and sweeps retention daily", async () => {
    // Without the profile each disabled host does set its own: the stacks are read, and no host's check passes by
    // recording nothing.
    const hostsOf = (intervals: readonly { readonly stack: string }[]) =>
      Object.entries(DISABLED_HOSTS)
        .filter(([, frame]) => intervals.some((interval) => frame.test(interval.stack)))
        .map(([host]) => host);
    const full = await intervalsOf({});
    expect(hostsOf(full)).toEqual(Object.keys(DISABLED_HOSTS));
    expect(full.map((interval) => interval.ms)).toContain(DEFAULT_RETENTION_SWEEP_INTERVAL_MS);

    const device = await intervalsOf({ deviceProfile: true, ...DEVICE_PROFILE_OFF });
    expect(hostsOf(device)).toEqual([]);
    expect(device.map((interval) => interval.ms)).toContain(DEVICE_RETENTION_SWEEP_INTERVAL_MS);
    expect(device.map((interval) => interval.ms)).not.toContain(DEFAULT_RETENTION_SWEEP_INTERVAL_MS);
  }, 60_000);
});

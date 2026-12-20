import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { newPipeEndpoint } from "@tavi/node-kit";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  cuesForAnHour,
  fuzz,
  garbageLine,
  MOTION_TARGETS,
  type MotionUnderTest,
  parseTurnsFile,
  replayTurn,
  seeded,
  stopRoundTrip,
  summarize,
} from "../evals/motion/eval.js";
import { createEmbodimentHub, INITIAL_EMBODIMENT, reduceEmbodiment } from "../apps/cli/src/features/device/embodiment.js";
import { createMotionLink } from "../apps/cli/src/features/device/motion.js";
import { startSimulatedController } from "../apps/cli/src/features/device/motion-sim.js";
import { encodeMotionFrame } from "../packages/contracts/src/index.js";

/**
 * The motion eval (evals/motion), against the owner's source. The thresholds here are generous for a loaded CI
 * machine; `MOTION_EVAL=full` runs it at full length (an hour of cues, a hundred stops) and writes its summary to
 * `evals/motion/results/last-run.json`, where the plan's targets (`MOTION_TARGETS`) are the bar.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const file = parseTurnsFile(JSON.parse(readFileSync(join(root, "evals", "motion", "turns.json"), "utf8")));
const arbiter = { reduce: reduceEmbodiment, initial: INITIAL_EMBODIMENT };
const motion: MotionUnderTest = { createMotionLink, startSimulatedController, createEmbodimentHub };
const full = process.env["MOTION_EVAL"] === "full";
const directories = temporaryDirectories();
afterEach(() => directories.cleanup());
// The simulated controller's socket: a file on macOS and Linux, a named pipe on Windows, which binds no file path.
const socket = () => (process.platform === "win32" ? newPipeEndpoint() : join(directories.create(), "c.sock"));

/** The collector, exposed for this process so the heap is measured after one. */
function collector(): () => void {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc") as () => void;
}

const VALID_FRAME = encodeMotionFrame(1, { type: "goal", goal: { goal: "look_at", goalId: "g1", panDeg: 10, tiltDeg: 0 } });

describe("the motion eval", () => {
  it("gives the cues and holds written beside every recorded turn", () => {
    const scores = file.turns.map((turn) => replayTurn(arbiter, turn));
    expect(scores.filter((score) => !score.matched)).toEqual([]);
    expect(scores.length).toBeGreaterThanOrEqual(10);
  });

  it("stops a goal soon after it is aborted, with the event loop kept busy", async () => {
    const timing = await stopRoundTrip(motion, socket(), { samples: full ? 100 : 20, busyMs: 2, everyMs: 10 });
    expect(timing.samples).toBe(full ? 100 : 20);
    // The target is 5 ms at p95 on the reference board; a shared CI machine gets slack.
    expect(timing.p95Ms).toBeLessThan(full ? MOTION_TARGETS.stopP95Ms : 50);
  }, 60_000);

  it("survives garbage, half frames, oversized lines and a storm of reboots, and every goal settles", async () => {
    const result = await fuzz(motion, socket(), {
      seed: 7,
      garbageLines: full ? 5_000 : 600,
      reboots: full ? 100 : 20,
      validFrame: VALID_FRAME,
    });
    expect(result.settled).toBe(result.goals);
    expect(result.goals).toBeGreaterThan(0);
    // The owner read garbage among the controller's frames, not only the controller.
    expect(result.garbageToOwner).toBeGreaterThan(result.garbageLines / 4);
    expect(result.recovered).toBe(true);
  }, 60_000);

  it("makes the same garbage for the same seed, of every kind", () => {
    const one = seeded(3);
    const two = seeded(3);
    const lines = Array.from({ length: 200 }, () => garbageLine(one, VALID_FRAME));
    expect(Array.from({ length: 200 }, () => garbageLine(two, VALID_FRAME))).toEqual(lines);
    expect(lines.some((line) => line.length > 512)).toBe(true);
    expect(lines.some((line) => VALID_FRAME.startsWith(line) && line.length < VALID_FRAME.length)).toBe(true);
  });

  it("holds the heap through cues for a long while", async () => {
    const gc = collector();
    const memory = await cuesForAnHour(motion, socket(), { seconds: full ? 3_600 : 600, gc });
    expect(memory.outputs).toBeGreaterThan(1_000);
    expect(memory.heapGrowthBytes).toBeLessThan(full ? MOTION_TARGETS.heapGrowthBytes : 8 * 1024 * 1024);
  }, 120_000);

  it.runIf(full)(
    "writes the full run's summary",
    async () => {
      const gc = collector();
      const summary = summarize(
        file.turns.map((turn) => replayTurn(arbiter, turn)),
        await stopRoundTrip(motion, socket(), { samples: 100, busyMs: 2, everyMs: 10 }),
        await fuzz(motion, socket(), { seed: 7, garbageLines: 5_000, reboots: 100, validFrame: VALID_FRAME }),
        await cuesForAnHour(motion, socket(), { seconds: 3_600, gc }),
      );
      const results = join(root, "evals", "motion", "results");
      mkdirSync(results, { recursive: true });
      writeFileSync(join(results, "last-run.json"), `${JSON.stringify(summary, null, 2)}\n`);
      expect(summary.pass).toBe(true);
    },
    600_000,
  );
});

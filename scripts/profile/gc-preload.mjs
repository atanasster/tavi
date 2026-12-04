/**
 * Loaded into the profiled owner with `--import` by `scripts/profile-serve.mjs` (`--gc`, `--heap-snapshot`). On
 * `SIGUSR2` it reads the request the profiler left in `$TAVI_PROFILE_CONTROL/request.json`:
 *
 * - `{ "action": "gc", "out": <file> }`: collects twice, then writes `process.memoryUsage()` and
 *   `v8.getHeapStatistics()` to `out`.
 * - `{ "action": "snapshot", "out": <file> }`: writes a heap snapshot to `out`.
 *
 * Each file is written under a temporary name and renamed, so the profiler never reads half of one. Only the process
 * the profiler signals answers; children that inherit `NODE_OPTIONS` load this too and never hear the signal.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getHeapStatistics, setFlagsFromString, writeHeapSnapshot } from "node:v8";
import { runInNewContext } from "node:vm";
import { isMainThread } from "node:worker_threads";

const control = process.env.TAVI_PROFILE_CONTROL;

/** `global.gc`, exposed after start: the flag works once set, and a fresh context sees it. */
function collector() {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc");
}

if (isMainThread && control !== undefined && control !== "") {
  process.on("SIGUSR2", () => {
    let request;
    try {
      request = JSON.parse(readFileSync(join(control, "request.json"), "utf8"));
    } catch {
      return;
    }
    const out = typeof request?.out === "string" ? request.out : undefined;
    if (out === undefined) return;
    const partial = `${out}.partial`;
    if (request.action === "gc") {
      const gc = collector();
      gc();
      gc();
      writeFileSync(partial, JSON.stringify({ memoryUsage: process.memoryUsage(), heapStatistics: getHeapStatistics() }));
      renameSync(partial, out);
    } else if (request.action === "snapshot") {
      writeHeapSnapshot(partial);
      renameSync(partial, out);
    }
  });
}

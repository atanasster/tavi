/**
 * Loaded into the profiled owner with `--import` by `scripts/profile-serve.mjs` (`--gc`, `--heap-snapshot`). On
 * `SIGUSR2` it reads the request the profiler left in `$TAVI_PROFILE_CONTROL/request.json`:
 *
 * - `{ "action": "gc", "out": <file> }`: collects twice, then writes `process.memoryUsage()`,
 *   `v8.getHeapStatistics()`, `v8.getHeapSpaceStatistics()` and the worker threads (`workerThreads`: how many were
 *   started, and each running one's `getHeapStatistics()`) to `out`. A worker's isolate is not in the main isolate's
 *   figures, and the heap pages of one that has exited stay resident until V8's memory reducer runs.
 * - `{ "action": "snapshot", "out": <file> }`: writes a heap snapshot to `out`.
 *
 * Each file is written under a temporary name and renamed, so the profiler never reads half of one. Only the process
 * the profiler signals answers; children that inherit `NODE_OPTIONS` load this too and never hear the signal.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getHeapSpaceStatistics, getHeapStatistics, setFlagsFromString, writeHeapSnapshot } from "node:v8";
import { runInNewContext } from "node:vm";
import { isMainThread } from "node:worker_threads";

const control = process.env.TAVI_PROFILE_CONTROL;

/** `global.gc`, exposed after start: the flag works once set, and a fresh context sees it. */
function collector() {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc");
}

/** The owner's worker threads: how many it started, and the ones still running. */
const workers = { started: 0, running: new Set() };

/** Each running worker's heap statistics, as its own isolate gives them. */
async function workerThreads() {
  const running = await Promise.all(
    [...workers.running].map(async (worker) => {
      try {
        return { threadId: worker.threadId, heapStatistics: await worker.getHeapStatistics() };
      } catch {
        return { threadId: worker.threadId, heapStatistics: null };
      }
    }),
  );
  return { started: workers.started, running };
}

if (isMainThread && control !== undefined && control !== "") {
  process.on("worker", (worker) => {
    workers.started += 1;
    workers.running.add(worker);
    worker.once("exit", () => workers.running.delete(worker));
  });
  process.on("SIGUSR2", async () => {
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
      const threads = await workerThreads();
      writeFileSync(
        partial,
        JSON.stringify({
          memoryUsage: process.memoryUsage(),
          heapStatistics: getHeapStatistics(),
          heapSpaces: getHeapSpaceStatistics(),
          workerThreads: threads,
        }),
      );
      renameSync(partial, out);
    } else if (request.action === "snapshot") {
      writeHeapSnapshot(partial);
      renameSync(partial, out);
    }
  });
}

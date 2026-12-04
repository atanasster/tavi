/**
 * Loaded with `--import` by `scripts/serve-loads.mjs` and the serve-path load test: records every module the process
 * loads, ES module or CommonJS, through a synchronous `load` hook, and writes them when the process exits to
 * `$TAVI_LOADS_DIR/<pid>.json` as `[{ url, format, bytes, at }]` (`at` in epoch milliseconds, so the caller can tell
 * what loaded before the owner was ready). One file per process: a child that inherits the flag writes its own.
 * Worker threads are not recorded: the hook registers on the main thread only, and a worker started with its own
 * `execArgv` (the database worker outside low-memory mode) does not load it.
 */
import { statSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";

const directory = process.env.TAVI_LOADS_DIR;

/** The module's size in bytes: its source as loaded, else its file's size, else 0 (a built-in). */
function bytesOf(url, source) {
  if (typeof source === "string") return Buffer.byteLength(source, "utf8");
  if (source !== null && source !== undefined && typeof source.byteLength === "number") return source.byteLength;
  if (!url.startsWith("file:")) return 0;
  try {
    return statSync(fileURLToPath(url)).size;
  } catch {
    return 0;
  }
}

if (isMainThread && directory !== undefined && directory !== "") {
  const loaded = new Map();
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (!loaded.has(url)) loaded.set(url, { url, format: result.format ?? null, bytes: bytesOf(url, result.source), at: Date.now() });
      return result;
    },
  });
  process.on("exit", () => {
    writeFileSync(join(directory, `${process.pid}.json`), JSON.stringify([...loaded.values()]));
  });
}

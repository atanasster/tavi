import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

import type { OsProbeHost } from "@tavi/sensors";

/** How long one probe's tool may run before it counts as failed. */
const OS_PROBE_TIMEOUT_MS = 5_000;
/** The most a probe's tool may print. */
const OS_PROBE_MAX_BYTES = 256 * 1024;

/**
 * The OS probes' host on this computer: each tool run directly (no shell), with a timeout and a cap on its output,
 * and each file read as text. Tests give the probes a host of their own instead.
 */
export function systemOsProbeHost(platform: NodeJS.Platform = process.platform): OsProbeHost {
  return {
    platform,
    run: async (command, args) =>
      await new Promise<string>((resolve, reject) => {
        execFile(
          command,
          [...args],
          { timeout: OS_PROBE_TIMEOUT_MS, maxBuffer: OS_PROBE_MAX_BYTES, windowsHide: true, encoding: "utf8" },
          (error, stdout) => (error === null ? resolve(stdout) : reject(error)),
        );
      }),
    readText: async (path) => await readFile(path, "utf8"),
    list: async (directory) => await readdir(directory),
  };
}

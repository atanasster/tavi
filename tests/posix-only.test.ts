import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { POSIX_ONLY } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

/**
 * The tests Windows skips are named in one list, `POSIX_ONLY`, each with its
 * reason, and its length is held here: once the first Windows run has named
 * every file, lowered as each case is brought over to Windows, never raised.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Provisional until the `windows` job's first run names every file that needs POSIX (its workspace tests
// do not fail the job until then); from that run on, this only comes down.
// 12: the device endpoint (a Unix socket a Windows owner never opens) came after the first run.
// 13: the motion controller's serial line (a POSIX terminal device; Windows reaches a controller by socket).
// 14: the profiler's preload, asked by SIGUSR2 (the low-memory profile is measured on Linux and macOS).
// 15: plugin authoring's missing-pack refusal (`register` runs, and asks for the bundler, only on macOS and Linux).
// 16: the sandbox proxy's private folder (its mode and owner, which Windows does not have).
// 17: two owners on one computer (each opens its device endpoint, a Unix socket).
// 18: tavi device check-sidecar (it opens a device endpoint, a Unix socket with group modes).
// 16: client-discovery and client-node brought over to native Windows with `tavi serve`.
// 17: tavi device's folder cases (its mode and owner, which Windows does not have; a Windows owner has no device folder).
// 15: check-sidecar and tavi device's folder cases brought over with the Windows owner's device endpoint, a named pipe.
// 16: a board on a cable at the door (a POSIX terminal device, which the door does not read on Windows).
// 17: speech for the boards at the door (its pack is for macOS and Linux).
// 19: a motion controller at the door (its socket is a Unix one; the door serves none on Windows).
// 20: Ollama's installer stopped with all it started (a shell's pipe in a process group, which Windows does not have).
// 21: the voice an owner speaks with (its pack is for macOS and Linux).
// 22: the Matter server (it answers on a Unix socket alone, which its maker's server does not open on Windows).
// 23: an owner with that server beside it.
// 24: a guide walk's stand-ins for launchctl and systemctl (shell scripts; Windows has neither manager).
const MAX_POSIX_ONLY = 24;

const testFiles = execFileSync("git", ["ls-files", "-z", "--", "*.test.ts"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((file) => file !== "" && existsSync(join(root, file)));

describe("the tests Windows skips", () => {
  it("are at most as many as before", () => {
    expect(POSIX_ONLY.length).toBeLessThanOrEqual(MAX_POSIX_ONLY);
  });

  it("are each listed once, with a reason, and ask through needsPosix", () => {
    const files = POSIX_ONLY.map((entry) => entry.file);
    expect(new Set(files).size).toBe(files.length);
    for (const entry of POSIX_ONLY) {
      expect(entry.reason.trim(), entry.file).not.toBe("");
      expect(existsSync(join(root, entry.file)), entry.file).toBe(true);
      expect(readFileSync(join(root, entry.file), "utf8"), entry.file).toContain("needsPosix(import.meta.url)");
    }
  });

  it("are skipped only through the list, never by a test's own platform check", () => {
    const own = /(?:skipIf\([^)]*process\.platform === "win32"|process\.platform === "win32"[^\n]*\.skip\()/;
    expect(testFiles.filter((file) => own.test(readFileSync(join(root, file), "utf8")))).toEqual([]);
  });
});

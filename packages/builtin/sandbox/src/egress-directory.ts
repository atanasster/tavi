import { chmodSync, lstatSync, mkdirSync } from "node:fs";

import { errorMessage } from "@tavi/contracts/util";

/**
 * The longest socket path each platform's `listen` takes (Node 24 refuses a
 * longer one with `EINVAL`; Node 22 cut it short silently). macOS keeps 104
 * bytes in `sun_path` and needs no terminator; Linux keeps 108, one of which
 * is left for the terminator socat writes.
 */
const SOCKET_PATH_BYTES = { darwin: 104, linux: 107 } as const;

/**
 * The longest name srt's host process puts in its `TMPDIR`, which is a
 * run's proxy folder, plus its `/`. On Linux, the bridges' `claude-socks-` and
 * 16 hex digits and `.sock` (34; the HTTP bridge's, the mux's
 * `srt-mux-<pid>-<n>.sock` and the violation monitor's `srt-obs-XXXXXX/s<8 hex>.sock`
 * are shorter). On macOS, the mux's alone: a pid of at most five digits and a
 * counter of at most four (23).
 */
const SOCKET_NAME_BYTES = { darwin: 1 + 23, linux: 1 + 34 } as const;

const OTHER_USER = "belongs to another user";

/** The deepest proxy folder a platform's sockets fit in: 80 bytes on macOS, 72 on Linux. */
export function egressDepthLimit(platform: "darwin" | "linux"): number {
  return SOCKET_PATH_BYTES[platform] - SOCKET_NAME_BYTES[platform];
}

/** Whether a run's proxy folder is shallow enough for every socket srt puts in it. */
export function egressFits(directory: string, platform: "darwin" | "linux"): boolean {
  return Buffer.byteLength(directory) <= egressDepthLimit(platform);
}

/**
 * macOS's default home for network runs' proxy folders: a folder of the
 * user's own in `/private/tmp`, short enough for a socket path, where the
 * user's temporary directory (`/var/folders/…/T/`) is not. Spelled as the
 * kernel opens it (`/tmp` is a link), so Seatbelt's deny of it matches; named
 * apart from the owner's staging (`<tmp>/tavi-<uid>`), which is this folder's
 * neighbour when `TMPDIR` is `/tmp`.
 */
export function darwinEgressBase(uid: number): string {
  return `/private/tmp/tavi-srt-${String(uid)}`;
}

/**
 * Make `path` in a folder every user writes, or take the one there, only when
 * it is this user's alone: a real folder (not a link), owned by `uid`, mode
 * 0700. Another user's folder, or a link, would let them reach, or swap, the
 * proxies' sockets and keys; the sticky folder keeps them from replacing it
 * once checked. Returns what is wrong with it, if anything.
 */
export function privateFolderProblem(path: string, uid: number): string | undefined {
  try {
    mkdirSync(path, { mode: 0o700 });
    // The umask applies to `mkdir`'s mode: a folder this call made is set to exactly 0700.
    chmodSync(path, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return `cannot be made (${errorMessage(error)})`;
  }
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) return "is a link";
  if (!stats.isDirectory()) return "is not a folder";
  if (stats.uid !== uid) return OTHER_USER;
  const mode = stats.mode & 0o777;
  if ((mode & 0o077) !== 0) return `has mode ${mode.toString(8)}, not 700`;
  // Closed to others but short of 0700: another run may have made it under a
  // umask that clears the owner's bits and not yet set it. The user's own
  // folder, so set it here rather than refuse the run.
  if (mode !== 0o700) chmodSync(path, 0o700);
  return undefined;
}

/** What the user does about a default folder `privateFolderProblem` refused. */
export function privateFolderRemedy(problem: string, path: string): string {
  return problem === OTHER_USER
    ? `ask an administrator to remove it (sudo rm -r ${path}), and Tavi makes its own at the next networked run`
    : "remove it, and Tavi makes its own at the next networked run";
}

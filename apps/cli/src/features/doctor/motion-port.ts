import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

import { type BoardCommand, runCommand } from "./board.js";

/**
 * What `tavi doctor` says of the owner's motion controller's serial port
 * (`--motion-controller`): whether its path keeps its name across reboots and
 * replugs (`/dev/ttyACM0` may come back as `/dev/ttyACM1`; the
 * `/dev/serial/by-id/` link names the board itself), whether ModemManager is
 * running beside a `ttyACM` port (it probes such ports as modems, writing to
 * the controller as it opens), and, on macOS, whether the path is the
 * call-out `/dev/cu.*` device rather than `/dev/tty.*`, which waits for a
 * carrier.
 */
export interface MotionPortReport {
  readonly path: string;
  /** A socket: the simulated controller, or one reached over the network; none of the rest applies. */
  readonly socket?: true;
  /** Nothing is at the path: a board unplugged, a simulator not started, or a mistyped path. */
  readonly missing?: true;
  /**
   * Linux: the path names the board, not the order it was found in: a link under `/dev/serial/` or one a udev rule
   * made (any symbolic link).
   */
  readonly stable?: boolean;
  /** Linux: the `/dev/serial/by-id/` link to the same device, to use instead. */
  readonly byId?: string;
  /** Linux: ModemManager is running and the port is a `ttyACM` one, which it probes. */
  readonly modemManager?: true;
  /** macOS: a `/dev/tty.*` path; `/dev/cu.*` is the one to use. */
  readonly callOut?: string;
}

const BY_ID = "/dev/serial/by-id";

/** Each owner's `--motion-controller` path, noted as its link is made, for its doctor report. */
const motionPorts = new WeakMap<object, string>();
export function noteMotionPort(runtime: object, path: string): void {
  motionPorts.set(runtime, path);
}
export function motionPortOf(runtime: object): string | undefined {
  return motionPorts.get(runtime);
}

/** Each owner's `--display-controller` path: a screen's board on a port of its own, checked as the motion port is. */
const displayPorts = new WeakMap<object, string>();
export function noteDisplayPort(runtime: object, path: string): void {
  displayPorts.set(runtime, path);
}
export function displayPortOf(runtime: object): string | undefined {
  return displayPorts.get(runtime);
}

/** The `/dev/serial/by-id/` link that resolves to the same device as `path`, if any. */
async function byIdOf(path: string, byIdFolder: string): Promise<string | undefined> {
  const target = await realpath(path).catch(() => undefined);
  if (target === undefined) return undefined;
  const names = await readdir(byIdFolder).catch(() => [] as string[]);
  for (const name of names.toSorted()) {
    const link = join(byIdFolder, name);
    if ((await realpath(link).catch(() => undefined)) === target) return link;
  }
  return undefined;
}

export async function motionPortReport(
  path: string,
  options: { readonly platform?: NodeJS.Platform; readonly run?: BoardCommand; readonly byIdFolder?: string } = {},
): Promise<MotionPortReport> {
  const platform = options.platform ?? process.platform;
  const found = await stat(path).catch(() => undefined);
  if (found === undefined) return { path, missing: true };
  if (found.isSocket()) return { path, socket: true };
  if (platform === "darwin") return /\/tty\.[^/]+$/.test(path) ? { path, callOut: path.replace(/\/tty\.([^/]+)$/, "/cu.$1") } : { path };
  if (platform !== "linux") return { path };
  const byIdFolder = options.byIdFolder ?? BY_ID;
  const stable = path.startsWith(`${byIdFolder}/`) || path.startsWith("/dev/serial/") || (await lstat(path)).isSymbolicLink();
  const byId = stable ? undefined : await byIdOf(path, byIdFolder);
  // The device it names, so a by-id link to a ttyACM port is checked too.
  const device = (await realpath(path).catch(() => path)).split("/").at(-1) ?? "";
  const modemManager =
    /^ttyACM\d+$/.test(device) && (await (options.run ?? runCommand)("systemctl", ["is-active", "ModemManager"]))?.trim() === "active";
  return { path, stable, ...(byId === undefined ? {} : { byId }), ...(modemManager ? { modemManager: true as const } : {}) };
}

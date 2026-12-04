import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * What a board's own tools say about its health, for `tavi doctor` under the
 * device profile on Linux: whether its clock is synchronised (a board with no
 * real-time clock boots at a stale time until NTP answers, and reminders and
 * routines fire by it), and whether a Raspberry Pi's firmware has seen too low
 * a voltage (a weak supply shows up as a slow or restarting device long
 * before anything else says why) or slowed the CPU (heat, or the same supply).
 */
export interface BoardHealth {
  /** From `timedatectl`: absent where it is not installed. */
  readonly clockSynced?: boolean;
  /** From the firmware's `get_throttled` (sysfs, else `vcgencmd`): absent on a board that is not a Raspberry Pi. */
  readonly power?: {
    /** What is happening now: `under-voltage`, `frequency-capped`, `throttled`, `soft-temperature-limit`. */
    readonly now: readonly ThrottleState[];
    /** What has happened since boot, from the same list. */
    readonly sinceBoot: readonly ThrottleState[];
  };
}

type ThrottleState = "under-voltage" | "frequency-capped" | "throttled" | "soft-temperature-limit";

/** Runs a command and answers its standard output, or undefined when it is not there or fails. */
export type BoardCommand = (command: string, args: readonly string[]) => Promise<string | undefined>;

/** Answers the firmware's `get_throttled` value as `throttled=0x…`, or undefined where there is none. */
export type ThrottledFile = () => Promise<string | undefined>;

const STATES: readonly ThrottleState[] = ["under-voltage", "frequency-capped", "throttled", "soft-temperature-limit"];

export const runCommand: BoardCommand = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: 2000, encoding: "utf8" }, (error, stdout) => resolve(error ? undefined : stdout));
  });

/**
 * The Raspberry Pi firmware driver's `get_throttled` attribute
 * (`get_throttled` in the `…:firmware` folder under `/sys/devices/platform/soc…`,
 * in hex): readable by
 * anyone, unlike `vcgencmd`, which needs the `video` group the owner's account
 * is not in.
 */
export const readThrottledFile: ThrottledFile = async () => {
  const platform = "/sys/devices/platform";
  try {
    for (const soc of (await readdir(platform)).filter((name) => name.startsWith("soc"))) {
      for (const firmware of (await readdir(join(platform, soc))).filter((name) => name.endsWith(":firmware"))) {
        const value = (await readFile(join(platform, soc, firmware, "get_throttled"), "utf8").catch(() => undefined))?.trim();
        if (value !== undefined && /^[0-9a-f]+$/i.test(value)) return `throttled=0x${value}`;
      }
    }
  } catch {
    // No such folder: not a Raspberry Pi.
  }
  return undefined;
};

/** `throttled=0x50005`: bits 0–3 are now, bits 16–19 since boot. */
export function parseThrottled(output: string): BoardHealth["power"] | undefined {
  const match = /throttled=0x([0-9a-f]+)/i.exec(output);
  if (match === null) return undefined;
  const bits = Number.parseInt(match[1] ?? "", 16);
  return {
    now: STATES.filter((_, bit) => (bits & (1 << bit)) !== 0),
    sinceBoot: STATES.filter((_, bit) => (bits & (1 << (bit + 16))) !== 0),
  };
}

/** Whether the system clock is synchronised (`timedatectl`'s `NTPSynchronized`); undefined off Linux or when it cannot say. */
export async function clockSynced(
  platform: NodeJS.Platform = process.platform,
  run: BoardCommand = runCommand,
): Promise<boolean | undefined> {
  if (platform !== "linux") return undefined;
  const synced = (await run("timedatectl", ["show", "--property=NTPSynchronized", "--value"]))?.trim();
  return synced === "yes" ? true : synced === "no" ? false : undefined;
}

/** The board's health, or nothing off Linux. */
export async function boardHealth(
  platform: NodeJS.Platform = process.platform,
  run: BoardCommand = runCommand,
  throttledFile: ThrottledFile = readThrottledFile,
): Promise<BoardHealth> {
  if (platform !== "linux") return {};
  const [synced, throttled] = await Promise.all([
    clockSynced(platform, run),
    throttledFile().then((value) => value ?? run("vcgencmd", ["get_throttled"])),
  ]);
  const power = throttled === undefined ? undefined : parseThrottled(throttled);
  return {
    ...(synced === undefined ? {} : { clockSynced: synced }),
    ...(power === undefined ? {} : { power }),
  };
}

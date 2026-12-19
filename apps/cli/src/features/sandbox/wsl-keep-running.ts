import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";

import { WSL_DEFAULT_DRIVES, WSL_KEEP_RUNNING } from "@tavi/node-kit";

/**
 * Whether WSL2 is already told to keep this distribution running, read from
 * the Windows user's `%USERPROFILE%\.wslconfig` as WSL mounts it
 * (`/mnt/c/Users/<user>/.wslconfig`): `vmIdleTimeout=-1` under `[wsl2]` and
 * `instanceIdleTimeout=-1` under `[general]`. `tavi doctor` and `tavi service
 * unit` give the hint only when they are missing, or the file cannot be found.
 */

/** Whether `.wslconfig` text sets both settings that keep a distribution running. */
export function wslconfigKeepsRunning(text: string): boolean {
  let section = "";
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, "").trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header !== null) {
      section = (header[1] ?? "").trim().toLowerCase();
      continue;
    }
    const equals = line.indexOf("=");
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim().toLowerCase();
    const value = line
      .slice(equals + 1)
      .replace(/\s[#;].*$/, "")
      .trim()
      .replace(/^"(.*)"$/, "$1");
    values.set(`${section}.${key}`, value);
  }
  return values.get("wsl2.vmidletimeout") === "-1" && values.get("general.instanceidletimeout") === "-1";
}

/** Where to look; tests give their own. */
export interface WslconfigProbe {
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The folders under `/mnt/c/Users`. */
  readonly users?: () => readonly string[];
  readonly read?: (path: string) => string | undefined;
}

const NOT_A_PERSON = new Set(["all users", "default", "default user", "public"]);

/**
 * The `.wslconfig` files that may be this user's: `%USERPROFILE%`'s when WSL
 * passes it on (`WSLENV`), else the one in the Windows user folder named as
 * this Linux user, else every Windows user's.
 */
export function wslconfigTexts(probe: WslconfigProbe = {}): readonly string[] {
  const env = probe.env ?? process.env;
  const read = probe.read ?? readText;
  const usersRoot = posix.join(WSL_DEFAULT_DRIVES, "c", "Users");
  const profile = env["USERPROFILE"]?.trim();
  const drive = profile === undefined ? null : /^([A-Za-z]):\\(.+)$/.exec(profile);
  // WSLENV passes it as `C:\Users\me`, or with `/p` already translated to `/mnt/c/Users/me`.
  const profileFolder =
    drive !== null && drive !== undefined
      ? posix.join(WSL_DEFAULT_DRIVES, (drive[1] ?? "c").toLowerCase(), ...(drive[2] ?? "").split("\\"))
      : profile?.startsWith(`${WSL_DEFAULT_DRIVES}/`) === true
        ? profile
        : undefined;
  if (profileFolder !== undefined) {
    const text = read(posix.join(profileFolder, ".wslconfig"));
    if (text !== undefined) return [text];
  }
  const users = (probe.users ?? (() => listFolders(usersRoot)))().filter((name) => !NOT_A_PERSON.has(name.toLowerCase()));
  const self = (env["USER"] ?? env["LOGNAME"] ?? "").toLowerCase();
  const own = users.find((name) => name.toLowerCase() === self);
  if (own !== undefined) {
    const text = read(posix.join(usersRoot, own, ".wslconfig"));
    if (text !== undefined) return [text];
  }
  return users.flatMap((name) => read(posix.join(usersRoot, name, ".wslconfig")) ?? []);
}

/**
 * What keeps WSL2 running, as a hint, or undefined when the `.wslconfig`
 * found already says it (every one found, when the user's cannot be told apart).
 */
export function wslKeepRunningHint(probe: WslconfigProbe = {}): string | undefined {
  const texts = wslconfigTexts(probe);
  return texts.length > 0 && texts.every(wslconfigKeepsRunning) ? undefined : WSL_KEEP_RUNNING;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function listFolders(path: string): readonly string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

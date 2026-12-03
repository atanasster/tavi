import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { DEVICE_DIRECTORY } from "@tavi/contracts";

/**
 * Where a spoken device's endpoint lives: `deviceDirectory` when given, else
 * `TAVI_DEVICE_DIR`, else `<data>/device`. The owner, `tavi device` and the
 * sidecar's unit read it the same way.
 */
export function deviceDirectoryOf(
  options: { readonly dataDirectory: string; readonly deviceDirectory?: string | undefined },
  env: NodeJS.ProcessEnv = process.env,
): string {
  const named = options.deviceDirectory ?? env["TAVI_DEVICE_DIR"];
  return named === undefined || named.trim() === "" ? join(options.dataDirectory, DEVICE_DIRECTORY) : resolve(named);
}

/** The id of group `name` (or a number given as one), from `/etc/group`; undefined when there is none. */
export function groupIdOf(name: string, groupFile = "/etc/group"): number | undefined {
  if (/^\d{1,10}$/.test(name)) return Number(name);
  let text: string;
  try {
    text = readFileSync(groupFile, "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split("\n")) {
    const [group, , gid] = line.split(":");
    if (group === name && gid !== undefined && /^\d+$/.test(gid)) return Number(gid);
  }
  return undefined;
}

/** The name of group `gid` in `/etc/group`, else the number. */
export function groupNameOf(gid: number, groupFile = "/etc/group"): string {
  try {
    for (const line of readFileSync(groupFile, "utf8").split("\n")) {
      const [group, , id] = line.split(":");
      if (group !== undefined && id === String(gid)) return group;
    }
  } catch {
    // The number says it.
  }
  return String(gid);
}

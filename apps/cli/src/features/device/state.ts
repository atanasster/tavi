import { chmod, copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { DEVICE_DECISIONS_FILE } from "./decisions.js";
import { deviceDirectoryOf } from "./folder.js";
import { DEVICE_LEARNED_FILE } from "./learned.js";
import { DEVICE_MUTE_FILE } from "./sensors.js";
import { DEVICE_STAGES_FILE } from "./stages.js";
import { DEVICE_DIRECTIONS_FILE } from "./voice-learning.js";

/** The folder under the data directory a device owner keeps its own state in (`deviceStateDirectoryOf`). */
export const DEVICE_STATE_DIRECTORY = "device-state";

/**
 * The files the owner alone reads and writes: the switches, what it learned, and its logs. Kept under the data
 * directory, so a device folder in `/run` (emptied at boot) holds only the socket, the cookie and the discovery file,
 * and a device muted before a reboot is still muted after it.
 */
const DEVICE_STATE_FILES = [
  DEVICE_MUTE_FILE,
  DEVICE_LEARNED_FILE,
  DEVICE_DIRECTIONS_FILE,
  DEVICE_STAGES_FILE,
  DEVICE_DECISIONS_FILE,
  `${DEVICE_DECISIONS_FILE}.1`,
] as const;

/** Where a device owner keeps its own state: `<data-dir>/device-state`, mode `0700`, whatever the device folder is. */
export function deviceStateDirectoryOf(options: { readonly dataDirectory: string }): string {
  return join(options.dataDirectory, DEVICE_STATE_DIRECTORY);
}

const exists = async (path: string): Promise<boolean> =>
  await stat(path).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    },
  );

/** Renames `from` to `to` (a test passes its own rename); across file systems, copies to a file of its own beside `to` first, so a copy cut short is never `to`. */
export async function moveStateFile(from: string, to: string, renameFile: typeof rename = rename): Promise<void> {
  try {
    await renameFile(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    const partial = `${to}.partial`;
    await copyFile(from, partial);
    await chmod(partial, 0o600);
    await renameFile(partial, to);
  }
}

/**
 * Makes the owner's state folder (`deviceStateDirectoryOf`) and moves into it each state file an owner from before it
 * left in the device folder; one already in the state folder wins, and the device folder's copy is removed. A move
 * across file systems (a device folder in `/run`) copies, then removes. Returns the state folder.
 */
export async function openDeviceState(
  options: { readonly dataDirectory: string; readonly deviceDirectory?: string | undefined },
  onMoved: (file: string) => void = () => {},
): Promise<string> {
  const state = deviceStateDirectoryOf(options);
  await mkdir(state, { recursive: true, mode: 0o700 });
  // The owner's alone, even when an earlier hand made it wider.
  if (process.platform !== "win32") await chmod(state, 0o700);
  const folder = deviceDirectoryOf(options);
  for (const file of DEVICE_STATE_FILES) {
    const from = join(folder, file);
    if (!(await exists(from))) continue;
    const to = join(state, file);
    if (!(await exists(to))) {
      await moveStateFile(from, to);
      onMoved(file);
    }
    await rm(from, { force: true });
  }
  return state;
}

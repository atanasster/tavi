import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "@tavi/contracts/util";
import { writeJsonAtomic } from "@tavi/node-kit";

import { DEVICE_TIMERS_FILE } from "../device/named.js";

/** When a device's timers run out, by the time of day: they outlast the door that keeps them. Nothing else of them is written down. */
export interface KeptTimers {
  readonly read: () => readonly number[];
  readonly write: (dueAt: readonly number[]) => void;
}

/** Kept in the folder the device connects through, readable by this user alone; there is no file while none runs. */
export function timersIn(folder: string, log: (line: string) => void): KeptTimers {
  const file = join(folder, DEVICE_TIMERS_FILE);
  return {
    read: () => {
      try {
        const kept: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (Array.isArray(kept) && kept.every((dueAt) => Number.isSafeInteger(dueAt))) return kept as number[];
        log(`door: ${file} holds no timers: it is not read`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") log(`door: ${file} was not read: ${errorMessage(error)}`);
      }
      return [];
    },
    write: (dueAt) => {
      try {
        if (dueAt.length === 0) rmSync(file, { force: true });
        else writeJsonAtomic(file, dueAt);
      } catch (error) {
        log(`door: ${file} was not brought up to date, so a restart may lose a timer or ring one that was stopped: ${errorMessage(error)}`);
      }
    },
  };
}

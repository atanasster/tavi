import { readFileSync } from "node:fs";
import { dirname } from "node:path";

import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeJsonAtomic } from "@tavi/node-kit";

/** A small file of each device, read once and then known. */
export interface KeptFiles<T> {
  of(deviceId: string): T | undefined;
  keep(deviceId: string, next: T): void;
  /** What is known of it is read again when it is asked for: the device was taken out, or another added under its id. */
  forget(deviceId: string): void;
}

export function keptFiles<T>(deps: {
  readonly fileOf: (deviceId: string) => string;
  readonly parse: (value: unknown) => T;
  /** What cannot be kept, for the log. */
  readonly what: string;
  readonly warn: (message: string, data: Record<string, unknown>) => void;
}): KeptFiles<T> {
  const kept = new Map<string, T | undefined>();
  return {
    of: (deviceId) => {
      if (kept.has(deviceId)) return kept.get(deviceId);
      let read: T | undefined;
      try {
        read = deps.parse(JSON.parse(readFileSync(deps.fileOf(deviceId), "utf8")));
      } catch {
        // None yet, or one cut short: the person asks again.
      }
      kept.set(deviceId, read);
      return read;
    },
    keep: (deviceId, next) => {
      kept.set(deviceId, next);
      try {
        const file = deps.fileOf(deviceId);
        makePrivateDirectory(dirname(file));
        writeJsonAtomic(file, next, { mode: 0o600 });
      } catch (error) {
        deps.warn(`${deps.what} could not be kept`, { device: deviceId, reason: errorMessage(error) });
      }
    },
    forget: (deviceId) => void kept.delete(deviceId),
  };
}

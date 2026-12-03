import { errorMessage } from "@tavi/contracts/util";

/**
 * A device's reminders and schedules wait while its clock cannot be trusted: a board with no real-time clock boots
 * at the last time it saved (or at 1970) until NTP answers. They are held only while the clock is not synchronised
 * **and** reads earlier than the newest time the owner stored, so a board with no network still fires once its clock
 * passes what it last saw, and a synchronised clock is never second-guessed.
 */
export interface ClockHoldDependencies {
  /** Whether the system clock is synchronised (`timedatectl`'s `NTPSynchronized`); undefined when it cannot say. */
  readonly synced: () => Promise<boolean | undefined>;
  /** The newest time the owner stored, read once: what the clock must not be behind. */
  readonly newestStored: () => Promise<string | undefined>;
  readonly now: () => number;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
}

/** How long one answer of `synced` is kept: the sweeps ask every 30 s, and a board's clock is set once. */
const SYNC_CHECK_MS = 60_000;

/** `held()`: whether the sweeps wait now. Once the clock is synchronised or has passed the mark, it never holds again. */
export function createClockHold(deps: ClockHoldDependencies): { readonly held: () => Promise<boolean> } {
  let released = false;
  let mark: Promise<number | undefined> | undefined;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let synced: boolean | undefined;
  let told = false;
  return {
    held: async () => {
      if (released) return false;
      try {
        mark ??= deps.newestStored().then((stored) => (stored === undefined ? undefined : Date.parse(stored)));
        const newest = await mark;
        const now = deps.now();
        if (newest === undefined || Number.isNaN(newest) || now >= newest) {
          released = true;
          return false;
        }
        if (now - checkedAt >= SYNC_CHECK_MS || now < checkedAt) {
          synced = await deps.synced();
          checkedAt = now;
        }
        if (synced !== false) {
          released = true;
          return false;
        }
        if (!told) {
          told = true;
          deps.onDiagnostic?.("reminders and schedules wait: the clock is not synchronised and reads earlier than the owner last saw", {
            now: new Date(now).toISOString(),
            newest: new Date(newest).toISOString(),
          });
        }
        return true;
      } catch (error) {
        deps.onDiagnostic?.("the clock check failed; reminders and schedules go on", { error: errorMessage(error) });
        released = true;
        return false;
      }
    },
  };
}

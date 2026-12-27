import type { SensorSourceStatus } from "@tavi/contracts";

/**
 * How a source stays connected: it connects, and when the connection ends it waits and connects again, a little
 * longer each time it fails (`RECONNECT_FIRST_MS` doubled up to `RECONNECT_MAX_MS`), much longer when its credential
 * was refused (`REFUSED_RETRY_MS`), and soon when none is stored yet (`NO_SECRET_RETRY_MS`). While it is down, what it
 * said goes stale.
 */

/** The first wait before connecting again, doubled each time it fails, up to `RECONNECT_MAX_MS`. */
export const RECONNECT_FIRST_MS = 1_000;
export const RECONNECT_MAX_MS = 60_000;
/** How long before trying a refused credential again: the person may have stored a new one. */
export const REFUSED_RETRY_MS = 5 * 60_000;
/** How long before asking for the credential again when none is stored: soon, as the person was just told to store one. */
export const NO_SECRET_RETRY_MS = 10_000;

/** How one connection ended: closed or failed (try again soon), or refused (try again much later). */
export interface Ending {
  readonly refused: boolean;
  readonly reason: string;
  /** Whether it got as far as being let in: the next failure waits from the start again. */
  readonly authed: boolean;
}

/** A source's status for `tavi doctor`, changed as it connects, hears and ends. */
export interface SourceStatus {
  get(): SensorSourceStatus;
  set(change: Partial<SensorSourceStatus>): void;
  /** Connected: the reason it was last down is dropped. */
  connected(): void;
}

/** A source's status, connecting at first, for the `sensors` it reads. */
export function sourceStatus(sensors: number): SourceStatus {
  let status: SensorSourceStatus = { state: "connecting", sensors };
  return {
    get: () => ({ ...status }),
    set(change) {
      status = { ...status, ...change };
    },
    connected() {
      const { reason: _reason, ...rest } = status;
      status = { ...rest, state: "connected" };
    },
  };
}

/** Runs `tick` every `ms`, and keeps nothing alive for it. */
export const defaultEvery = (tick: () => void, ms: number): (() => void) => {
  const timer = setInterval(tick, ms);
  timer.unref?.();
  return () => clearInterval(timer);
};

/** Waits `ms`, or less when `signal` aborts. */
export const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

export async function keepConnected(options: {
  readonly signal: AbortSignal;
  /** Reads the credential before each connection; undefined when none is stored. */
  readonly secret: () => Promise<string | undefined>;
  /** Whether a connection needs the credential at all. */
  readonly secretRequired: boolean;
  /** Says why there is no credential, when one is required and none is stored. */
  readonly missingReason: string;
  /** One connection, until it ends or `signal` aborts. */
  readonly once: (secret: string | undefined) => Promise<Ending>;
  /** Set connecting before each connection, and refused or down with its reason as one ends. */
  readonly status: SourceStatus;
  /** What it said goes stale. */
  readonly down: () => void;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  const { signal } = options;
  let wait = RECONNECT_FIRST_MS;
  while (!signal.aborted) {
    options.status.set({ state: "connecting" });
    const secret = await options.secret().catch(() => undefined);
    const missing = options.secretRequired && (secret === undefined || secret === "");
    const ending: Ending = missing ? { refused: true, reason: options.missingReason, authed: false } : await options.once(secret);
    if (signal.aborted) break;
    options.down();
    options.status.set({ state: ending.refused ? "refused" : "down", reason: ending.reason });
    if (ending.authed) wait = RECONNECT_FIRST_MS;
    await options.sleep(missing ? NO_SECRET_RETRY_MS : ending.refused ? REFUSED_RETRY_MS : wait, signal);
    if (!ending.refused) wait = Math.min(RECONNECT_MAX_MS, wait * 2);
  }
  options.down();
}

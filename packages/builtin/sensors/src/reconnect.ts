/**
 * How a way in stays connected: it connects, and when the connection ends it waits and connects again, a little longer each
 * time it fails (`RECONNECT_FIRST_MS` doubled up to `RECONNECT_MAX_MS`), and much longer where it was refused
 * (`REFUSED_RETRY_MS`): somebody has to do something first, and whoever does it starts it anew.
 */

/** The first wait before connecting again, doubled each time it fails, up to `RECONNECT_MAX_MS`. */
export const RECONNECT_FIRST_MS = 1_000;
export const RECONNECT_MAX_MS = 60_000;
export const REFUSED_RETRY_MS = 5 * 60_000;

/** How one connection ended: closed or failed (try again soon), or refused (try again much later). */
export interface Ending {
  readonly refused: boolean;
  readonly reason: string;
  /** Whether it got as far as being let in: the next failure waits from the start again. */
  readonly authed: boolean;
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
  /** One connection, until it ends or `signal` aborts. */
  readonly once: () => Promise<Ending>;
  /** It cannot be reached now: what it said goes stale. */
  readonly down: (reason: string) => void;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  const { signal, once, down, sleep } = options;
  let wait = RECONNECT_FIRST_MS;
  while (!signal.aborted) {
    const ending = await once();
    if (signal.aborted) return;
    down(ending.reason);
    if (ending.authed) wait = RECONNECT_FIRST_MS;
    await sleep(ending.refused ? REFUSED_RETRY_MS : wait, signal);
    if (!ending.refused) wait = Math.min(RECONNECT_MAX_MS, wait * 2);
  }
}

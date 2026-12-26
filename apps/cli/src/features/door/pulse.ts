import type { LinkServerMessage } from "@tavi/contracts";

/** How often a client is pinged, and how long a silent one is taken to be there. */
export interface LinkTimes {
  readonly pingMs: number;
  readonly silentMs: number;
  /** Hears each ping's whole round trip: only a check of a client asks. */
  readonly onTrip?: (ms: number) => void;
}
export const LINK_TIMES: LinkTimes = { pingMs: 5_000, silentMs: 30_000 };

/** Whether a client is still there: it is pinged, and is gone once it has said nothing for too long. */
export interface Pulse {
  /** Something came from it. */
  readonly heard: () => void;
  readonly pong: (n: number) => void;
  /** Half of the last ping's round trip. */
  readonly halfTripMs: () => number;
  readonly stop: () => void;
}

export function openPulse(
  times: LinkTimes,
  send: (ping: Extract<LinkServerMessage, { readonly type: "ping" }>) => void,
  silent: () => void,
): Pulse {
  let last = performance.now();
  let n = 0;
  let halfTripMs = 0;
  /** When each ping not answered yet was sent: no more than a silent client can owe. */
  const pinged = new Map<number, number>();
  const pinging = setInterval(() => {
    const now = performance.now();
    if (now - last > times.silentMs) return silent();
    for (const [sent, at] of pinged) if (now - at > times.silentMs) pinged.delete(sent);
    n = n >= 0xffff_ffff ? 1 : n + 1;
    pinged.set(n, now);
    send({ type: "ping", n });
  }, times.pingMs);
  pinging.unref();
  return {
    heard: () => {
      last = performance.now();
    },
    pong: (answered) => {
      const at = pinged.get(answered);
      if (at !== undefined) {
        const trip = performance.now() - at;
        halfTripMs = trip / 2;
        times.onTrip?.(trip);
      }
      pinged.delete(answered);
    },
    halfTripMs: () => halfTripMs,
    stop: () => clearInterval(pinging),
  };
}

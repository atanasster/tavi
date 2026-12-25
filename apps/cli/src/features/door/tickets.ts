import { randomBytes } from "node:crypto";

import { JOIN_TICKET_MS } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

/** The most that are out at once; one more makes the oldest good for nothing. */
const TICKETS_MAX = 8;

interface Ticket {
  /** Good for one unit, and kept by nobody here. */
  readonly ticket: string;
  readonly expiresAt: number;
}

export interface Tickets {
  readonly make: () => Ticket;
  /** Spends it. Nothing for one that was spent, ran out or was never made here; else how to put it back, for a unit that was not let in after all. */
  readonly take: (ticket: string) => { readonly restore: () => void } | undefined;
  /** None that is out is good any more. */
  readonly clear: () => void;
}

/** The tickets given to units to join with, by their digests and in memory alone: an owner that stops forgets them. */
export function createTickets(now: () => number): Tickets {
  /** By digest, when each runs out; the oldest first. */
  const out = new Map<string, number>();
  return {
    clear: () => out.clear(),
    make: () => {
      for (const [digest, expiresAt] of out) if (expiresAt <= now()) out.delete(digest);
      const [oldest] = out.keys();
      if (out.size >= TICKETS_MAX && oldest !== undefined) out.delete(oldest);
      const ticket = randomBytes(32).toString("hex");
      const expiresAt = now() + JOIN_TICKET_MS;
      out.set(sha256Hex(ticket), expiresAt);
      return { ticket, expiresAt };
    },
    take: (ticket) => {
      const digest = sha256Hex(ticket);
      const expiresAt = out.get(digest);
      out.delete(digest);
      return expiresAt === undefined || expiresAt <= now() ? undefined : { restore: () => void out.set(digest, expiresAt) };
    },
  };
}

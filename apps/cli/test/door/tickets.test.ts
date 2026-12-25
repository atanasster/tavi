import { JOIN_TICKET_MS } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createTickets } from "../../src/features/door/tickets.js";

function tickets() {
  const clock = { now: 1_000 };
  return { clock, tickets: createTickets(() => clock.now) };
}

describe("a ticket to join with", () => {
  it("is good once", () => {
    const { ticket } = tickets().tickets.make();
    expect(ticket).toMatch(/^[0-9a-f]{64}$/);
    const { tickets: other } = tickets();
    expect(other.take(ticket)).toBeUndefined();
    const { tickets: own } = tickets();
    const made = own.make();
    expect(own.take(made.ticket)).toBeDefined();
    expect(own.take(made.ticket)).toBeUndefined();
  });

  it("is good for ten minutes and no longer, put back or not", () => {
    const { clock, tickets: own } = tickets();
    const [first, second] = [own.make(), own.make()];
    expect(first.expiresAt).toBe(1_000 + JOIN_TICKET_MS);
    clock.now = first.expiresAt - 1;
    own.take(first.ticket)?.restore();
    expect(own.take(first.ticket)).toBeDefined();
    own.take(second.ticket)?.restore();
    clock.now = second.expiresAt;
    expect(own.take(second.ticket)).toBeUndefined();
  });

  it("gives way to newer ones, the oldest first, and to a new root", () => {
    const { tickets: own } = tickets();
    const made = Array.from({ length: 9 }, () => own.make().ticket);
    expect(own.take(made[0] ?? "")).toBeUndefined();
    expect(own.take(made[1] ?? "")).toBeDefined();
    own.clear();
    expect(own.take(made[8] ?? "")).toBeUndefined();
  });
});

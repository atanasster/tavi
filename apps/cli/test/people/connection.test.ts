import { IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION } from "@tavi/contracts";
import type { IpcConnection } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { connectionOf, holderOf } from "../../src/features/people/connection.js";

/** A connection that only keeps its subscriptions, and drops one as the transport does. */
function connection() {
  const held = new Map<string, (reason: string) => void>();
  const fake: Pick<IpcConnection, "createSubscription" | "dropSubscription" | "subscriptions"> = {
    createSubscription: ({ subscriptionId, onDropped }) => void held.set(subscriptionId, onDropped),
    dropSubscription: (subscriptionId) => void held.delete(subscriptionId),
    subscriptions: () => [...held.keys()],
  };
  return {
    connection: fake as IpcConnection,
    fallBehind: (subscriptionId: string) => {
      const dropped = held.get(subscriptionId);
      held.delete(subscriptionId);
      dropped?.("BACKLOG");
    },
  };
}

const open = (on: IpcConnection, subscriptionId: string): void =>
  on.createSubscription({ subscriptionId, requestId: `for-${subscriptionId}`, onDropped: () => undefined });

describe("a person's share of a connection", () => {
  it("is the same one each time, and another for somebody else or on another connection", () => {
    const { connection: shared } = connection();
    const sam = connectionOf(shared, "p-sam");
    expect(connectionOf(shared, "p-sam")).toBe(sam);
    expect(connectionOf(shared, "p-ana")).not.toBe(sam);
    expect(connectionOf(connection().connection, "p-sam")).not.toBe(sam);
  });

  it("holds and ends only its own subscriptions, whose holder can be told", () => {
    const { connection: shared, fallBehind } = connection();
    const [sam, ana] = [connectionOf(shared, "p-sam"), connectionOf(shared, "p-ana")];
    open(sam, "one");
    open(sam, "two");
    open(shared, "bridge");
    expect(sam.subscriptions()).toEqual(["one", "two"]);
    expect(ana.subscriptions()).toEqual([]);
    ana.dropSubscription("one");
    ana.dropSubscription("bridge");
    expect(shared.subscriptions()).toEqual(["one", "two", "bridge"]);
    expect(holderOf(shared, "one")).toBe(sam);
    expect(holderOf(shared, "bridge")).toBe(shared);
    expect(holderOf(ana, "one")).toBe(ana);
    fallBehind("one");
    sam.dropSubscription("two");
    expect(sam.subscriptions()).toEqual([]);
    expect(shared.subscriptions()).toEqual(["bridge"]);
  });

  it("is full by itself, never because of somebody else", () => {
    const { connection: shared } = connection();
    const [sam, ana] = [connectionOf(shared, "p-sam"), connectionOf(shared, "p-ana")];
    for (let count = 0; count < IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION; count += 1) open(sam, `sam-${String(count)}`);
    expect(() => open(sam, "one-more")).toThrow(expect.objectContaining({ code: "BUDGET_EXCEEDED" }));
    open(ana, "ana");
    expect(ana.subscriptions()).toEqual(["ana"]);
    sam.dropSubscription("sam-0");
    open(sam, "one-more");
    expect(sam.subscriptions()).toHaveLength(IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION);
  });
});

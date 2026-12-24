import { IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION, TaviError } from "@tavi/contracts";
import type { IpcConnection } from "@tavi/runtime";

/** Each connection's shares, by the person signed in. */
const shares = new WeakMap<IpcConnection, Map<string, IpcConnection>>();

/**
 * One person's share of a connection. Every tab of `tavi ui` is on the bridge's one connection, whoever is signed in on
 * it, and what a command keeps for later — an upload under way, a folder picked, a watch — it keeps by connection. Kept
 * by the share instead, it is that person's: nobody else can name it, use it or crowd it out. The share lives as long as
 * its connection, and holds no more subscriptions than a connection of the person's own would.
 */
export function connectionOf(connection: IpcConnection, principalId: string): IpcConnection {
  let people = shares.get(connection);
  if (people === undefined) {
    people = new Map();
    shares.set(connection, people);
  }
  let share = people.get(principalId);
  if (share === undefined) {
    share = shareOf(connection);
    people.set(principalId, share);
  }
  return share;
}

function shareOf(connection: IpcConnection): IpcConnection {
  const own = new Set<string>();
  return {
    ...connection,
    createSubscription: (input) => {
      if (own.size >= IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION) {
        throw new TaviError(
          "BUDGET_EXCEEDED",
          `you already hold ${String(IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION)} subscriptions; close a tab first`,
        );
      }
      connection.createSubscription({
        ...input,
        onDropped: (reason) => {
          own.delete(input.subscriptionId);
          input.onDropped(reason);
        },
      });
      own.add(input.subscriptionId);
    },
    dropSubscription: (subscriptionId) => {
      if (own.delete(subscriptionId)) connection.dropSubscription(subscriptionId);
    },
    subscriptions: () => [...own],
  };
}

/**
 * The share of `connection` that `subscriptionId` was opened on, else `connection` itself: what the bridge does for a tab
 * it does in nobody's name. It ends a closed one's subscriptions, whose sign-in may be over by then, and acknowledges a
 * live frame a slow one skipped. Asked of a person's share, it is that share, so nobody reaches another's through it.
 */
export function holderOf(connection: IpcConnection, subscriptionId: string): IpcConnection {
  for (const share of shares.get(connection)?.values() ?? []) if (share.subscriptions().includes(subscriptionId)) return share;
  return connection;
}

import { nowTimestamp } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";
import type { DatabaseClient } from "@tavi/runtime";

import { devicesOnceOn } from "../device/holder.js";
import { openAccounts, type Accounts } from "./accounts.js";

/** The accounts of a data directory no owner is serving, for one command. */
export async function withAccounts<T>(store: DatabaseClient, body: (accounts: Accounts) => Promise<T>): Promise<T> {
  const accounts = await openAccounts(store, {
    now: nowTimestamp,
    newId: prefixedId,
    onError: () => undefined,
    devices: async () => await devicesOnceOn(store.asPort().repositories),
  });
  try {
    return await body(accounts);
  } finally {
    accounts.close();
  }
}

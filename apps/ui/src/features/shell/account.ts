import { useEffect } from "react";

import type { PeopleMeResult } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { ask, type Outcome, type SettingsClient } from "../../lib/ipc.js";

/** What the page may do about who it is signed in as; given to it only while the hub is on. */
export interface AccountActions {
  /** Ends this browser's sign-in and leaves for the sign-in page; answers why it could not. */
  readonly signOut: () => Promise<Outcome<string | undefined>>;
}

/**
 * What the page offers whoever it is signed in as. On one person's Tavi, everything; while the hub is on, `known`
 * is false until the owner has said who they are, and nothing of an admin's is offered before that.
 */
export function pageOffers(account: AccountActions | undefined, me: PeopleMeResult | undefined) {
  if (account === undefined) return { known: true, admin: true, primary: true };
  return { known: me !== undefined, admin: me?.person.role === "admin", primary: me?.person.primary === true };
}

/** How long after a failed read of whose page this is the owner is asked again. */
export const ACCOUNT_RETRY_MS = 5_000;

/**
 * Whose page this is, as the owner says: a person signed in, or the main admin on a page opened from a terminal link.
 * `enabled` while there is an owner to ask; one that could not say is asked again, since the page offers nothing of an
 * admin's until it has.
 */
export function useAccount(client: SettingsClient, enabled: boolean) {
  const { data, error, loading, reload } = useLoaded(() => ask<PeopleMeResult>(client, "people", { action: "me" }), [client], { enabled });
  useEffect(() => {
    if (!enabled || loading || error === undefined) return undefined;
    const again = setTimeout(reload, ACCOUNT_RETRY_MS);
    return () => clearTimeout(again);
  }, [enabled, loading, error, reload]);
  return { me: data, error, reload };
}

import type { PeopleMeResult } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { ask, type Outcome, type SettingsClient } from "../../lib/ipc.js";

/** What the page may do about who it is signed in as; given to it only while the hub is on. */
export interface AccountActions {
  /** Ends this browser's sign-in and leaves for the sign-in page; answers why it could not. */
  readonly signOut: () => Promise<Outcome<string | undefined>>;
}

/** Whose page this is, as the owner says: a person signed in, or the main admin on a page opened from a terminal link. */
/** `enabled` while there is an owner to ask: one that could not say is asked again with the next connection. */
export function useAccount(client: SettingsClient, enabled: boolean): PeopleMeResult | undefined {
  return useLoaded(() => ask<PeopleMeResult>(client, "people", { action: "me" }), [client], { enabled }).data;
}

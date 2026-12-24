import { DEFAULT_WORKSPACE_ID } from "@tavi/contracts";
import type { DatabaseClient } from "@tavi/runtime";

import { openHub, type Hub } from "../hub/owner.js";
import { createPeopleOwner, type PeopleOwner } from "./owner.js";
import { openSignIns } from "./sign-ins.js";

export interface AccountsOptions {
  /** The time now, in ISO form. */
  readonly now: () => string;
  readonly newId: (prefix: string) => string;
  readonly onError: (message: string, error: unknown) => void;
}

export interface Accounts {
  readonly hub: Hub;
  readonly people: PeopleOwner;
  readonly close: () => void;
}

/** The household's people, their sign-ins and how they reach Tavi, over one database: the owner's, or a command's with no owner running. */
export async function openAccounts(store: DatabaseClient, { now, newId, onError }: AccountsOptions): Promise<Accounts> {
  const { people } = store.asPort().repositories;
  const workspaceId = DEFAULT_WORKSPACE_ID;
  const signIns = await openSignIns({ people, workspaceId, now: () => Date.parse(now()), newId: () => newId("sign-in"), onError });
  const hub = await openHub({
    settings: {
      get: async (key) => await store.getMeta(key),
      set: async (key, value) => await store.setMeta(key, value, now()),
    },
    people,
    workspaceId,
    signIns,
    onError,
  });
  return {
    hub,
    people: createPeopleOwner({ people, workspaceId, signIns, hub, newId }),
    close: () => {
      hub.close();
      signIns.close();
    },
  };
}

import { DEFAULT_WORKSPACE_ID, type Person } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { DatabaseClient } from "@tavi/runtime";

import { openHub, type Hub, type HubOptions } from "../hub/owner.js";
import type { Tailscale } from "../hub/tailscale.js";
import { createInvites, type Invites } from "./invites.js";
import { createPeopleOwner, type PeopleOwner } from "./owner.js";
import { createPairings } from "./pairing.js";
import { openSignIns } from "./sign-ins.js";

export interface AccountsOptions {
  /** The time now, in ISO form. */
  readonly now: () => string;
  readonly newId: (prefix: string) => string;
  readonly onError: (message: string, error: unknown) => void;
  /** Told once the hub is turned on or off (`HubOptions.onMode`). */
  readonly onMode?: () => Promise<void>;
  /** Told once somebody may act in the home who could not, or no longer may (`PeopleOwnerOptions.onPeople`). */
  readonly onPeople?: () => Promise<void>;
  /** Told once a person's own time zone is another (`PeopleOwnerOptions.onZone`). */
  readonly onZone?: (person: Person) => Promise<void>;
  /** What the devices here answer as once the hub is on (`HubOptions.devices`). */
  readonly devices?: HubOptions["devices"];
  /** This computer's Tailscale; a test passes one of its own. */
  readonly tailscale?: Tailscale;
}

export interface Accounts {
  readonly hub: Hub;
  readonly people: PeopleOwner;
  readonly invites: Invites;
  readonly close: () => void;
}

/** The household's people, their sign-ins and how they reach Tavi, over one database: the owner's, or a command's with no owner running. */
export async function openAccounts(
  store: DatabaseClient,
  { now, newId, onError, onMode, onPeople, onZone, tailscale, devices }: AccountsOptions,
): Promise<Accounts> {
  const { people } = store.asPort().repositories;
  const workspaceId = DEFAULT_WORKSPACE_ID;
  const signIns = await openSignIns({ people, workspaceId, now: () => Date.parse(now()), newId: () => newId("sign-in"), onError });
  const invites = createInvites({ people, workspaceId, signIns, now: () => Date.parse(now()), newId, ...definedOnly({ onPeople }) });
  const pairings = createPairings({ people, workspaceId, signIns, now: () => Date.parse(now()), newId });
  const hub = await openHub({
    settings: {
      get: async (key) => await store.getMeta(key),
      set: async (key, value) => await store.setMeta(key, value, now()),
    },
    people,
    workspaceId,
    signIns,
    onError,
    ...definedOnly({ onMode, tailscale, devices }),
  });
  return {
    hub,
    people: createPeopleOwner({
      people,
      workspaceId,
      signIns,
      invites,
      pairings,
      hub,
      newId,
      onError,
      ...definedOnly({ onPeople, onZone }),
    }),
    invites,
    close: () => {
      hub.close();
      signIns.close();
    },
  };
}

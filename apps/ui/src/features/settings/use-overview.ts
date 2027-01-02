import { useEffect, useRef, useState } from "react";

import type {
  ChannelsPeopleAnswer,
  ConnectableApp,
  HardwareList,
  HardwareUnits,
  HubStatus,
  PeopleListResult,
  ThingsList,
} from "@tavi/contracts";

import { ask, loadPatiently, mapOutcome, type Outcome, type SettingsClient } from "../../lib/ipc.js";
import { appActions } from "../apps/apps-api.js";
import { MAIN_ADMIN, useWorkspace } from "../shell/Workspace.js";
import { askHub } from "../welcome/hub-api.js";
import { request } from "./channels-api.js";
import { loadTarget, type OwnerTarget } from "./models-api.js";

/** What Settings' overview tells of, each part once it is read. */
export interface Overview {
  readonly target?: OwnerTarget;
  readonly apps?: readonly ConnectableApp[];
  readonly devices?: HardwareList["devices"];
  readonly units?: HardwareUnits["units"];
  /** The home's lights, plugs, switches and meters. */
  readonly things?: ThingsList["things"];
  /** The names of those who use this Tavi: whoever signs in, or, with one person, whoever writes on its channels. */
  readonly people?: readonly string[];
  readonly access?: HubStatus;
}

/** What the overview last showed of an owner, and how far down it was: Back returns to the same page, not to an empty one. */
interface Kept {
  readonly workspaceId: string;
  overview: Overview;
  scrolled: number;
}
const kept = new WeakMap<SettingsClient, Kept>();

/**
 * Reads the overview's parts one after another, each shown as it comes: opening Settings never fills the owner's queue.
 * One that cannot be read is left out, since its own page says what is wrong. `keepScroll` and `scrolled` hold how far
 * down the reader was.
 */
export function useOverview({
  admin,
  accounts,
  hardware,
}: {
  readonly admin: boolean;
  /** People sign in to this Tavi. */
  readonly accounts: boolean;
  /** The owner offers small devices. */
  readonly hardware: boolean;
}): { readonly overview: Overview; readonly scrolled: number; readonly keepScroll: (at: number) => void } {
  const { client, workspaceId } = useWorkspace();
  const last = kept.get(client);
  const own = useRef<Kept>(last?.workspaceId === workspaceId ? last : { workspaceId, overview: {}, scrolled: 0 });
  const [overview, setOverview] = useState(own.current.overview);
  useEffect(() => {
    kept.set(client, own.current);
    if (!admin) return undefined;
    let open = true;
    const read = async <Part extends keyof Overview>(
      part: Part,
      load: () => Promise<Outcome<NonNullable<Overview[Part]>>>,
    ): Promise<void> => {
      if (!open) return;
      const answer = await loadPatiently(load);
      if (!open) return;
      const { [part]: _before, ...rest } = own.current.overview;
      own.current.overview = answer.ok ? { ...rest, [part]: answer.value } : rest;
      setOverview(own.current.overview);
    };
    void (async () => {
      await read("target", () => loadTarget(client, workspaceId));
      await read("apps", async () => mapOutcome(await appActions.list(client, workspaceId), ({ apps }) => apps));
      if (hardware) {
        await read("devices", async () =>
          mapOutcome(await ask<HardwareList>(client, "hardware", { action: "list" }), ({ devices }) => devices),
        );
        await read("units", async () =>
          mapOutcome(await ask<HardwareUnits>(client, "hardware", { action: "units" }), ({ units }) => units),
        );
        await read("things", async () => mapOutcome(await ask<ThingsList>(client, "things", { action: "list" }), ({ things }) => things));
      }
      if (accounts) {
        await read("people", async () =>
          mapOutcome(await ask<PeopleListResult>(client, "people", { action: "list" }), ({ people }) =>
            people.filter(({ person }) => person.primary || person.state === "active").map(({ person }) => person.name),
          ),
        );
        await read("access", () => askHub(client, { action: "status" }));
      } else
        await read("people", async () =>
          mapOutcome(await request<ChannelsPeopleAnswer>(client, { action: "people", workspaceId }), ({ people, me = MAIN_ADMIN }) => [
            ...new Map(
              people.flatMap((one) => (one.principalId === me ? [] : [[one.principalId, one.displayName ?? one.principalId]])),
            ).values(),
          ]),
        );
    })();
    return () => {
      open = false;
    };
  }, [client, workspaceId, admin, accounts, hardware]);
  return {
    overview,
    scrolled: own.current.scrolled,
    keepScroll: (at) => {
      own.current.scrolled = at;
    },
  };
}

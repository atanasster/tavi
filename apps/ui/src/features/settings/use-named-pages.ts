import type { HardwareList, PeopleListResult } from "@tavi/contracts";
import { useMemo } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { ask } from "../../lib/ipc.js";
import { appActions } from "../apps/apps-api.js";
import { useWorkspace } from "../shell/Workspace.js";
import type { NamedPage } from "./settings-index.js";

/**
 * The pages that one thing each has, by its name: the connected apps, the home's devices, the people who sign in.
 * They are read once a search begins (`on`).
 */
export function useNamedPages({ on, accounts }: { readonly on: boolean; readonly accounts: boolean }): {
  readonly pages: readonly NamedPage[];
  /** Some are still being read. */
  readonly loading: boolean;
  /** Some could not be read, so that nothing found is not nothing there. */
  readonly failed: boolean;
} {
  const { client, workspaceId } = useWorkspace();
  const apps = useLoaded(() => appActions.list(client, workspaceId), [], { enabled: on });
  const devices = useLoaded(() => ask<HardwareList>(client, "hardware", { action: "list" }), [], { enabled: on });
  const people = useLoaded(() => ask<PeopleListResult>(client, "people", { action: "list" }), [], { enabled: on && accounts });
  const pages = useMemo(
    () => [
      ...(apps.data?.apps ?? []).map(({ appId, name }) => ({ view: "apps", sub: appId, name }) as const),
      ...(devices.data?.devices ?? []).map(({ id, name }) => ({ view: "hardware", sub: id, name }) as const),
      ...(people.data?.people ?? []).map(({ person }) => ({ view: "people", sub: person.principalId, name: person.name }) as const),
    ],
    [apps.data, devices.data, people.data],
  );
  const reads = [apps, devices, ...(accounts ? [people] : [])];
  return {
    pages,
    // Before a first read begins it is as good as under way.
    loading: on && reads.some(({ data, error }) => data === undefined && error === undefined),
    failed: on && reads.some(({ data, error }) => data === undefined && error !== undefined),
  };
}

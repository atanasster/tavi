import type { WorkspaceSettingsRepositoryPort } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import { workspaceLocaleOf } from "../features/channels/channel-words.js";
import { workspaceZoneOf } from "../features/memory/owner.js";

/** In what language and time zone somebody is told of things. */
export interface Reader {
  readonly localeOf: (workspaceId: string) => Promise<Locale>;
  readonly zoneOf: (workspaceId: string) => Promise<string>;
}

/**
 * The language and the time zone of what is the workspace's own principal's: their ideas, and Tavi's own speaker.
 * Their own choice while people sign in here, else the workspace's.
 */
export const mainReader = (
  settings: Pick<WorkspaceSettingsRepositoryPort, "get">,
  access: { readonly resolveWorkspace: (workspaceId: string) => { readonly principalId: string } | undefined },
): Reader => readerFor(settings, (workspaceId) => access.resolveWorkspace(workspaceId)?.principalId);

/** The same for whoever `principalOf` says: the household, which chose none, is told of things in the workspace's. */
export function readerFor(
  settings: Pick<WorkspaceSettingsRepositoryPort, "get">,
  principalOf: (workspaceId: string) => string | undefined,
): Reader {
  return {
    localeOf: async (workspaceId) => await workspaceLocaleOf(settings)(workspaceId, principalOf(workspaceId)),
    zoneOf: async (workspaceId) => await workspaceZoneOf(settings)(workspaceId, principalOf(workspaceId)),
  };
}

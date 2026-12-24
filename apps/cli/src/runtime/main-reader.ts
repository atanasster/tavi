import type { WorkspaceSettingsRepositoryPort } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import { workspaceLocaleOf } from "../features/channels/channel-words.js";
import { workspaceZoneOf } from "../features/memory/owner.js";

/**
 * The language and the time zone of what is the workspace's own principal's: their ideas, and the device with a screen.
 * Their own choice while people sign in here, else the workspace's.
 */
export function mainReader(
  settings: Pick<WorkspaceSettingsRepositoryPort, "get">,
  access: { readonly resolveWorkspace: (workspaceId: string) => { readonly principalId: string } | undefined },
): { readonly localeOf: (workspaceId: string) => Promise<Locale>; readonly zoneOf: (workspaceId: string) => Promise<string> } {
  const principalOf = (workspaceId: string): string | undefined => access.resolveWorkspace(workspaceId)?.principalId;
  return {
    localeOf: async (workspaceId) => await workspaceLocaleOf(settings)(workspaceId, principalOf(workspaceId)),
    zoneOf: async (workspaceId) => await workspaceZoneOf(settings)(workspaceId, principalOf(workspaceId)),
  };
}

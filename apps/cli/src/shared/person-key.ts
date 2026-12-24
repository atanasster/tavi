/** One person of one workspace, or the workspace itself with none named, as the key of a map. */
export const personKey = (workspaceId: string, principalId?: string): string => `${workspaceId}\u0000${principalId ?? ""}`;

import { DEFAULT_WORKSPACE_ID, type PeopleRepositoryPort } from "@tavi/contracts";

/** Where the owner's database keeps whether Tavi is one person's or the household's. */
export const MODE_SETTING = "hub.mode";

/**
 * The people with an account in a workspace, besides the main admin: each acts in it as themselves while the hub is on.
 * With it off their accounts stay, and nobody acts as them.
 */
export async function accountHolders(
  store: { readonly getMeta: (key: string) => Promise<string | undefined> },
  people: Pick<PeopleRepositoryPort, "list">,
  workspaceId: string,
): Promise<readonly string[]> {
  if (workspaceId !== DEFAULT_WORKSPACE_ID || (await store.getMeta(MODE_SETTING)) !== "hub") return [];
  return (await people.list(workspaceId))
    .filter((person) => !person.primary && person.state === "active")
    .map((person) => person.principalId);
}

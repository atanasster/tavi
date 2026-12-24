import { DEFAULT_WORKSPACE_ID, type PeopleRepositoryPort } from "@tavi/contracts";

/** Where the owner's database keeps whether Tavi is one person's or the household's. */
export const MODE_SETTING = "hub.mode";

interface ModeStore {
  readonly getMeta: (key: string) => Promise<string | undefined>;
}

/** Whether `principalId` may do what is an admin's in the household; with the hub off there is no household to protect. */
export async function mayAdminister(
  store: ModeStore,
  people: Pick<PeopleRepositoryPort, "get">,
  workspaceId: string,
  principalId: string,
): Promise<boolean> {
  if ((await store.getMeta(MODE_SETTING)) !== "hub") return true;
  return (await people.get(workspaceId, principalId))?.role === "admin";
}

/**
 * The people with an account in a workspace, besides the main admin: each acts in it as themselves while the hub is on.
 * With it off their accounts stay, and nobody acts as them.
 */
export async function accountHolders(
  store: ModeStore,
  people: Pick<PeopleRepositoryPort, "list">,
  workspaceId: string,
): Promise<readonly string[]> {
  if (workspaceId !== DEFAULT_WORKSPACE_ID || (await store.getMeta(MODE_SETTING)) !== "hub") return [];
  return (await people.list(workspaceId))
    .filter((person) => !person.primary && person.state === "active")
    .map((person) => person.principalId);
}

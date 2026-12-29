import { DEFAULT_WORKSPACE_ID, HUB_MODE_KEY, isHousehold, type PeopleRepositoryPort } from "@tavi/contracts";
import type { HomeNow } from "../device/holder.js";

interface ModeStore {
  readonly getMeta: (key: string) => Promise<string | undefined>;
}

/** Whether several people have an account here, or may: Tavi is the household's hub. */
export const accountsAreOn = async (store: ModeStore): Promise<boolean> => (await store.getMeta(HUB_MODE_KEY)) === "hub";

/**
 * Whether `principalId` may do what is an admin's in the household; with the hub off there is no household to protect.
 * What a device in a shared room answers as (`HOUSEHOLD_PRINCIPAL_ID`) never may: anybody can stand in front of it.
 */
export async function mayAdminister(
  store: ModeStore,
  people: Pick<PeopleRepositoryPort, "get">,
  workspaceId: string,
  principalId: string,
): Promise<boolean> {
  if (isHousehold(principalId)) return false;
  if (!(await accountsAreOn(store))) return true;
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
  if (workspaceId !== DEFAULT_WORKSPACE_ID || !(await accountsAreOn(store))) return [];
  return (await people.list(workspaceId))
    .filter((person) => !person.primary && person.state === "active")
    .map((person) => person.principalId);
}

/** Who is at home, as it is kept: for whatever asks whom a device answers as while no owner runs. */
export async function homeOnDisk(store: ModeStore, people: Pick<PeopleRepositoryPort, "list">): Promise<HomeNow> {
  const mainPerson = (await people.list(DEFAULT_WORKSPACE_ID)).find(({ primary }) => primary)?.principalId ?? "operator";
  const others = await accountHolders(store, people, DEFAULT_WORKSPACE_ID);
  return {
    mainPerson,
    accountsOn: await accountsAreOn(store),
    isHere: (person) => person === mainPerson || others.includes(person),
  };
}

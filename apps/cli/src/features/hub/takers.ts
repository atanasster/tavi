import {
  DEFAULT_WORKSPACE_ID,
  isHousehold,
  keyedError,
  personNameKey,
  type DeviceTakers,
  type PeopleRepositoryPort,
} from "@tavi/contracts";

/** Who a device or a room could be given to beside the household: with no accounts, the main admin alone. */
export async function takersOf(accountsOn: boolean, people: Pick<PeopleRepositoryPort, "list">): Promise<DeviceTakers> {
  return {
    accountsOn,
    people: (await people.list(DEFAULT_WORKSPACE_ID))
      .filter(({ primary, state }) => primary || (accountsOn && state === "active"))
      .map(({ principalId: id, name }) => ({ id, name })),
  };
}

/** Whom a person means: `household`, or one of `people` by their id or name. */
export function takerMeant({ people }: Pick<DeviceTakers, "people">, who: string): string {
  if (isHousehold(who) || people.some(({ id }) => id === who)) return who;
  const key = personNameKey(who);
  const named = people.find(({ name }) => personNameKey(name) === key);
  if (named === undefined) throw keyedError("NOT_FOUND", "error.hardware.nobodyToGive");
  return named.id;
}

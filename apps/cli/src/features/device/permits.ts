import {
  DEFAULT_WORKSPACE_ID,
  deviceKey,
  keyedError,
  personNameKey,
  PERMITS_AT_FIRST,
  permitsWhole,
  samePermitHolder,
  type DeviceRecord,
  type HardwarePermit,
  type Permit,
  type PermitHolder,
  type Person,
  type PersistenceRepositories,
} from "@tavi/contracts";

/** Who is in the household, and which of their chats may reach which device. */
export type PermitRepositories = Pick<PersistenceRepositories, "people" | "permits">;

/**
 * An admin who is here, whether or not they have a sign-in: the one of a home that is not shared has none. A member's
 * chats reach none of the home's devices, whatever was given when they were an admin.
 */
export const reachesDevices = (person: Person | undefined): boolean => person?.role === "admin" && person.state !== "removed";

/** What a holder may do: a device is always told of itself, and of who is there only as another is, by a permit. */
export const permittedOn = (holder: PermitHolder, device: string, held: readonly Permit[]): readonly Permit[] =>
  permitsWhole(holder.kind === "device" && holder.id === device ? [...PERMITS_AT_FIRST, ...held] : held);

/** Everybody who could be given a permit for `device`, with what they may do now: each admin, each other device, and itself. */
export async function permitsOf(
  { people, permits }: PermitRepositories,
  devices: readonly DeviceRecord[],
  device: string,
): Promise<readonly HardwarePermit[]> {
  const held = (await permits.list()).filter((one) => one.device === device);
  const holders: readonly (readonly [PermitHolder, string])[] = [
    ...(await people.list(DEFAULT_WORKSPACE_ID))
      .filter(reachesDevices)
      .map(({ principalId, name }) => [{ kind: "person", id: principalId }, name] as const),
    ...devices.map(({ id, name }) => [{ kind: "device", id }, name] as const),
  ];
  return holders.map(([holder, name]) => ({
    holder,
    name,
    can: [...permittedOn(holder, device, held.find((one) => samePermitHolder(one.holder, holder))?.can ?? [])],
  }));
}

const written = ({ kind, id }: PermitHolder): string => `${kind}:${id}`;

/** The one a person means: as `person:<id>` or `device:<id>`, or by the name of an admin, or the name, handle or id of a device. */
function holderOf(who: string, holders: readonly HardwarePermit[], devices: readonly DeviceRecord[]): PermitHolder {
  const exact = holders.find(({ holder }) => written(holder) === who);
  if (exact !== undefined) return exact.holder;
  const meant = holders.filter(({ holder, name }) => {
    if (holder.kind === "person") return personNameKey(name) === personNameKey(who);
    const handle = devices.find(({ id }) => id === holder.id)?.handle ?? holder.id;
    return [holder.id, handle, name].some((one) => deviceKey(one) === deviceKey(who));
  });
  const [one, another] = meant;
  if (one === undefined) throw keyedError("NOT_FOUND", "error.hardware.noHolder", { who });
  if (another !== undefined)
    throw keyedError("CONFLICT", "error.hardware.whichHolder", { who, which: meant.map(({ holder }) => written(holder)).join(", ") });
  return one.holder;
}

/** Says what the chats of `who` may do with `device` from now on, and answers as `permitsOf` does. */
export async function setPermit(
  repositories: PermitRepositories,
  devices: readonly DeviceRecord[],
  { device, who, can }: { readonly device: string; readonly who: string; readonly can: readonly Permit[] },
  now: string,
): Promise<readonly HardwarePermit[]> {
  const holder = holderOf(who, await permitsOf(repositories, devices, device), devices);
  await repositories.permits.set({ holder, device, can: [...can] }, now);
  return await permitsOf(repositories, devices, device);
}

import {
  DEFAULT_WORKSPACE_ID,
  deviceKey,
  keyedError,
  personNameKey,
  PERMITS_AT_FIRST,
  PERMITS_FOR_MEMBERS,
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
 * chats reach none of the home's devices, whatever was given when they were an admin. An admin may let one hear of a
 * device's faults, and of nothing else (`PERMITS_FOR_MEMBERS`).
 */
export const reachesDevices = (person: Person | undefined): boolean => person?.role === "admin" && person.state !== "removed";

/** Somebody of the household who is no admin. */
export const isMember = (person: Person | undefined): boolean => person?.role === "member" && person.state !== "removed";

/** What a holder may do: a device is always told of itself, and of who is there only as another is, by a permit. */
export const permittedOn = (holder: PermitHolder, device: string, held: readonly Permit[]): readonly Permit[] =>
  permitsWhole(holder.kind === "device" && holder.id === device ? [...PERMITS_AT_FIRST, ...held] : held);

/**
 * Everybody who could be given a permit for `device`, with what they may do now: each admin, each other device, itself, and
 * each member where it says which faults it has.
 */
export async function permitsOf(
  { people, permits }: PermitRepositories,
  devices: readonly DeviceRecord[],
  { id: device, hasFaults }: { readonly id: string; readonly hasFaults: boolean },
): Promise<readonly HardwarePermit[]> {
  const held = (await permits.list()).filter((one) => one.device === device);
  const heldBy = (holder: PermitHolder): readonly Permit[] => held.find((one) => samePermitHolder(one.holder, holder))?.can ?? [];
  const household = await people.list(DEFAULT_WORKSPACE_ID);
  const holders: readonly (readonly [PermitHolder, string])[] = [
    ...household.filter(reachesDevices).map(({ principalId, name }) => [{ kind: "person", id: principalId }, name] as const),
    ...devices.map(({ id, name }) => [{ kind: "device", id }, name] as const),
  ];
  return [
    ...holders.map(([holder, name]) => ({ holder, name, can: [...permittedOn(holder, device, heldBy(holder))] })),
    ...(hasFaults ? household.filter(isMember) : []).map(({ principalId: id, name }): HardwarePermit => {
      const holder: PermitHolder = { kind: "person", id };
      return { holder, name, can: heldBy(holder).filter((one) => PERMITS_FOR_MEMBERS.includes(one)), member: true };
    }),
  ];
}

const written = ({ kind, id }: PermitHolder): string => `${kind}:${id}`;

/** The one a person means: as `person:<id>` or `device:<id>`, or by the name of a person, or the name, handle or id of a device. */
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
  {
    device,
    who,
    can,
  }: {
    readonly device: { readonly id: string; readonly hasFaults: boolean };
    readonly who: string;
    readonly can: readonly Permit[];
  },
  now: string,
): Promise<readonly HardwarePermit[]> {
  const holders = await permitsOf(repositories, devices, device);
  const holder = holderOf(who, holders, devices);
  const { member, name } = holders.find((one) => samePermitHolder(one.holder, holder)) ?? {};
  if (member === true && can.some((one) => !PERMITS_FOR_MEMBERS.includes(one)))
    throw keyedError("CONFLICT", "error.hardware.memberFaultsAlone", { who: name ?? who });
  await repositories.permits.set({ holder, device: device.id, can: [...can] }, now);
  return await permitsOf(repositories, devices, device);
}

import {
  DEFAULT_WORKSPACE_ID,
  HOUSEHOLD_PRINCIPAL_ID,
  isHousehold,
  keyedError,
  type DeviceRecord,
  type HubStatus,
  type PersistencePort,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { DeviceRegistry } from "./registry.js";

/**
 * Whom a device answers as, one served by name or Tavi's own: whose chat it speaks in, and with it whose memory, reminders, folders and
 * accounts it has. Every lookup of that is made here, and none goes to the main admin past it: whoever stands in front
 * of a device in a shared room would be answered as the main admin.
 */

/** The owner's own device: the speaker, screens and motors of the computer that Tavi runs on. No named device has such an id. */
export const OWN_DEVICE = ":own";

/** Who is at home, as far as it decides whom a device answers as. */
export interface HomeNow {
  /** Whoever set Tavi up. */
  readonly mainPerson: string;
  /** Whether people have accounts here (`tavi hub on`). */
  readonly accountsOn: boolean;
  /** Whether a person still acts here. */
  readonly isHere: (principalId: string) => boolean;
}

/**
 * Whom a device answers as now. With no accounts Tavi is one person's, and so is what a person was given before. With
 * accounts, a device nobody said anything of is the household's, and so is that of somebody who was taken out.
 */
export function holderOfDevice({ belongsTo }: Pick<DeviceRecord, "belongsTo">, { mainPerson, accountsOn, isHere }: HomeNow): string {
  if (isHousehold(belongsTo ?? undefined)) return HOUSEHOLD_PRINCIPAL_ID;
  if (!accountsOn) return mainPerson;
  return belongsTo !== null && isHere(belongsTo) ? belongsTo : HOUSEHOLD_PRINCIPAL_ID;
}

/**
 * Whom Tavi's own device answers as: the household once people have accounts, for it stands in a room as any other does.
 * It is in no list of devices, so nobody can say that it is one person's.
 */
const holderOfOwn = ({ mainPerson, accountsOn }: HomeNow): string => (accountsOn ? HOUSEHOLD_PRINCIPAL_ID : mainPerson);

/**
 * What each device here answers as once people have accounts, as `HubStatus.devices` has it: said before they do. Only an
 * owner that runs knows whether Tavi has a device of its own (`hasOwn`).
 */
export async function devicesOnceOn(
  { devices, people }: Pick<PersistencePort["repositories"], "devices" | "people">,
  hasOwn = false,
): Promise<NonNullable<HubStatus["devices"]>> {
  const here = (await people.list(DEFAULT_WORKSPACE_ID)).filter(({ primary, state }) => primary || state === "active");
  const nameOf = (id: string): string | undefined => here.find(({ principalId }) => principalId === id)?.name;
  const then: HomeNow = {
    mainPerson: here.find(({ primary }) => primary)?.principalId ?? "",
    accountsOn: true,
    isHere: (id) => nameOf(id) !== undefined,
  };
  return [
    ...(await devices.list()).map((device) => ({ name: device.name, ...definedOnly({ of: nameOf(holderOfDevice(device, then)) }) })),
    ...(hasOwn ? [{}] : []),
  ];
}

/** Whom each device answers as, as it is at each call. */
export interface DeviceHolders {
  /** Nobody for one that is not a device of this home. `OWN_DEVICE` is Tavi's own; where it has none, whoever set Tavi up. */
  readonly of: (deviceId: string) => string | undefined;
  /** Whether any device answers as the household: only then is there anything of the household's to look after. */
  readonly anyHousehold: () => boolean;
  /** Who is at home was read again: whoever hears of it is told of each device that answers as somebody else since. */
  readonly settle: () => void;
  /** Called with the id of a device that answers as somebody else from now on. Answers how to hear no more. */
  readonly onChange: (listener: (deviceId: string) => void) => () => void;
}

export function deviceHolders(
  registry: Pick<DeviceRegistry, "get" | "list">,
  home: () => HomeNow,
  failed: (deviceId: string, error: unknown) => void,
  /** Whether Tavi runs on a device of its own (`--profile device`). */
  hasOwn = false,
): DeviceHolders {
  const listeners = new Set<(deviceId: string) => void>();
  const read = (): Map<string, string> => {
    const now = home();
    const named = registry.list().map((device) => [device.id, holderOfDevice(device, now)] as const);
    return new Map(hasOwn ? [...named, [OWN_DEVICE, holderOfOwn(now)]] : named);
  };
  let known = read();
  return {
    of: (deviceId) => {
      if (deviceId === OWN_DEVICE) return hasOwn ? holderOfOwn(home()) : home().mainPerson;
      const device = registry.get(deviceId);
      return device === undefined ? undefined : holderOfDevice(device, home());
    },
    anyHousehold: () => [...read().values()].some(isHousehold),
    settle: () => {
      const before = known;
      known = read();
      for (const [deviceId, holder] of known) {
        const was = before.get(deviceId);
        if (was === undefined || was === holder) continue;
        for (const listener of [...listeners])
          try {
            listener(deviceId);
          } catch (error) {
            failed(deviceId, error);
          }
      }
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** What giving a device to somebody needs of the owner. */
export interface GiveDevice {
  readonly registry: Pick<DeviceRegistry, "get" | "belongs">;
  /** Whether a person may be given one: somebody with an account here, or the main admin. */
  readonly isHere: (principalId: string) => boolean;
  /** Whether a turn runs, or waits for somebody, in the chat the device speaks in now. */
  readonly answersNow: (deviceId: string) => Promise<boolean>;
}

/**
 * Says whose a device is: a person's, the household's, or with null nobody's in particular. Not while it answers: the
 * rest of that answer would be said, and what it does be done, for whoever has the device by then.
 */
export async function giveDevice({ registry, isHere, answersNow }: GiveDevice, id: string, to: string | null): Promise<DeviceRecord> {
  const device = registry.get(id);
  if (device === undefined) throw keyedError("NOT_FOUND", "error.hardware.unknown", { id });
  if (to !== null && !isHousehold(to) && !isHere(to)) throw keyedError("NOT_FOUND", "error.hardware.nobodyToGive");
  if (device.belongsTo === to) return device;
  if (await answersNow(id)) throw keyedError("CONFLICT", "error.hardware.answering", { name: device.name });
  return await registry.belongs(id, to);
}

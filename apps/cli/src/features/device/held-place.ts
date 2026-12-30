import type { HeldPlace, PersistencePort } from "@tavi/contracts";

import { homeOnDisk } from "../hub/mode.js";
import { holderOfDevice } from "./holder.js";

/** Whom a device answers as now; nobody for one that is not there. */
export type HolderOf = (deviceId: string) => string | undefined | Promise<string | undefined>;

/**
 * The place whose purpose the turns of chat `taskId` run under. A device that is somebody else's now is not the place of
 * the chat that its last holder had there, though nothing newer was said to it: that chat keeps its own instructions.
 */
export async function heldPlaceOf(
  placePurposes: Pick<PersistencePort["repositories"]["placePurposes"], "placeOf">,
  holderOf: HolderOf,
  taskId: string,
): Promise<HeldPlace | undefined> {
  const place = await placePurposes.placeOf(taskId);
  return place?.kind === "device" && (await holderOf(place.id)) !== place.principalId ? undefined : place;
}

/** Whom each device answers as, as it is kept, for what asks while no owner runs. */
export async function holdersOnDisk(
  store: Parameters<typeof homeOnDisk>[0],
  { devices, people }: Pick<PersistencePort["repositories"], "devices" | "people">,
): Promise<HolderOf> {
  const home = await homeOnDisk(store, people);
  return async (deviceId) => {
    const device = await devices.get(deviceId);
    return device === undefined ? undefined : holderOfDevice(device, home);
  };
}

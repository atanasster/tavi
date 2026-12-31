import type { AsyncPersistenceRepositories } from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";

import { withStore } from "../../src/cli/store.js";
import { roomIn } from "../../src/features/sensor/home-rooms.js";
import type { DeviceRooms } from "../../src/features/sensor/change-home.js";
import { openDeviceRegistry, type DeviceRegistry, type DeviceRegistryOptions } from "../../src/features/device/registry.js";

/** A home that has every room that is named. */
export const ANY_ROOMS: DeviceRooms = {
  names: async () => ["Hall"],
  meant: async (said) => roomIn({ rooms: [] }, said).name,
  check: async (said) => void roomIn({ rooms: [] }, said),
};

/** Runs `work` on the devices of `directory`, while no owner has it. */
export async function withDevices<T>(
  directory: string,
  work: (devices: DeviceRegistry, repositories: AsyncPersistenceRepositories) => Promise<T> | T,
  hears: Partial<Pick<DeviceRegistryOptions, "onUnreadable" | "warn">> = {},
): Promise<T> {
  return await withStore(
    directory,
    async (store) =>
      await work(
        await openDeviceRegistry({
          repository: store.asPort().repositories.devices,
          settings: store,
          people: store.asPort().repositories.people,
          chats: store.asPort().repositories.chatReach,
          dataDirectory: directory,
          now: nowTimestamp,
          onUnreadable: (error) => {
            throw error;
          },
          warn: (message) => {
            throw new Error(message);
          },
          ...hears,
        }),
        store.asPort().repositories,
      ),
    undefined,
    "in-process",
  );
}

/** Adds each device before an owner starts, by its id or its id and name; those of `approving` may approve on their screens. */
export async function addDevices(
  directory: string,
  devices: readonly (string | readonly [id: string, name: string])[],
  approving: readonly string[] = [],
  /** Who lets them in, whose chats may read them from then on. */
  by?: string,
): Promise<void> {
  await withDevices(directory, async (registry) => {
    for (const device of devices) {
      const [id, name] = typeof device === "string" ? [device] : device;
      await registry.add(id, name, by);
    }
    for (const id of approving) await registry.setApprovals(id, true);
  });
}

/** A computer with no serial port. */
export const NO_PORTS = { free: async () => [], same: async () => undefined, own: [] };

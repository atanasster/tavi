import { errorMessage } from "@tavi/contracts/util";
import { serialLock } from "@tavi/node-kit";

import type { DeviceRegistry } from "../features/device/registry.js";
import type { DeviceEndpoint } from "./device-endpoint.js";

/** The endpoints of the devices served by name: each is open from when the device is added until it is taken out. */
export interface NamedEndpoints {
  readonly all: () => readonly DeviceEndpoint[];
  readonly has: (id: string) => boolean;
  /** No endpoint is opened from now on. Those that are open stay so until their owner closes them. */
  readonly stop: () => void;
}

/**
 * Opens an endpoint for each device there is, and follows the registry from then on. One that cannot be opened is left
 * out with a warning: the owner's chats never wait on a device.
 */
export async function openNamedEndpoints(
  registry: DeviceRegistry,
  open: (id: string) => Promise<DeviceEndpoint>,
  warn: (message: string, fields: Record<string, unknown>) => void,
): Promise<NamedEndpoints> {
  const opened = new Map<string, DeviceEndpoint>();
  // Whoever changes the registry waits for this, and never the other way round.
  const alone = serialLock();
  let stopped = false;
  const add = async (id: string): Promise<void> => {
    if (stopped) return;
    try {
      const endpoint = await open(id);
      opened.set(id, endpoint);
      if (stopped) await close(id);
    } catch (error) {
      warn("a device is not served: its endpoint could not be opened", { device: id, error: errorMessage(error) });
    }
  };
  const close = async (id: string): Promise<void> => {
    const endpoint = opened.get(id);
    try {
      endpoint?.clear();
    } finally {
      await endpoint?.server.close();
      opened.delete(id);
    }
  };
  registry.onChange(async ({ kind, device }) => {
    if (kind === "added") await alone(async () => await add(device.id));
    if (kind === "removed")
      await alone(async () => {
        if (!stopped) await close(device.id);
      });
  });
  for (const { id } of registry.list())
    await alone(async () => {
      // One may have been taken out, or added again, since the list was read.
      if (registry.get(id) !== undefined && !opened.has(id)) await add(id);
    });
  return {
    all: () => [...opened.values()],
    has: (id) => opened.has(id),
    stop: () => {
      stopped = true;
    },
  };
}

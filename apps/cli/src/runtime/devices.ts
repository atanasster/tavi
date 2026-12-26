import { errorMessage } from "@tavi/contracts/util";

import { openDeviceRegistry } from "../features/device/registry.js";
import type { MemoryContext } from "./memory.js";

/** The devices served by name: what the turns, the cards and the endpoints read of them. */
export async function composeDevices({ store, persistencePort, options, clock, logger }: MemoryContext) {
  return {
    devices: await openDeviceRegistry({
      repository: persistencePort.repositories.devices,
      settings: store,
      people: persistencePort.repositories.people,
      chats: persistencePort.repositories.chatReach,
      dataDirectory: options.dataDirectory,
      now: () => clock.now(),
      onUnreadable: (error) =>
        logger.warn("the devices an earlier release listed were not taken over: they are looked for at the next start", {
          error: errorMessage(error),
        }),
      warn: (message, fields) => logger.warn(message, fields),
    }),
  };
}

export type DevicesContext = MemoryContext & Awaited<ReturnType<typeof composeDevices>>;

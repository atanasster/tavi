import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { namedDeviceStateFolder } from "../../src/features/device/named.js";
import type { DeviceEndpoint } from "../../src/server/device-endpoint.js";
import { openNamedEndpoints } from "../../src/server/named-endpoints.js";
import { withDevices } from "../support/named-devices.js";

const directories = temporaryDirectories({ prefix: "tavi-endpoints-" });
afterEach(() => directories.cleanup());

/** Endpoints that only say which of them listen. */
function endpoints({ clear = () => {} }: { clear?: () => void } = {}) {
  const listening = new Set<string>();
  let hold = Promise.resolve();
  const open = async (id: string): Promise<DeviceEndpoint> => {
    await hold;
    if (listening.has(id)) throw new Error("in use");
    listening.add(id);
    return { endpoint: id, clear, server: { close: async () => void listening.delete(id) } } as unknown as DeviceEndpoint;
  };
  return { listening, open, holding: (until: Promise<void>) => (hold = until) };
}

describe("the endpoints of the devices served by name", () => {
  it("does not leave one open for a device taken out while it was being opened", async () => {
    await withDevices(directories.create(), async (devices) => {
      await devices.add("hall");
      await devices.add("kitchen");
      const { listening, open, holding } = endpoints();
      let go = (): void => {};
      holding(new Promise((resolve) => (go = resolve)));
      const warned: unknown[] = [];
      const opening = openNamedEndpoints(devices, open, (_message, fields) => warned.push(fields));
      await delay(5);
      const removed = devices.remove("hall").then(async () => await devices.remove("kitchen"));
      go();
      const all = await opening;
      await removed;
      expect([...listening]).toEqual([]);
      await devices.add("hall");
      expect([[...listening], all.has("hall"), warned]).toEqual([["hall"], true, []]);
      // From here on whoever holds them closes them.
      all.stop();
      await devices.add("attic");
      await devices.remove("hall");
      expect([...listening]).toEqual(["hall"]);
    });
  });

  it("closes one whose folder could not be cleared, and keeps nothing of its device for the next", async () => {
    const directory = directories.create();
    const warned: string[] = [];
    await withDevices(
      directory,
      async (devices) => {
        const { listening, open } = endpoints({
          clear: () => {
            throw new Error("EACCES");
          },
        });
        await devices.add("hall");
        const all = await openNamedEndpoints(devices, open, () => {});
        const folder = namedDeviceStateFolder(directory, "hall");
        const chat = join(folder, "chat.json");
        mkdirSync(folder, { recursive: true });
        writeFileSync(chat, "{}");
        expect((await devices.remove("hall")).id).toBe("hall");
        expect([[...listening], all.all().length, existsSync(chat)]).toEqual([[], 0, false]);
        // As a removal that was cut short leaves it.
        mkdirSync(folder, { recursive: true });
        writeFileSync(chat, "{}");
        await devices.add("hall");
        expect(existsSync(chat)).toBe(false);
      },
      { warn: (message) => warned.push(message) },
    );
    expect(warned).toEqual(["not all that follows a device took up its change"]);
  });
});

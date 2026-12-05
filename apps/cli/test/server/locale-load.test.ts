import type { IpcClient } from "@tavi/runtime";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The owner loads a language only once a workspace speaks it: an English owner starts with English alone, and a
 * workspace switched to Bulgarian is answered in Bulgarian from that moment, with no restart. The owner and the
 * module that holds the loaded languages are imported afresh, past the languages every test file starts with.
 */

const directories = temporaryDirectories();
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  directories.cleanup();
});

describe("the owner's languages", () => {
  it("starts in English alone, and loads Bulgarian when a workspace switches to it", async () => {
    vi.resetModules();
    const { coreIn, coreLocaleLoaded } = await import("@tavi/contracts/locales/core-server");
    const { createIpcClient } = await import("@tavi/runtime");
    const { findLiveOwner } = await import("../../src/server/serve.js");
    const { fixtureOwners } = await import("../support/serve-fixture.js");
    const owners = fixtureOwners();
    cleanups.push(owners.stopAll);
    const directory = directories.create("tavi-locale-load-");
    await owners.start(directory);
    const discovered = await findLiveOwner(directory);
    if (discovered === undefined) throw new Error("serve did not publish discovery");
    const client: IpcClient = await createIpcClient(discovered);
    cleanups.push(() => client.close());

    expect(coreLocaleLoaded("bg")).toBe(false);
    const set = await client.request("workspace-settings", { action: "set", key: "locale", value: "bg" }, "language");
    expect(set.ok).toBe(true);
    // Loaded before the write was answered: whatever the owner says next is said in Bulgarian.
    expect(coreLocaleLoaded("bg")).toBe(true);
    expect(coreIn("bg")("channel.approval.word.approve")).toBe("одобри");
  });
});

describe("a device's languages", () => {
  /** A fresh owner module and language holder, and a device command whose workspace speaks English. */
  async function freshDevice() {
    vi.resetModules();
    const core = await import("@tavi/contracts/locales/core-server");
    const { deviceCommand } = await import("../../src/features/device/owner.js");
    // Only the workspace and its language are read before the languages load; the rest of a command's work fails here.
    const deps = new Proxy(
      { workspaceId: "default", principalId: "operator", localeOf: async () => "en" as const },
      {
        get: (target, key) =>
          key in target
            ? target[key as keyof typeof target]
            : () => {
                throw new Error(`not needed: ${String(key)}`);
              },
      },
    ) as unknown as Parameters<typeof deviceCommand>[0];
    const run = async (payload: Parameters<typeof deviceCommand>[1]): Promise<void> => {
      await deviceCommand(deps, payload).catch(() => undefined);
    };
    return { core, run };
  }

  it("loads the language a device heard, before it is answered", async () => {
    const { core, run } = await freshDevice();
    expect(core.coreLocaleLoaded("bg")).toBe(false);
    await run({ action: "wake" });
    expect(core.coreLocaleLoaded("bg")).toBe(false);
    await run({ action: "wake", lang: "bg" });
    expect(core.coreLocaleLoaded("bg")).toBe(true);
  });

  it("loads every language for the settings, whose fillers the device says in each", async () => {
    const { core, run } = await freshDevice();
    await run({ action: "settings" });
    expect(core.coreLocaleLoaded("bg")).toBe(true);
  });
});

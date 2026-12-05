import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The owner's `core` words load a language only once something speaks it: English is always there, and another
 * language reads as English until `loadCoreLocale` has loaded it.
 */

type CoreServer = typeof import("../src/locales/core-server.js");

/** A fresh copy of the module, nothing loaded but English. */
async function fresh(): Promise<CoreServer> {
  vi.resetModules();
  return await import("../src/locales/core-server.js");
}

const KEY = "channel.approval.word.approve";

describe("the owner's core words, by language", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("speaks English from the start, and a language not loaded as English", async () => {
    const core = await fresh();
    expect(core.coreLocaleLoaded("en")).toBe(true);
    expect(core.coreLocaleLoaded("bg")).toBe(false);
    expect(core.coreIn("bg")(KEY)).toBe(core.coreIn("en")(KEY));
  });

  it("speaks a language once it is loaded, loading it once however often it is asked", async () => {
    const core = await fresh();
    const first = core.loadCoreLocale("bg");
    expect(core.loadCoreLocale("bg")).toBe(first);
    await core.loadCoreLocales(["bg", "en", "bg"]);
    expect(core.coreLocaleLoaded("bg")).toBe(true);
    expect(core.coreIn("bg")(KEY)).toBe("одобри");
  });

  it("starts a language's load when its words are asked for before it is loaded", async () => {
    const core = await fresh();
    expect(core.coreIn("bg")(KEY)).toBe("approve");
    await vi.waitFor(() => expect(core.coreLocaleLoaded("bg")).toBe(true));
    expect(core.coreIn("bg")(KEY)).toBe("одобри");
  });
});

import { describe, expect, it } from "vitest";

import type { BrowserChromium } from "../../src/features/browser/lazy.js";
import { chromiumStateOf } from "../../src/runtime/browser.js";

/**
 * What `tavi doctor` says of the browser's Chromium: there, or what installs what is missing — the pack, Playwright
 * (by its range), its Chromium, or on Linux the system libraries it lacks (SER8 AI-6, INST-9).
 */

const module = (overrides: Partial<BrowserChromium> = {}): BrowserChromium =>
  ({
    chromiumInstalled: async () => true,
    chromiumExecutablePath: async () => "/pw/chromium-1260/chrome-linux/chrome",
    missingLibrariesOf: async () => [],
    missingLibrariesMessage: (libraries: readonly string[]) => `lacks ${libraries.join(", ")}`,
    playwrightInstalled: () => true,
    playwrightRenderCapabilities: () => ({ available: true, provider: "playwright", detail: "" }),
    chromiumMissingMessage: () => "install its Chromium",
    PLAYWRIGHT_MISSING_MESSAGE: "install Playwright@range",
    ...overrides,
  }) as BrowserChromium;

describe("the browser's Chromium as doctor says it", () => {
  it("is installed when there to launch with every library, and for a browser handed in", async () => {
    expect(await chromiumStateOf(module(), async () => true)).toEqual({ chromium: "installed" });
    expect(await chromiumStateOf(undefined, undefined)).toEqual({ chromium: "installed" });
  });

  it("is downloaded at its first use where it is offered without one", async () => {
    expect(
      await chromiumStateOf(
        module(),
        async () => true,
        () => true,
      ),
    ).toEqual({ chromium: "at-first-use" });
  });

  it("names the libraries an installed Chromium lacks", async () => {
    const lacking = module({ missingLibrariesOf: async () => ["libnspr4.so", "libnss3.so"] });
    expect(await chromiumStateOf(lacking, async () => true)).toEqual({
      chromium: "missing-libraries",
      install: "lacks libnspr4.so, libnss3.so",
    });
  });

  it("names Playwright when it is missing, and Chromium only when Playwright is there", async () => {
    expect(await chromiumStateOf(module({ playwrightInstalled: () => false }), async () => false)).toEqual({
      chromium: "missing",
      install: "install Playwright@range",
    });
    expect(await chromiumStateOf(module(), async () => false)).toEqual({ chromium: "missing", install: "install its Chromium" });
    expect((await chromiumStateOf(undefined, async () => false)).chromium).toBe("missing");
  });
});

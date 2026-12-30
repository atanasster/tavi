import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { BrowserType } from "playwright";
import { describe, expect, it } from "vitest";

import { isRefusedEarly } from "@tavi/contracts";

import {
  chromiumMissingMessage,
  PLAYWRIGHT_MISSING_MESSAGE,
  PLAYWRIGHT_RANGE,
  chromiumExecutablePath,
  chromiumMissingLibraries,
  confinedLaunchError,
  launchFailure,
  missingLibrariesMessage,
  missingLibrariesOf,
  launchChromium,
  loadChromium,
  playwrightInstalled,
} from "../src/chromium.js";
import { createPlaywrightRenderer } from "../src/render.js";

/**
 * Playwright is an optional peer: nothing may
 * import it statically, and its absence is a typed `CAPABILITY_MISSING` at the
 * first use rather than a CLI that cannot load.
 */

const notFound = (specifier: string): Error =>
  Object.assign(new Error(`Cannot find package '${specifier}' imported from /srv/node_modules/@tavi/plugin-browser/dist/chromium.mjs`), {
    code: "ERR_MODULE_NOT_FOUND",
  });

/** A Chromium whose launch fails with `error`. */
const failingChromium = (error: Error): BrowserType => ({ launch: () => Promise.reject(error) }) as unknown as BrowserType;

describe("loading Playwright on first use", () => {
  it("names the remedy when Playwright is not installed", async () => {
    await expect(loadChromium(() => Promise.reject(notFound("playwright")))).rejects.toMatchObject({
      code: "CAPABILITY_MISSING",
      message: PLAYWRIGHT_MISSING_MESSAGE,
      details: { capability: "playwright" },
    });
    // CommonJS resolution reports the same absence with its own code.
    await expect(
      loadChromium(() => Promise.reject(Object.assign(new Error("Cannot find module 'playwright'"), { code: "MODULE_NOT_FOUND" }))),
    ).rejects.toMatchObject({ code: "CAPABILITY_MISSING" });
  });

  it("recognises the absence through a loader's wrapping", async () => {
    const wrapped = new Error("the loader could not import playwright", { cause: notFound("playwright") });
    await expect(loadChromium(() => Promise.reject(wrapped))).rejects.toMatchObject({ code: "CAPABILITY_MISSING" });
  });

  it("does not call an installed but broken Playwright absent, and passes any other failure through", async () => {
    const transitive = notFound("playwright-core");
    await expect(loadChromium(() => Promise.reject(transitive))).rejects.toBe(transitive);
    const broken = new Error("playwright's own initialisation failed");
    await expect(loadChromium(() => Promise.reject(broken))).rejects.toBe(broken);
  });

  it("names the one command left when Playwright is installed without its Chromium", async () => {
    // By its own Node.js: an installed Tavi's computer may have no `npx`.
    expect(chromiumMissingMessage()).toContain(`run \`${process.execPath}`);
    expect(chromiumMissingMessage()).toMatch(/playwright.cli\.js install chromium`$/);
    const noBinary = new Error("browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/chromium-1234/chrome");
    await expect(launchChromium({ headless: true }, () => Promise.resolve(failingChromium(noBinary)))).rejects.toMatchObject({
      code: "CAPABILITY_MISSING",
      message: chromiumMissingMessage(),
      details: { capability: "chromium" },
    });
    // Tavi's own words, read from no page: a call it ends leaves the chat untainted.
    expect(
      isRefusedEarly(
        await launchChromium({ headless: true }, () => Promise.resolve(failingChromium(noBinary))).catch((error: unknown) => error),
      ),
    ).toBe(true);
    const other = new Error("browserType.launch: Target page, context or browser has been closed");
    await expect(launchChromium({ headless: true }, () => Promise.resolve(failingChromium(other)))).rejects.toBe(other);
  });

  it("names the system libraries a Linux machine lacks, for the browser and its headless shell (SER8 AI-6)", async () => {
    const executable = "/root/.cache/ms-playwright/chromium-1260/chrome-linux/chrome";
    const shell = "/root/.cache/ms-playwright/chromium_headless_shell-1260/chrome-linux/chrome-headless-shell";
    const reports: Record<string, string> = {
      [executable]: "\tlibnss3.so => not found\n\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x7f)\n",
      [shell]: "\tlibnspr4.so => not found\n\tlibnss3.so => not found\n",
    };
    const ldd = async (binary: string): Promise<string> => reports[binary] ?? "";
    const list = (directory: string): readonly string[] =>
      directory.endsWith("chromium_headless_shell-1260") ? ["chrome-linux"] : ["chrome-headless-shell"];
    const missing = await chromiumMissingLibraries(executable, { platform: "linux", ldd, list });
    expect(missing).toEqual(["libnspr4.so", "libnss3.so"]);
    expect(missingLibrariesMessage(missing, ["/home/ana/.tavi/node/bin/node", "/home/ana/my apps/cli.js"])).toContain(
      "`sudo /home/ana/.tavi/node/bin/node '/home/ana/my apps/cli.js' install-deps chromium`",
    );
    expect(missingLibrariesMessage(missing)).toContain(`sudo ${process.execPath} `);
    // Only Linux is asked.
    expect(await chromiumMissingLibraries(executable, { platform: "darwin", ldd })).toEqual([]);
    // ldd that cannot run says nothing.
    expect(await chromiumMissingLibraries(executable, { platform: "linux", ldd: () => Promise.reject(new Error("no ldd")), list })).toEqual(
      [],
    );
  });

  it("says a launch failed for missing libraries, and leaves any other failure as it was", async () => {
    const closed = new Error("browserType.launch: Target page, context or browser has been closed");
    const chromium = { executablePath: () => "/pw/chromium-1260/chrome-linux/chrome" };
    const lacking = await launchFailure(closed, chromium, async () => ["libnspr4.so"]);
    expect(lacking).toMatchObject({ code: "CAPABILITY_MISSING", message: missingLibrariesMessage(["libnspr4.so"]) });
    expect(isRefusedEarly(lacking)).toBe(true);
    expect(await launchFailure(closed, chromium, async () => [])).toBe(closed);
    // A probe that fails says nothing: the launch's own error stands.
    expect(
      await launchFailure(closed, chromium, async () => {
        throw new Error("no ldd");
      }),
    ).toBe(closed);
    expect(await missingLibrariesOf(() => Promise.reject(new Error("no Playwright")))).toEqual([]);
  });

  it("puts the missing libraries first in the confined launcher's error, and nothing when there are none", () => {
    const failures = [{ mode: "full", error: "closed" }];
    expect(confinedLaunchError(failures, [])).toBe("Chromium would not start confined: full: closed");
    expect(confinedLaunchError(failures, ["libnss3.so"])).toBe(
      `${missingLibrariesMessage(["libnss3.so"])}. Chromium would not start confined: full: closed`,
    );
  });

  it("names Playwright by the range it is built for, as its package declares it (SER8 INST-9)", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
      readonly peerDependencies: { readonly playwright: string };
    };
    expect(PLAYWRIGHT_RANGE).toBe(manifest.peerDependencies.playwright);
    expect(PLAYWRIGHT_MISSING_MESSAGE).toContain(`npm install --ignore-scripts playwright@${PLAYWRIGHT_RANGE}`);
  });

  it("finds Chromium when Playwright is installed, as it is in this workspace", async () => {
    const chromium = await loadChromium();
    expect(typeof chromium.launch).toBe("function");
    expect(playwrightInstalled()).toBe(true);
    expect(
      playwrightInstalled(() => {
        throw notFound("playwright");
      }),
    ).toBe(false);
  });

  it("says the renderer is available here, and makes no claim for an injected launch", () => {
    expect(createPlaywrightRenderer().capabilities().available).toBe(true);
    expect(createPlaywrightRenderer({ launch: () => Promise.reject(new Error("unused")) }).capabilities().available).toBe(true);
  });

  it("is imported by no module at load time: only types come from it statically", () => {
    const source = join(import.meta.dirname, "..", "src");
    let typeImports = 0;
    for (const file of readdirSync(source).filter((name) => name.endsWith(".ts"))) {
      const text = readFileSync(join(source, file), "utf8");
      // Every statement naming the package — import or re-export, either
      // quote, with or without a semicolon, or bare for its effects.
      for (const [statement] of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s*["']playwright["'];?|^import\s*["']playwright["'];?/gm)) {
        expect(statement, `${file}: ${statement}`).toMatch(/^import\s+type\s/);
        typeImports += 1;
      }
    }
    // chromium.ts, playwright.ts and render.ts each import Playwright's types.
    expect(typeImports).toBeGreaterThanOrEqual(3);
  });
});

describe("chromiumExecutablePath", () => {
  it("answers Playwright's own Chromium path, read in a child process, and keeps it", async () => {
    const { chromium } = await import("playwright");
    expect(await chromiumExecutablePath()).toBe(chromium.executablePath());
    // Asked again, it answers what it read: no second process, and no worker thread in this one.
    let workers = 0;
    const countWorker = (): void => {
      workers += 1;
    };
    process.on("worker", countWorker);
    try {
      const started = performance.now();
      expect(await chromiumExecutablePath()).toBe(chromium.executablePath());
      expect(performance.now() - started).toBeLessThan(50);
      expect(workers).toBe(0);
    } finally {
      process.off("worker", countWorker);
    }
  });

  it("rejects when Playwright does not resolve, or does not load", async () => {
    await expect(
      chromiumExecutablePath(() => {
        throw new Error("Cannot find package 'playwright'");
      }),
    ).rejects.toThrow("Cannot find package 'playwright'");
    await expect(chromiumExecutablePath(() => new URL("./no-such-playwright.mjs", import.meta.url).href)).rejects.toThrow(
      /no-such-playwright/u,
    );
  });
});

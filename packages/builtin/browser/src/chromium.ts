import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Worker } from "node:worker_threads";

import { refusedEarly, type RenderCapabilities } from "@tavi/contracts";
import type { Browser, BrowserContext, BrowserContextOptions, BrowserType, LaunchOptions } from "playwright";

/**
 * Playwright's Chromium, loaded on first use.
 *
 * Playwright is an **optional peer** of this package: the headless closure a
 * `tavi` install resolves must not carry a browser, and npm does
 * not install an optional peer. So nothing imports it statically — a static
 * import would fail the whole CLI at load when it is absent — and the browser
 * tools and the PDF renderer reach it here, when a session or a render first
 * needs it. Absent, or installed without its Chromium, that use fails with a
 * typed `CAPABILITY_MISSING` naming the remedy (typed like the model
 * resolver's, where the sandbox adapter reports `UNAVAILABLE`).
 */

/** The codes Node raises when an imported package is not installed. */
const NOT_INSTALLED = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);

/** Node names the package it could not find only in the message. */
const MISSING_PLAYWRIGHT = /Cannot find (?:package|module) '(?:playwright)'(?![-\w/])/;

/** What Playwright says when its browser binary was never downloaded. */
const MISSING_BROWSER = /Executable doesn't exist/;

export const PLAYWRIGHT_MISSING_MESSAGE =
  "browser tools and PDF report rendering need Playwright, which is not installed: install it where tavi is " +
  "installed (`npm install playwright`, or `npm install -g playwright` for a global tavi), then " +
  "`npx playwright install chromium`";

export const CHROMIUM_MISSING_MESSAGE = "Playwright is installed but its Chromium is not: run `npx playwright install chromium`";

export const HEADLESS_SHELL_MISSING_MESSAGE =
  "a confined browser without a nested sandbox runs Playwright's headless shell, which is not installed: run `npx playwright install chromium` (without --no-shell)";

/**
 * Whether `error`, or an error it wraps, is Node's "not installed" for
 * Playwright itself. A loader or a test runner may wrap the resolution error,
 * so a few levels are followed; a package Playwright needs that is missing
 * (`playwright-core`) is a broken install, not an absent one, and passes
 * through.
 */
function playwrightNotInstalled(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth += 1) {
    const { code, message } = current as { readonly code?: unknown; readonly message?: unknown };
    if (typeof code === "string" && NOT_INSTALLED.has(code)) {
      return typeof message === "string" && MISSING_PLAYWRIGHT.test(message);
    }
    current = (current as { readonly cause?: unknown }).cause;
  }
  return false;
}

/** Chromium, from an installed Playwright; `CAPABILITY_MISSING` when there is none. */
export async function loadChromium(
  importPlaywright: () => Promise<{ readonly chromium: BrowserType }> = () => import("playwright"),
): Promise<BrowserType> {
  try {
    return (await importPlaywright()).chromium;
  } catch (error) {
    if (playwrightNotInstalled(error)) {
      // Tavi's own words, wrapping nothing: a call it ends read no page, so it leaves the chat untainted.
      throw refusedEarly("CAPABILITY_MISSING", PLAYWRIGHT_MISSING_MESSAGE, { capability: "playwright" });
    }
    throw error;
  }
}

/**
 * The adapters' default `launch`: Chromium, loaded on first use. A launch that
 * finds no browser binary — Playwright installed, `npx playwright install
 * chromium` never run — is `CAPABILITY_MISSING` too, naming the one command.
 */
export async function launchChromium(options: LaunchOptions, load: () => Promise<BrowserType> = () => loadChromium()): Promise<Browser> {
  const chromium = await load();
  try {
    return await chromium.launch(options);
  } catch (error) {
    throw missingBrowser(error);
  }
}

/**
 * Chromium with a profile kept in `userDataDir` (cookies, consent choices,
 * logins), loaded on first use; a missing binary is `CAPABILITY_MISSING`, as
 * for `launchChromium`.
 */
export async function launchPersistentChromium(
  userDataDir: string,
  options: LaunchOptions & BrowserContextOptions,
  load: () => Promise<BrowserType> = () => loadChromium(),
): Promise<BrowserContext> {
  const chromium = await load();
  try {
    return await chromium.launchPersistentContext(userDataDir, options);
  } catch (error) {
    throw missingBrowser(error);
  }
}

/** A launch error, typed `CAPABILITY_MISSING` when it says the browser binary was never downloaded. */
function missingBrowser(error: unknown): unknown {
  if (error instanceof Error && MISSING_BROWSER.test(error.message)) {
    // Tavi's own words, wrapping nothing: no browser started, so no page was read and the chat stays untainted.
    return refusedEarly("CAPABILITY_MISSING", CHROMIUM_MISSING_MESSAGE, { capability: "chromium" });
  }
  return error;
}

/**
 * Whether Playwright itself resolves from here, without loading it: what a
 * `capabilities()` report can say cheaply. A resolvable but broken install
 * reads as installed; its first use says what is wrong.
 */
export function playwrightInstalled(resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier)): boolean {
  try {
    resolve("playwright");
    return true;
  } catch {
    return false;
  }
}

/**
 * What the PDF renderer over the default Chromium reports it can do, without loading Playwright or the renderer:
 * the owner reads it at composition and loads the renderer at the first render.
 */
export function playwrightRenderCapabilities(installed: () => boolean = playwrightInstalled): RenderCapabilities {
  if (!installed()) return { available: false, provider: "playwright", detail: PLAYWRIGHT_MISSING_MESSAGE };
  return {
    available: true,
    provider: "playwright",
    detail: "headless Chromium; readiness is confirmed by the first render, not probed here",
  };
}

/** Read in a worker: it imports Playwright, says where its Chromium is, and exits. */
const EXECUTABLE_PATH_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
import(workerData.url).then(
  ({ chromium }) => parentPort.postMessage({ path: chromium.executablePath() }),
  (error) => parentPort.postMessage({ error: String(error?.message ?? error) }),
);`;

/**
 * Where Playwright's Chromium is (or would be): read in a worker that exits after, so Playwright's code is never
 * kept in this thread's heap only to answer whether a browser is installed (`tavi doctor`, the browser tools' offer).
 * Rejects when Playwright does not resolve or cannot be loaded.
 */
export async function chromiumExecutablePath(
  resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier),
): Promise<string> {
  const workerData = { url: resolve("playwright") };
  return await new Promise<string>((settle, reject) => {
    const worker = new Worker(EXECUTABLE_PATH_SOURCE, { eval: true, workerData });
    worker.once("message", (answer: { readonly path?: string; readonly error?: string }) => {
      void worker.terminate();
      if (answer.path === undefined) reject(new Error(answer.error ?? "Playwright gave no Chromium path"));
      else settle(answer.path);
    });
    worker.once("error", reject);
    // Once a message settled it, a later reject is ignored.
    worker.once("exit", (code) => reject(new Error(`the Chromium path check exited with code ${code}`)));
  });
}

/** Playwright's folder of browsers, from one browser's executable (`…/ms-playwright/chromium-1243/…`). */
export function browsersRoot(executable: string): string {
  for (let directory = dirname(executable); directory !== dirname(directory); directory = dirname(directory)) {
    if (/^chromium(?:_headless_shell)?-\d+$/.test(basename(directory))) return dirname(directory);
  }
  return dirname(executable);
}

/**
 * Whether a browser is here to launch: Playwright resolves, and its Chromium
 * or the headless shell beside it was downloaded. What the owner reads before
 * offering the browser tools, so a model is not handed tools that can only
 * fail with `CAPABILITY_MISSING` (and a person asked to approve them). Read
 * afresh on each call (the owner rereads it at most every half minute):
 * `npx playwright install chromium` while the owner runs offers them soon after.
 */
export async function chromiumInstalled(
  load: () => Promise<Pick<BrowserType, "executablePath">> = async () => {
    const path = await chromiumExecutablePath();
    return { executablePath: () => path };
  },
  exists: (path: string) => boolean = existsSync,
  list?: (directory: string) => readonly string[],
): Promise<boolean> {
  let executable: string;
  try {
    executable = (await load()).executablePath();
  } catch {
    // Playwright not installed (or broken): nothing to launch.
    return false;
  }
  return exists(executable) || headlessShellOf(executable, ...(list === undefined ? [] : [list])) !== undefined;
}

/**
 * The headless shell beside a Chromium (`chromium_headless_shell-<rev>`), when
 * Playwright installed it: what a confined headless launch runs. The full
 * browser's process singleton needs `socket(AF_UNIX)`, which srt's Linux
 * filter refuses; the shell has none.
 */
export function headlessShellOf(
  executable: string,
  list: (directory: string) => readonly string[] = (directory) => readdirSync(directory),
): string | undefined {
  const root = browsersRoot(executable);
  const revision = /chromium-(\d+)/.exec(executable)?.[1];
  if (revision === undefined) return undefined;
  const folder = join(root, `chromium_headless_shell-${revision}`);
  const entries = (directory: string): readonly string[] => {
    try {
      return list(directory);
    } catch {
      // Not there, or a file (the install's own markers sit beside the platform folder).
      return [];
    }
  };
  const platform = entries(folder).find((entry) => entries(join(folder, entry)).includes("chrome-headless-shell"));
  return platform === undefined ? undefined : join(folder, platform, "chrome-headless-shell");
}

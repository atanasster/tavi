import type { BrowserLiveSource, BrowserPort } from "@tavi/contracts";
import { createBrowserLiveSource, type BrowserLiveSourceOptions } from "@tavi/plugin-browser/live";
import {
  createPlaywrightBrowser,
  hostIdentity,
  type BrowserIdentity,
  type PlaywrightBrowserOptions,
} from "@tavi/plugin-browser/playwright";

/**
 * Where the owner puts the built-in browser's engine together: the engine (`BrowserPort`) and the live view's
 * producer (`BrowserLiveSource`). This module alone names the plugin's engine, and it is reached only by `import()`,
 * at the engine's first use (`features/browser/lazy.ts`): an owner whose browser is off or unused never loads it.
 * Every other owner file sees the ports, and composition takes an override for each, as `features/sandbox/host.ts`
 * does for the sandbox modules.
 */

/** The built-in browser engine: Playwright's Chromium, confined where the options say. */
export function createOwnerBrowser(options: PlaywrightBrowserOptions): BrowserPort {
  return createPlaywrightBrowser(options);
}

/** The live view's producer the built-in engine reports its sessions to. */
export function createOwnerLiveSource(options: BrowserLiveSourceOptions = {}): BrowserLiveSource {
  return createBrowserLiveSource(options);
}

/** The operator's locale and timezone, which the browser reports as its own. */
export function ownerBrowserIdentity(): BrowserIdentity {
  return hostIdentity();
}

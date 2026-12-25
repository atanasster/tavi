import { existsSync } from "node:fs";
import { join } from "node:path";

import { TaviError } from "@tavi/contracts";
import { launchChromium } from "@tavi/plugin-browser/chromium";
import { afterAll, beforeAll } from "vitest";

import { builtCanvasDirectory } from "../../src/canvas-directory.js";

type Chromium = Awaited<ReturnType<typeof launchChromium>>;
export type Context = Awaited<ReturnType<Chromium["newContext"]>>;
export type Page = Awaited<ReturnType<Context["newPage"]>>;

/** One Chromium for a test file and the built canvas for it to open, or why every test of the file is to skip. */
export function canvasBrowser(args: readonly string[] = []) {
  const found: { chromium?: Chromium; canvas?: string; skip?: string } = {};
  beforeAll(async () => {
    const canvas = builtCanvasDirectory();
    if (canvas === undefined || !existsSync(join(canvas, "index.html"))) {
      found.skip = "the canvas is not built";
      return;
    }
    found.canvas = canvas;
    try {
      found.chromium = await launchChromium({ headless: true, args: [...args] });
    } catch (error) {
      if (!(error instanceof TaviError) || error.code !== "CAPABILITY_MISSING") throw error;
      found.skip = error.message;
    }
  }, 120_000);
  afterAll(async () => {
    await found.chromium?.close();
  });
  return found;
}

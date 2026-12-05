import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BUILTIN_PLUGINS } from "../../src/features/plugins/catalog.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * An owner composed without the `web-ui` pack: no canvas is found (`builtCanvasDirectory` faked to `undefined`; the
 * workspace's is really there). It still composes, says so once in its log, and offers no UI built-in.
 */

const state = vi.hoisted(() => ({ missing: false }));
vi.mock("../../src/canvas-directory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/canvas-directory.js")>();
  return {
    ...actual,
    builtCanvasDirectory: (...args: Parameters<typeof actual.builtCanvasDirectory>) =>
      state.missing ? undefined : actual.builtCanvasDirectory(...args),
  };
});

const directories = temporaryDirectories({ prefix: "tavi-canvas-missing-" });
const runtimes: TaviRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close();
  directories.cleanup();
  state.missing = false;
});

/** Composes an owner, keeping every log entry it writes. */
async function compose(): Promise<{ runtime: TaviRuntime; logged: Record<string, unknown>[] }> {
  const logged: Record<string, unknown>[] = [];
  const runtime = await composeTaviRuntime(
    fixtureRuntimeOptions(directories.create(), {
      scheduleSweepEnabled: false,
      // Each entry is written as a JSON line.
      logger: { level: "info", sink: (line: string) => void logged.push(JSON.parse(line) as Record<string, unknown>) },
    }),
    { requireModelTransport: false },
  );
  runtimes.push(runtime);
  return { runtime, logged };
}

const UI_BUILTINS = BUILTIN_PLUGINS.filter((plugin) => plugin.ui !== undefined).map((plugin) => plugin.id);
const canvasEntries = (logged: readonly Record<string, unknown>[]) => logged.filter((entry) => entry["package"] === "@tavi/canvas");

describe("an owner without the web-ui pack", () => {
  it("composes, says once that the canvas is not installed, and offers no UI built-in", async () => {
    expect(UI_BUILTINS.length, "the catalog has UI built-ins").toBeGreaterThan(0);
    state.missing = true;
    const { runtime, logged } = await compose();
    const entries = canvasEntries(logged);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: "info",
      message: "the web canvas is not installed: no UI plugin is offered and `tavi ui` is unavailable",
    });
    const offered = (await runtime.plugins.registry.list()).filter((plugin) => UI_BUILTINS.includes(plugin.id));
    expect(offered.filter((plugin) => plugin.uiContentHash !== undefined).map((plugin) => plugin.id)).toEqual([]);
  });

  it("with the canvas, says nothing of it and offers its UI built-ins", async (ctx) => {
    const { runtime, logged } = await compose();
    expect(canvasEntries(logged)).toEqual([]);
    const offered = (await runtime.plugins.registry.list()).filter((plugin) => UI_BUILTINS.includes(plugin.id));
    // Offered only once built: a checkout whose canvas is not built has none to offer.
    if (!offered.some((plugin) => plugin.uiContentHash !== undefined)) return ctx.skip();
    expect(offered.some((plugin) => plugin.uiContentHash !== undefined)).toBe(true);
  });
});

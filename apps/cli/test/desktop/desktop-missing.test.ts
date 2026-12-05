import type { PluginView } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { DESKTOP_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * An install without the `desktop` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-desktop` (it is really there, so a tool the owner composed would show). `tavi plugins` lists
 * `tavi.desktop` as not installed and refuses to enable it with how to install it; one turned on before the pack was
 * left out is not composed, offers no `desktop.*` tool, and doctor warns that it is on but not installed.
 */

const state = vi.hoisted(() => ({ missing: new Set<string>() }));
vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => !state.missing.has(packageName) && actual.packInstalled(packageName),
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().some((name) => state.missing.has(name))
        ? Promise.resolve(undefined)
        : actual.optionalImport(specifier, packageName, importer),
  };
});

const NOT_INSTALLED = "tavi.desktop is not installed. Install it with: tavi plugins install tavi.desktop";

const directories = temporaryDirectories({ prefix: "tavi-desktop-missing-" });
const runtimes: TaviRuntime[] = [];
beforeEach(() => {
  state.missing = new Set();
});
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close();
  directories.cleanup();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = captureIo();
  return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
};

async function compose(dataDirectory: string): Promise<TaviRuntime> {
  const runtime = await composeTaviRuntime(fixtureRuntimeOptions(dataDirectory, { scheduleSweepEnabled: false }), {
    requireModelTransport: false,
  });
  runtimes.push(runtime);
  return runtime;
}

describe("tavi.desktop without the desktop pack", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    state.missing = new Set(["@tavi/plugin-desktop"]);
    const at = ["--data-dir", directories.create()];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${DESKTOP_PLUGIN_ID}\tbuiltin\tnot installed\tbuilt-in`);
    const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
    expect(json.plugins.find((plugin) => plugin.id === DESKTOP_PLUGIN_ID)).toMatchObject({ installed: false, enabled: false });
    expect((await tavi(["plugins", "show", DESKTOP_PLUGIN_ID, ...at])).stdout).toContain("not installed");

    const enabled = await tavi(["plugins", "enable", DESKTOP_PLUGIN_ID, ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(NOT_INSTALLED);
  });

  it("turned on before the pack was left out, is not composed, offers no desktop tool, and doctor warns", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    await first.plugins.registry.enable(DESKTOP_PLUGIN_ID, "operator");
    await runtimes.splice(0)[0]?.close();

    state.missing = new Set(["@tavi/plugin-desktop"]);
    const runtime = await compose(dataDirectory);
    expect(runtime.plugins.status(DESKTOP_PLUGIN_ID).phase).toBe("not_composed");
    expect(runtime.tools.list().filter((tool) => tool.id.startsWith("desktop."))).toEqual([]);
    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
    };
    expect(doctor.pluginPackages.missing).toContainEqual({
      pluginId: DESKTOP_PLUGIN_ID,
      package: "@tavi/plugin-desktop",
      warning: "it is on but tavi.desktop is not installed; until then no desktop tool is offered",
    });
    await runtimes.splice(0)[0]?.close();

    const text = await tavi(["doctor", "--format", "text", "--data-dir", dataDirectory]);
    expect(text.stdout).toContain("tavi.desktop: it is on but tavi.desktop is not installed");
    expect(text.stdout).toContain("fix: tavi plugins install tavi.desktop");
  });
});

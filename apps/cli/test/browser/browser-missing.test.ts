import type { PluginView } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { pluginUiEntries } from "../../src/features/plugins/actions.js";
import { BROWSER_ENGINE_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * An install without the `browser` pack: the resolver and the importer are faked to "missing" for its three packages
 * (they are really there, so a tool the owner composed would show). `tavi plugins` lists `tavi.browser`,
 * `tavi.browserview` and `tavi.siteskills` as not installed and refuses to enable them with how to install them; on,
 * as they are by default, none is composed, no `browser.*` tool is offered, and `web_fetch` still is. The daily brief
 * has no renderer, so `reports.generate` stores it as Markdown and says how to get the PDF. Doctor lists the pack as
 * missing without a warning: an install may leave it out by choice.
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

const PACKAGES = ["@tavi/plugin-browser", "@tavi/plugin-browser-view", "@tavi/plugin-site-skills"];
const PLUGINS = [BROWSER_ENGINE_PLUGIN_ID, "tavi.browserview", "tavi.siteskills"];
const notInstalled = (pluginId: string): string => `${pluginId} is not installed. Install it with: tavi plugins install ${pluginId}`;

const directories = temporaryDirectories({ prefix: "tavi-browser-missing-" });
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

const browserTools = (runtime: TaviRuntime): string[] =>
  runtime.tools
    .list()
    .map((tool) => tool.id)
    .filter((id) => id.startsWith("browser."));

describe("the browser pack left out", () => {
  it("lists and shows its plugins as not installed, and refuses to enable them with how to install them", async () => {
    const at = ["--data-dir", directories.create()];
    // Turned off while installed, so enabling them again is asked for.
    for (const id of PLUGINS) expect((await tavi(["plugins", "disable", id, ...at])).code, id).toBe(EXIT.ok);
    state.missing = new Set(PACKAGES);
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
    for (const id of PLUGINS) {
      expect(listed.stdout).toMatch(new RegExp(`${id.replace(".", "\\.")}\\tbuiltin\\tnot installed`, "u"));
      expect(
        json.plugins.find((plugin) => plugin.id === id),
        id,
      ).toMatchObject({ installed: false });
      expect((await tavi(["plugins", "show", id, ...at])).stdout, id).toContain("not installed");
      const enabled = await tavi(["plugins", "enable", id, ...at]);
      expect(enabled.code, id).toBe(EXIT.usage);
      expect(enabled.stderr, id).toContain(notInstalled(id));
    }
  });

  it("on, composes none of them, offers no browser tool but web_fetch, writes the brief as Markdown, and doctor lists it without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(BROWSER_ENGINE_PLUGIN_ID).phase).not.toBe("not_composed");
    expect(browserTools(first)).toContain("browser.navigate");
    await runtimes.splice(0)[0]?.close();

    state.missing = new Set(PACKAGES);
    const runtime = await compose(dataDirectory);
    for (const id of [BROWSER_ENGINE_PLUGIN_ID, "tavi.siteskills"]) expect(runtime.plugins.status(id).phase, id).toBe("not_composed");
    expect(browserTools(runtime)).toEqual([]);
    expect(runtime.tools.get("web_fetch")).toBeDefined();
    // The canvas is not offered the browser view.
    expect(pluginUiEntries(await runtime.plugins.registry.list()).map((entry) => entry.pluginId)).not.toContain("tavi.browserview");
    // What reaches the engine itself is refused with how to install it.
    await expect(runtime.browser.clearProfile?.("default")).rejects.toThrow(notInstalled(BROWSER_ENGINE_PLUGIN_ID));

    // The daily brief, without a renderer: Markdown, saying how to get the PDF.
    const projects = runtime.store.asPort().repositories.projects;
    await projects.create({
      workspaceId: "default",
      project: { id: "acme", name: "Acme" },
      enabled: true,
      now: "2026-01-01T00:00:00.000Z",
    });
    const generate = runtime.tools.get("reports.generate");
    expect(generate?.description).toContain("Markdown");
    const report = (await generate?.handler({
      input: {},
      context: { workspaceId: "default", principalId: "operator", runId: "run-1", caller: "model" },
      signal: new AbortController().signal,
    })) as { readonly artifactId: string; readonly format?: string; readonly note?: string };
    expect(report).toMatchObject({ format: "markdown", note: expect.stringContaining(notInstalled(BROWSER_ENGINE_PLUGIN_ID)) });
    const stored = await runtime.store.asPort().repositories.artifacts.getArtifact(report.artifactId);
    expect(stored?.contentType).toBe("text/markdown");

    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
    };
    for (const [pluginId, name] of PLUGINS.map((id, index) => [id, PACKAGES[index]] as const))
      expect(doctor.pluginPackages.missing).toContainEqual({ pluginId, package: name });
  });
});

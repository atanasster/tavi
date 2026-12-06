import { describe, expect, it, vi } from "vitest";

import { pluginUiEntries } from "../../src/features/plugins/actions.js";
import { BROWSER_ENGINE_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { EXIT } from "../../src/main.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { missingOnly } from "../support/missing-pack.js";
import { doctorMissingPackages, missingPackHarness, notInstalledHint as notInstalled } from "../support/missing-pack-harness.js";

/**
 * An install without the `browser` pack: the resolver and the importer are faked to "missing" for its three packages
 * (they are really there, so a tool the owner composed would show). `tavi plugins` lists `tavi.browser`,
 * `tavi.browserview` and `tavi.siteskills` as not installed and refuses to enable them with how to install them; on,
 * as they are by default, none is composed, no `browser.*` tool is offered, and `web_fetch` still is. The daily brief
 * has no renderer, so `reports.generate` stores it as Markdown and says how to get the PDF. Doctor lists the pack as
 * missing without a warning: an install may leave it out by choice.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const PACKAGES = ["@tavi/plugin-browser", "@tavi/plugin-browser-view", "@tavi/plugin-site-skills"];
const PLUGINS = [BROWSER_ENGINE_PLUGIN_ID, "tavi.browserview", "tavi.siteskills"];

const pack = missingPackHarness({ prefix: "tavi-browser-missing-" });
const { directories, tavi, compose } = pack;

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
    missingOnly(PACKAGES);
    for (const id of PLUGINS) await pack.expectNotInstalled(id, at, { view: {} });
  });

  it("on, composes none of them, offers no browser tool but web_fetch, writes the brief as Markdown, and doctor lists it without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(BROWSER_ENGINE_PLUGIN_ID).phase).not.toBe("not_composed");
    expect(browserTools(first)).toContain("browser.navigate");
    await pack.closeAll();

    missingOnly(PACKAGES);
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

    const missing = await doctorMissingPackages(runtime);
    for (const [pluginId, name] of PLUGINS.map((id, index) => [id, PACKAGES[index]] as const))
      expect(missing).toContainEqual({ pluginId, package: name });
  });
});

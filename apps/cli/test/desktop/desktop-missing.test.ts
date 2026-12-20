import { describe, expect, it, vi } from "vitest";

import { DESKTOP_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { missingOnly } from "../support/missing-pack.js";
import { doctorMissingPackages, missingPackHarness } from "../support/missing-pack-harness.js";

/**
 * An install without the `desktop` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-desktop` (it is really there, so a tool the owner composed would show). `tavi plugins` lists
 * `tavi.desktop` as not installed and refuses to enable it with how to install it; one turned on before the pack was
 * left out is not composed, offers no `desktop.*` tool, and doctor warns that it is on but not installed.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const pack = missingPackHarness({ prefix: "tavi-desktop-missing-" });
const { directories, tavi, compose } = pack;

// Only macOS runs the desktop pack; elsewhere it is not offered nor called missing (plugins-not-here.test.ts, SER8 INST-8).
describe.runIf(process.platform === "darwin")("tavi.desktop without the desktop pack", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    missingOnly(["@tavi/plugin-desktop"]);
    const at = ["--data-dir", directories.create()];
    await pack.expectNotInstalled(DESKTOP_PLUGIN_ID, at, { view: { enabled: false } });
  });

  it("turned on before the pack was left out, is not composed, offers no desktop tool, and doctor warns", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    await first.plugins.registry.enable(DESKTOP_PLUGIN_ID, "operator");
    await pack.closeAll();

    missingOnly(["@tavi/plugin-desktop"]);
    const runtime = await compose(dataDirectory);
    expect(runtime.plugins.status(DESKTOP_PLUGIN_ID).phase).toBe("not_composed");
    expect(runtime.tools.list().filter((tool) => tool.id.startsWith("desktop."))).toEqual([]);
    expect(await doctorMissingPackages(runtime)).toContainEqual({
      pluginId: DESKTOP_PLUGIN_ID,
      package: "@tavi/plugin-desktop",
      warning: "it is on but tavi.desktop is not installed; until then no desktop tool is offered",
    });
    await pack.closeAll();

    const text = await tavi(["doctor", "--format", "text", "--data-dir", dataDirectory]);
    expect(text.stdout).toContain("tavi.desktop: it is on but tavi.desktop is not installed");
    expect(text.stdout).toContain("fix: tavi plugins install tavi.desktop");
  });
});

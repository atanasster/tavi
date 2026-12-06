import { describe, expect, it, vi } from "vitest";

import { COLLECTORS_PLUGIN_ID } from "../../src/features/collectors/ids.js";
import { EXIT } from "../../src/main.js";
import { missingOnly } from "../support/missing-pack.js";
import { doctorMissingPackages, missingPackHarness } from "../support/missing-pack-harness.js";

/**
 * An install without the `collectors` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-collectors` (it is really there, so a tool the owner composed would show). `tavi plugins` lists
 * `tavi.collectors` as not installed and refuses to enable it with how to install it; on, as it is by default, it is
 * not composed and offers none of the daily brief's collector or report tools. Doctor lists the pack as missing
 * without a warning: an install may leave it out by choice, as router's and flight search's.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

/** The daily brief's tools: its collectors, and its report tools. */
const BRIEF_TOOLS = [
  "projects.get",
  "ga4.report",
  "gsc.query",
  "gcp.billing",
  "stripe.subscriptions",
  "news.search",
  "collect.daily",
  "reports.generate",
  "reports.history",
];

const pack = missingPackHarness({ prefix: "tavi-collectors-missing-" });
const { directories, tavi, compose } = pack;

describe("tavi.collectors without the collectors pack", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    // Turned off while installed, so enabling it again is asked for.
    expect((await tavi(["plugins", "disable", COLLECTORS_PLUGIN_ID, ...at])).code).toBe(EXIT.ok);
    missingOnly(["@tavi/plugin-collectors"]);
    await pack.expectNotInstalled(COLLECTORS_PLUGIN_ID, at, { view: {} });
  });

  it("on, is not composed, offers none of the brief's tools, and doctor lists it as missing without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(COLLECTORS_PLUGIN_ID).phase).not.toBe("not_composed");
    for (const id of ["collect.daily", "reports.generate"]) expect(first.tools.get(id), id).toBeDefined();
    await pack.closeAll();

    missingOnly(["@tavi/plugin-collectors"]);
    const runtime = await compose(dataDirectory);
    expect(runtime.plugins.status(COLLECTORS_PLUGIN_ID).phase).toBe("not_composed");
    for (const id of BRIEF_TOOLS) expect(runtime.tools.get(id), id).toBeUndefined();
    expect(await doctorMissingPackages(runtime)).toContainEqual({ pluginId: COLLECTORS_PLUGIN_ID, package: "@tavi/plugin-collectors" });
  });
});

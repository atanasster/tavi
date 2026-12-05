import type { PluginView } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COLLECTORS_PLUGIN_ID } from "../../src/features/collectors/ids.js";
import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * An install without the `collectors` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-collectors` (it is really there, so a tool the owner composed would show). `tavi plugins` lists
 * `tavi.collectors` as not installed and refuses to enable it with how to install it; on, as it is by default, it is
 * not composed and offers none of the daily brief's collector or report tools. Doctor lists the pack as missing
 * without a warning: an install may leave it out by choice, as router's and flight search's.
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

const NOT_INSTALLED = "tavi.collectors is not installed. Install it with: tavi plugins install tavi.collectors";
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

const directories = temporaryDirectories({ prefix: "tavi-collectors-missing-" });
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

describe("tavi.collectors without the collectors pack", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    // Turned off while installed, so enabling it again is asked for.
    expect((await tavi(["plugins", "disable", COLLECTORS_PLUGIN_ID, ...at])).code).toBe(EXIT.ok);
    state.missing = new Set(["@tavi/plugin-collectors"]);
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${COLLECTORS_PLUGIN_ID}\tbuiltin\tnot installed\tbuilt-in`);
    const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
    expect(json.plugins.find((plugin) => plugin.id === COLLECTORS_PLUGIN_ID)).toMatchObject({ installed: false });
    expect((await tavi(["plugins", "show", COLLECTORS_PLUGIN_ID, ...at])).stdout).toContain("not installed");

    const enabled = await tavi(["plugins", "enable", COLLECTORS_PLUGIN_ID, ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(NOT_INSTALLED);
  });

  it("on, is not composed, offers none of the brief's tools, and doctor lists it as missing without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(COLLECTORS_PLUGIN_ID).phase).not.toBe("not_composed");
    for (const id of ["collect.daily", "reports.generate"]) expect(first.tools.get(id), id).toBeDefined();
    await runtimes.splice(0)[0]?.close();

    state.missing = new Set(["@tavi/plugin-collectors"]);
    const runtime = await compose(dataDirectory);
    expect(runtime.plugins.status(COLLECTORS_PLUGIN_ID).phase).toBe("not_composed");
    for (const id of BRIEF_TOOLS) expect(runtime.tools.get(id), id).toBeUndefined();
    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
    };
    expect(doctor.pluginPackages.missing).toContainEqual({ pluginId: COLLECTORS_PLUGIN_ID, package: "@tavi/plugin-collectors" });
  });
});

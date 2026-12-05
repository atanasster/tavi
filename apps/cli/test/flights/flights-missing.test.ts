import { capture as captureIo } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { FLIGHTS_PLUGIN_ID, FLIGHT_SEARCH_TOOL_ID } from "../../src/features/flights/ids.js";
import { EXIT, main } from "../../src/main.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { compose, run, seeded } from "../router/router-fixtures.js";

/**
 * An install without the `flights` pack, and one with it but without the `mcp` pack its search reaches Kiwi through:
 * the resolver and the importer are faked to "missing" (the packages are really there, so a tool the owner composed
 * would show). Either way `tavi plugins` lists `tavi.flights` as not installed and refuses to enable it, naming what
 * to install; an owner does not compose it, offers no flight search, and runs a chat; doctor says what to add.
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

const MCP_PACKAGES = ["@modelcontextprotocol/client", "ajv", "undici"];
const NOT_INSTALLED = "tavi.flights is not installed. Install it with: tavi plugins install tavi.flights";
const NEEDS_MCP = "tavi.flights needs the mcp pack, which is not installed. Install it with: tavi plugins install mcp";

const cleanup: (() => unknown)[] = [];
beforeEach(() => {
  state.missing = new Set();
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = captureIo();
  return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
};

async function owner(): Promise<{ readonly runtime: TaviRuntime; readonly directory: string }> {
  const { directory, store } = await seeded(cleanup);
  const runtime = await compose(directory, store, vi.fn<typeof fetch>(), []);
  cleanup.push(() => runtime.close());
  return { runtime, directory };
}

describe.each([
  ["without the flights pack", ["@tavi/plugin-flights"], NOT_INSTALLED, { package: "@tavi/plugin-flights" }, "tavi.flights"],
  [
    "with the flights pack but without the mcp pack",
    MCP_PACKAGES,
    NEEDS_MCP,
    { package: "@modelcontextprotocol/client", pack: "mcp" },
    "mcp",
  ],
])("tavi.flights %s", (_case, missing, refusal, reported, fix) => {
  beforeEach(() => {
    state.missing = new Set(missing);
  });

  it("is listed as not installed, and enabling it is refused, naming what to install", async () => {
    const { directory } = await seeded(cleanup);
    const at = ["--data-dir", directory];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${FLIGHTS_PLUGIN_ID}\tbuiltin\tnot installed\tbuilt-in`);

    const enabled = await tavi(["plugins", "enable", FLIGHTS_PLUGIN_ID, ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(refusal);
  });

  it("is not composed and offers no flight search, and a chat completes", async () => {
    const { runtime } = await owner();
    expect(runtime.plugins.status(FLIGHTS_PLUGIN_ID).phase).toBe("not_composed");
    expect(runtime.tools.list().map((tool) => tool.id)).not.toContain(FLIGHT_SEARCH_TOOL_ID);
    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
  });

  it("is reported by doctor with what to install", async () => {
    const { runtime, directory } = await owner();
    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
    };
    expect(doctor.pluginPackages.missing).toContainEqual({ pluginId: FLIGHTS_PLUGIN_ID, ...reported });
    await runtime.close();

    const text = await tavi(["doctor", "--format", "text", "--data-dir", directory]);
    expect(text.stdout).toContain(`fix: tavi plugins install ${fix}`);
  });
});

describe("tavi.flights with both packs", () => {
  it("is composed and offers flight search", async () => {
    const { runtime } = await owner();
    expect(runtime.plugins.status(FLIGHTS_PLUGIN_ID).phase).not.toBe("not_composed");
    expect(runtime.tools.list().map((tool) => tool.id)).toContain(FLIGHT_SEARCH_TOOL_ID);
  });
});

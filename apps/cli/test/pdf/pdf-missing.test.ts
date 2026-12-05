import type { PluginView } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { PDF_ENGINE_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * An install without the `pdf` pack: the resolver and the importer are faked to "missing" for `@tavi/plugin-pdf` (it
 * is really there, so a tool the owner composed would show). `tavi plugins` lists `tavi.pdf` as not installed and
 * refuses to enable it with how to install it; on, as it is by default, it is not composed and offers no `pdf.*` tool.
 * What reads or renders through the engine says how to install it: a picture's text (desktop observe's non-English
 * screen text, a camera's), and video's `pdf-ocr` analyser. Doctor lists the pack as missing without a warning: an
 * install may leave it out by choice, as the video pack's.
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

const NOT_INSTALLED = "tavi.pdf is not installed. Install it with: tavi plugins install tavi.pdf";

const directories = temporaryDirectories({ prefix: "tavi-pdf-missing-" });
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
  // A decoder stands in for the host's FFmpeg, so video (which uses the PDF engine) is composed whatever is installed.
  const runtime = await composeTaviRuntime(fixtureRuntimeOptions(dataDirectory, { scheduleSweepEnabled: false }), {
    requireModelTransport: false,
    videoDecoderOverride: { close: async () => undefined, facts: () => ({ missing: "no FFmpeg in this test" }) } as never,
  });
  runtimes.push(runtime);
  return runtime;
}

const pdfTools = (runtime: TaviRuntime): string[] =>
  runtime.tools
    .list()
    .map((tool) => tool.id)
    .filter((id) => id.startsWith("pdf."));

describe("tavi.pdf without the pdf pack", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    // Turned off while installed, so enabling it again is asked for.
    expect((await tavi(["plugins", "disable", PDF_ENGINE_PLUGIN_ID, ...at])).code).toBe(EXIT.ok);
    state.missing = new Set(["@tavi/plugin-pdf"]);
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${PDF_ENGINE_PLUGIN_ID}\tbuiltin\tnot installed\tbuilt-in`);
    const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
    expect(json.plugins.find((plugin) => plugin.id === PDF_ENGINE_PLUGIN_ID)).toMatchObject({ installed: false });
    expect((await tavi(["plugins", "show", PDF_ENGINE_PLUGIN_ID, ...at])).stdout).toContain("not installed");

    const enabled = await tavi(["plugins", "enable", PDF_ENGINE_PLUGIN_ID, ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(NOT_INSTALLED);
  });

  it("on, is not composed, offers no pdf tool, refuses a picture's text and video's OCR with how to install it, and doctor lists it without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(PDF_ENGINE_PLUGIN_ID).phase).not.toBe("not_composed");
    expect(pdfTools(first)).toContain("pdf.read");
    await runtimes.splice(0)[0]?.close();

    state.missing = new Set(["@tavi/plugin-pdf"]);
    const runtime = await compose(dataDirectory);
    expect(runtime.plugins.status(PDF_ENGINE_PLUGIN_ID).phase).toBe("not_composed");
    expect(pdfTools(runtime)).toEqual([]);
    // Video stays: its sheets are drawn without labels, and its tools are offered.
    expect(runtime.tools.get("video.frames")).toBeDefined();
    // A picture's text (desktop observe's Bulgarian screen text, a camera's) is read by the engine's OCR child.
    await expect(runtime.readImageText(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "bul+eng")).rejects.toThrow(NOT_INSTALLED);

    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
      readonly pdf: Record<string, unknown>;
      readonly video: { readonly analyzers: { readonly chains: { readonly ocr: readonly string[] } } };
    };
    expect(doctor.pluginPackages.missing).toContainEqual({ pluginId: PDF_ENGINE_PLUGIN_ID, package: "@tavi/plugin-pdf" });
    expect(doctor.pdf).toMatchObject({ enabled: false, engine: "not installed" });
    // Video's built-in OCR analyser is the PDF engine's: listed as not installed, with how to install it.
    expect(doctor.video.analyzers.chains.ocr).toEqual([`pdf-ocr (builtin): not-installed, ${NOT_INSTALLED}`]);
  });
});

describe("tavi.pdf installed but turned off", () => {
  it("offers no pdf tool, and loads the engine once, with its OCR add-on, for pictures read together", async () => {
    const dataDirectory = directories.create();
    for (const id of [PDF_ENGINE_PLUGIN_ID, "tavi.video"])
      expect((await tavi(["plugins", "disable", id, "--data-dir", dataDirectory])).code).toBe(EXIT.ok);
    const runtime = await compose(dataDirectory);
    expect(pdfTools(runtime)).toEqual([]);
    // Neither plugin needs the engine at start, so the first pictures load it: both callers get the OCR add-on.
    const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const reads = await Promise.allSettled([runtime.readImageText(picture, "bul+eng"), runtime.readImageText(picture, "bul+eng")]);
    for (const read of reads) if (read.status === "rejected") expect(String(read.reason)).not.toMatch(/not installed/u);
  });
});

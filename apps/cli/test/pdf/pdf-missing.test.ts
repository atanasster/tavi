import { describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { PDF_ENGINE_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { EXIT } from "../../src/main.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { missingOnly } from "../support/missing-pack.js";
import { missingPackHarness } from "../support/missing-pack-harness.js";

/**
 * An install without the `pdf` pack: the resolver and the importer are faked to "missing" for `@tavi/plugin-pdf` (it
 * is really there, so a tool the owner composed would show). `tavi plugins` lists `tavi.pdf` as not installed and
 * refuses to enable it with how to install it; on, as it is by default, it is not composed and offers no `pdf.*` tool.
 * What reads or renders through the engine says how to install it: a picture's text (desktop observe's non-English
 * screen text, a camera's), and video's `pdf-ocr` analyser. Doctor lists the pack as missing without a warning: an
 * install may leave it out by choice, as the video pack's.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const NOT_INSTALLED = "tavi.pdf is not installed. Install it with: tavi plugins install tavi.pdf";

const pack = missingPackHarness({ prefix: "tavi-pdf-missing-" });
const { directories, tavi } = pack;

// A decoder stands in for the host's FFmpeg, so video (which uses the PDF engine) is composed whatever is installed.
const compose = (dataDirectory: string): Promise<TaviRuntime> =>
  pack.compose(dataDirectory, {
    videoDecoderOverride: { close: async () => undefined, facts: () => ({ missing: "no FFmpeg in this test" }) } as never,
  });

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
    missingOnly(["@tavi/plugin-pdf"]);
    await pack.expectNotInstalled(PDF_ENGINE_PLUGIN_ID, at, { view: {} });
  });

  it("on, is not composed, offers no pdf tool, refuses a picture's text and video's OCR with how to install it, and doctor lists it without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(PDF_ENGINE_PLUGIN_ID).phase).not.toBe("not_composed");
    expect(pdfTools(first)).toContain("pdf.read");
    await pack.closeAll();

    missingOnly(["@tavi/plugin-pdf"]);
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

import type { PluginView } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { VIDEO_ENGINE_PLUGIN_ID } from "../../src/features/plugins/catalog.js";
import { requireVideoHost } from "../../src/features/video/load-host.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * An install without the `video` pack: the resolver and the importer are faked to "missing" for `@tavi/plugin-video`
 * (it is really there, so a tool the owner composed would show). `tavi plugins` lists `tavi.video` as not installed
 * and refuses to enable it with how to install it; on, as it is by default, it is not composed, offers no `video.*`
 * tool, and voice messages and the decoder's probe say it is not installed. Doctor lists the pack as missing without a
 * warning: an install may leave it out by choice, as the daily brief's.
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

const NOT_INSTALLED = "tavi.video is not installed. Install it with: tavi plugins install tavi.video";

const directories = temporaryDirectories({ prefix: "tavi-video-missing-" });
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
  // A decoder stands in for the host's FFmpeg, so the video tools are offered whatever is installed here.
  const runtime = await composeTaviRuntime(fixtureRuntimeOptions(dataDirectory, { scheduleSweepEnabled: false }), {
    requireModelTransport: false,
    videoDecoderOverride: { close: async () => undefined } as never,
  });
  runtimes.push(runtime);
  return runtime;
}

const videoTools = (runtime: TaviRuntime): string[] =>
  runtime.tools
    .list()
    .map((tool) => tool.id)
    .filter((id) => id.startsWith("video."));

describe("tavi.video without the video pack", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    // Turned off while installed, so enabling it again is asked for.
    expect((await tavi(["plugins", "disable", VIDEO_ENGINE_PLUGIN_ID, ...at])).code).toBe(EXIT.ok);
    state.missing = new Set(["@tavi/plugin-video"]);
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${VIDEO_ENGINE_PLUGIN_ID}\tbuiltin\tnot installed\tbuilt-in`);
    const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
    expect(json.plugins.find((plugin) => plugin.id === VIDEO_ENGINE_PLUGIN_ID)).toMatchObject({ installed: false });
    expect((await tavi(["plugins", "show", VIDEO_ENGINE_PLUGIN_ID, ...at])).stdout).toContain("not installed");

    const enabled = await tavi(["plugins", "enable", VIDEO_ENGINE_PLUGIN_ID, ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(NOT_INSTALLED);
  });

  it("on, is not composed, offers no video tool, says why voice messages cannot be set up, and doctor lists it without a warning", async () => {
    const dataDirectory = directories.create();
    const first = await compose(dataDirectory);
    expect(first.plugins.status(VIDEO_ENGINE_PLUGIN_ID).phase).not.toBe("not_composed");
    expect(videoTools(first)).toContain("video.frames");
    await runtimes.splice(0)[0]?.close();

    state.missing = new Set(["@tavi/plugin-video"]);
    const runtime = await compose(dataDirectory);
    expect(runtime.plugins.status(VIDEO_ENGINE_PLUGIN_ID).phase).toBe("not_composed");
    expect(videoTools(runtime)).toEqual([]);
    // A voice note's tool stays, to say what is missing.
    expect(runtime.tools.get("audio.transcribe")).toBeDefined();
    const voice = await runtime.voiceSetup.status();
    expect(voice).toMatchObject({ ready: false, automatic: false, commands: [] });
    expect(voice.missing.join(" ")).toContain("tavi plugins install tavi.video");
    await expect(runtime.voiceSetup.start()).rejects.toThrow("tavi plugins install tavi.video");
    await expect(requireVideoHost()).rejects.toThrow(NOT_INSTALLED);

    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
      readonly video: Record<string, unknown>;
    };
    expect(doctor.pluginPackages.missing).toContainEqual({ pluginId: VIDEO_ENGINE_PLUGIN_ID, package: "@tavi/plugin-video" });
    expect(doctor.video).toMatchObject({ enabled: false, engine: "not installed" });
  });
});

import type { PluginView } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createFixtureModel } from "@tavi/test-support/fakes";

import { ownerOnboardingDependencies } from "../../src/features/onboard/owner-dependencies.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import { capture } from "../support/attached-owner.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * A built-in whose package an install left out, with the resolver faked to "missing" for the PDF, Telegram and video
 * plugins' packages (every package is really there, so composition still runs): `tavi plugins list` and `show` say
 * not installed, `enable` is refused with the line naming how to install it, `doctor` lists what is missing, and
 * setup does not offer what needs one.
 */

const MISSING = new Set(["@tavi/plugin-pdf", "@tavi/plugin-telegram", "@tavi/plugin-video"]);

vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return { ...actual, packInstalled: (packageName: string) => !MISSING.has(packageName) && actual.packInstalled(packageName) };
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = capture();
  return { code: await main([...argv], { io: out.io }), stdout: out.stdout(), stderr: out.stderr() };
};

const directories = temporaryDirectories({ prefix: "tavi-plugins-missing-" });
afterAll(() => directories.cleanup());

describe("a built-in plugin that is not installed", () => {
  it("is listed and shown as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain("tavi.pdf\tbuiltin\tnot installed\tbuilt-in");
    expect(listed.stdout).toContain("tavi.telegram\tbuiltin\tnot installed");
    expect(listed.stdout).toContain("tavi.video\tbuiltin\tnot installed");
    expect(listed.stdout).toContain("tavi.browser\tbuiltin\tenabled");
    expect(listed.stdout).toContain("tavi.persistence\tbuiltin (core)\tenabled");

    const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
    expect(json.plugins.find((plugin) => plugin.id === "tavi.pdf")).toMatchObject({ installed: false });
    expect(json.plugins.find((plugin) => plugin.id === "tavi.browser")).toMatchObject({ installed: true });

    const shown = await tavi(["plugins", "show", "tavi.pdf", ...at]);
    expect(shown.stdout).toContain("not installed");

    const enabled = await tavi(["plugins", "enable", "tavi.pdf", ...at]);
    // Exit 4, its line alone, as every other "not installed" refusal (SER8 INST-18).
    expect(enabled.code).toBe(EXIT.unavailable);
    expect(enabled.stderr).toBe("tavi.pdf is not installed. Install it with: tavi plugins install tavi.pdf\n");
    // One that is installed still switches as before.
    expect((await tavi(["plugins", "disable", "tavi.browser", ...at])).code).toBe(EXIT.ok);
    expect((await tavi(["plugins", "enable", "tavi.browser", ...at])).code).toBe(EXIT.ok);
    // Disabling one that is not installed keeps its setting for when it is back.
    expect((await tavi(["plugins", "disable", "tavi.pdf", ...at])).code).toBe(EXIT.ok);
  });

  it("is not a channel tavi channels can add offline, as setup does not offer it", async () => {
    const at = ["--data-dir", directories.create()];
    const refused = await tavi(["channels", "add", "telegram", "--disabled", ...at]);
    expect(refused.code).toBe(EXIT.unavailable);
    expect(refused.stderr).toContain("tavi.telegram is not installed. Install it with: tavi plugins install tavi.telegram");
    const added = await tavi(["channels", "add", "gmail", "--disabled", ...at]);
    expect(added.code, added.stderr).toBe(EXIT.ok);
  });

  it("doctor lists the missing packages, and how to add each", async () => {
    const at = ["--data-dir", directories.create()];
    const report = JSON.parse((await tavi(["doctor", ...at])).stdout) as {
      pluginPackages: { installed: string[]; missing: { pluginId: string; package: string }[] };
      pluginRegistry: { id: string; installed?: boolean }[];
    };
    expect(report.pluginPackages.missing).toEqual([
      { pluginId: "tavi.telegram", package: "@tavi/plugin-telegram" },
      { pluginId: "tavi.pdf", package: "@tavi/plugin-pdf" },
      { pluginId: "tavi.video", package: "@tavi/plugin-video" },
    ]);
    expect(report.pluginPackages.installed).toContain("tavi.browser");
    expect(report.pluginPackages.installed).not.toContain("tavi.pdf");
    expect(report.pluginRegistry.find((plugin) => plugin.id === "tavi.pdf")).toMatchObject({ installed: false });
    expect(report.pluginRegistry.find((plugin) => plugin.id === "tavi.browser")?.installed).toBeUndefined();

    const text = await tavi(["doctor", "--format", "text", ...at]);
    expect(text.stdout).toContain(
      "– Built-in plugins not installed: tavi.telegram (@tavi/plugin-telegram), tavi.pdf (@tavi/plugin-pdf), tavi.video (@tavi/plugin-video)",
    );
    expect(text.stdout).toContain("fix: tavi plugins install tavi.pdf");
  });

  it("is not offered in setup: voice messages say the video plugin is not installed", async () => {
    const runtime = await composeTaviRuntime(fixtureRuntimeOptions(directories.create()), {
      modelOverride: createFixtureModel({ turns: [{ text: "done" }] }),
    });
    try {
      const facts = await ownerOnboardingDependencies(runtime).facts("default");
      expect(facts.voice).toMatchObject({
        supported: false,
        ready: false,
        unsupported: { key: "onboarding.voice.pluginNotInstalled", params: { plugin: "tavi.video" } },
      });
    } finally {
      await runtime.close();
    }
  });
});

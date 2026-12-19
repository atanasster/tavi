import type { PluginView } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { offeredHere } from "../../src/features/plugins/actions.js";
import { builtinPlatforms, builtinRunsOn } from "../../src/features/plugins/packs-install.js";
import { pluginPackagesReport } from "../../src/features/doctor/reports.js";
import { pluginPackageLines } from "../../src/features/doctor/client.js";
import { readableLogLine } from "../../src/server/log-file.js";
import { EXIT, main } from "../../src/main.js";
import { capture } from "../support/attached-owner.js";
import { coreEnglish } from "@tavi/contracts/locales/core";

/**
 * Pack advice that knows the platform (SER8 INST-8, UI-26), and one exit and one line for "not installed" (INST-18):
 * the macOS-only desktop pack is never offered on Linux or Windows — not by `plugins list` (and so the web UI's
 * Plugins page), not by `doctor`, and `plugins enable` says it cannot run here; a built-in not installed is refused
 * with exit 4 and the plain `error.plugin.notInstalled` line, never `INVALID_INPUT` and exit 2.
 */

const MISSING = new Set(["@tavi/plugin-desktop", "@tavi/plugin-guard"]);

vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return { ...actual, packInstalled: (packageName: string) => !MISSING.has(packageName) && actual.packInstalled(packageName) };
});

const tavi = async (argv: readonly string[]) => {
  const out = capture();
  return { code: await main([...argv], { io: out.io }), stdout: out.stdout(), stderr: out.stderr() };
};

const directories = temporaryDirectories({ prefix: "tavi-plugins-not-here-" });
afterAll(() => directories.cleanup());

const realPlatform = process.platform;
/** Runs as if on `platform`: `process.platform` is what the pack advice reads. */
const onPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: platform, configurable: true });
afterEach(() => onPlatform(realPlatform));

const view = (id: string, installed: boolean | undefined): PluginView =>
  ({ id, kind: "builtin", installed, name: id, description: "", enabled: true, core: false, versions: [] }) as unknown as PluginView;

describe("pack advice that knows the platform", () => {
  it("knows the desktop pack runs only on macOS, and a plugin no pack limits runs anywhere", () => {
    expect(builtinPlatforms("tavi.desktop")).toEqual(["darwin"]);
    expect(builtinRunsOn("tavi.desktop", "darwin")).toBe(true);
    expect(builtinRunsOn("tavi.desktop", "linux")).toBe(false);
    expect(builtinRunsOn("tavi.desktop", "win32")).toBe(false);
    expect(builtinRunsOn("tavi.guard", "linux")).toBe(true);
    expect(builtinRunsOn("tavi.persistence", "linux")).toBe(true);
    const packs = [{ id: "desktop", plugins: ["tavi.desktop"], platforms: ["darwin"] }];
    expect(builtinPlatforms("tavi.desktop", packs)).toEqual(["darwin"]);
    expect(builtinPlatforms("tavi.guard", packs)).toBeUndefined();
  });

  it("lists no built-in not installed whose pack cannot run here, so the web UI never offers it", () => {
    const views = [view("tavi.desktop", false), view("tavi.guard", false), view("tavi.browser", undefined)];
    const elsewhere = (id: string) => id !== "tavi.desktop";
    expect(offeredHere(views, elsewhere).map((plugin) => plugin.id)).toEqual(["tavi.guard", "tavi.browser"]);
    // Installed (or on macOS), it is listed as ever.
    expect(offeredHere([view("tavi.desktop", true)], elsewhere)).toHaveLength(1);
    expect(offeredHere(views, () => true)).toHaveLength(3);
  });

  it("doctor does not call the desktop pack missing where it cannot run, so a full install looks complete", () => {
    const views = [view("tavi.desktop", false)];
    const missing = (runsHere: (id: string) => boolean) =>
      pluginPackagesReport(views, new Map(), runsHere).missing.map((entry) => entry.pluginId);
    expect(missing(() => false)).not.toContain("tavi.desktop");
    expect(missing(() => true)).toContain("tavi.desktop");
  });

  it("plugins list and enable on Linux: the desktop plugin is not offered, and enabling it says why, exit 4", async () => {
    const at = ["--data-dir", directories.create()];
    onPlatform("linux");
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).not.toContain("tavi.desktop");
    expect(listed.stdout).toContain("tavi.guard\tbuiltin\tnot installed");
    const enabled = await tavi(["plugins", "enable", "tavi.desktop", ...at]);
    expect(enabled.code).toBe(EXIT.unavailable);
    expect(enabled.stderr).toBe("tavi.desktop runs only on darwin, not on this computer.\n");
    expect(enabled.stderr).not.toContain("tavi plugins install");
    onPlatform(realPlatform);
    // On macOS it is listed, and enabling it says how to install it.
    if (realPlatform === "darwin") {
      expect((await tavi(["plugins", "list", ...at])).stdout).toContain("tavi.desktop\tbuiltin\tnot installed");
      const advised = await tavi(["plugins", "enable", "tavi.desktop", ...at]);
      expect(advised.stderr).toBe("tavi.desktop is not installed. Install it with: tavi plugins install tavi.desktop\n");
    }
  });
});

describe("one exit and one line for a built-in that is not installed", () => {
  it("refuses enable with exit 4 and the plain line, not INVALID_INPUT and exit 2", async () => {
    const at = ["--data-dir", directories.create()];
    const enabled = await tavi(["plugins", "enable", "tavi.guard", ...at]);
    expect(enabled.code).toBe(EXIT.unavailable);
    expect(enabled.stderr).toBe(`${coreEnglish("error.plugin.notInstalled", { pluginId: "tavi.guard" })}\n`);
  });

  it("doctor marks a built-in a person turned on but is not installed as a warning, before the rest", () => {
    const lines = pluginPackageLines(
      {
        missing: [
          { pluginId: "tavi.pdf", package: "@tavi/plugin-pdf" },
          { pluginId: "tavi.guard", package: "@tavi/plugin-guard", warning: "it is on but tavi.guard is not installed" },
        ],
      },
      coreEnglish,
    );
    expect(lines).toEqual([
      "✗ tavi.guard: it is on but tavi.guard is not installed",
      "    fix: tavi plugins install tavi.guard",
      "– Built-in plugins not installed: tavi.pdf (@tavi/plugin-pdf)",
      "    fix: tavi plugins install tavi.pdf",
    ]);
  });

  it("doctor's text output reads a log line as a warning, not raw JSON", () => {
    expect(
      readableLogLine(
        '{"at":"2026-12-19T00:25:23.895Z","level":"warn","message":"tavi.guard is on but not installed; every shell command asks first","pluginId":"tavi.guard"}',
      ),
    ).toBe("warning: tavi.guard is on but not installed; every shell command asks first");
    expect(readableLogLine('{"level":"error","message":"broken"}')).toBe("error: broken");
    expect(readableLogLine("not json")).toBe("not json");
  });
});

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { packRelease } from "../../../scripts/pack-release.mjs";
import { stopOwner } from "../support/skills.js";
import { walkGuide } from "../support/walk.js";

/**
 * The installer's device profile, then the packs changed by the installed tavi. The release is the one this checkout
 * packs (the walk does not download one from GitHub), installed with the same installer into a throwaway home; the
 * walk's own owner is stopped first, since it runs from the checkout, which has every pack.
 */
const directories = temporaryDirectories();
afterAll(() => directories.cleanup());

let release = "";
let home = "";
/** The installed tavi's entry point, run by Node as the checkout's is. */
const installed = (): string => join(home, "tavi", "app", "node_modules", "@tavi", "cli", "dist", "executable.mjs");
const markerPacks = (): readonly string[] =>
  (JSON.parse(readFileSync(join(home, "tavi", "app", ".tavi-install.json"), "utf8")) as { packs: string[] }).packs;
/** The installed tavi's `--format json` answer, on the walk's data directory. */
const installedJson = <T>(dataDir: string, ...args: string[]): T => {
  const ran = spawnSync(process.execPath, [installed(), ...args, "--format", "json", "--data-dir", dataDir], { encoding: "utf8" });
  expect(ran.status, ran.stderr).toBe(0);
  return JSON.parse(ran.stdout) as T;
};

walkGuide("run-and-maintain/install-only-what-a-device-needs", {
  configured: false,
  timeoutMs: 1_200_000,
  steps: {
    "install-the-core-alone": async (walk) => {
      walk.unwalked("curl from GitHub: the walk installs the release this checkout packs, with the same installer");
      await stopOwner(walk.dataDir);
      release = directories.create("tavi-guide-release-");
      await packRelease(release);
      home = directories.create("tavi-guide-home-");
      const { TAVI_PROFILE, TAVI_INSTALL_PROFILE, TAVI_PACKS, TAVI_VERSION, TAVI_DATA_DIR, ...inherited } = process.env;
      const ran = spawnSync("sh", [join(release, "install.sh")], {
        encoding: "utf8",
        env: {
          ...inherited,
          PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`,
          TAVI_INSTALL_PROFILE: "device",
          TAVI_RELEASE_BASE: release,
          TAVI_HOME: join(home, "tavi"),
          TAVI_BIN_DIR: join(home, "bin"),
          TAVI_SKIP_CHROMIUM: "1",
          TAVI_NO_PATH: "1",
          npm_config_update_notifier: "false",
        },
        timeout: 900_000,
      });
      expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
      expect(markerPacks()).toEqual(["core"]);
      const screen = await walk.terminal({
        title: "tavi plugins show tavi.pdf",
        cli: installed(),
        args: ["plugins", "show", "tavi.pdf"],
        lines: 3,
      });
      expect(screen.join("\n")).toMatch(/state: not installed/);
    },
    "see-what-each-pack-brings": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi plugins available",
        cli: installed(),
        args: ["plugins", "available"],
        cols: 130,
        lines: 17,
      });
      const text = screen.join("\n");
      expect(text).toContain("core: Tavi core");
      expect(text).toMatch(/pdf: PDF reading and writing\n {2}engine · not installed · on once installed · [\d.]+ MB on disk/);
      const { packs } = installedJson<{ packs: { id: string; installed: boolean; cost: unknown[] }[] }>(
        walk.dataDir,
        "plugins",
        "available",
      );
      expect(packs.filter((pack) => pack.installed).map((pack) => pack.id)).toEqual(["core"]);
    },
    "add-a-pack": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi plugins install pdf",
        cli: installed(),
        args: ["plugins", "install", "pdf"],
        cols: 120,
        lines: 4,
      });
      expect(screen.join("\n")).toContain("Installed pdf.");
      expect(markerPacks()).toEqual(["core", "pdf"]);
      expect(existsSync(join(home, "tavi", "app", "node_modules", "@tavi", "plugin-pdf", "package.json"))).toBe(true);
      expect(installedJson<{ installed?: boolean }>(walk.dataDir, "plugins", "show", "tavi.pdf").installed).not.toBe(false);
      walk.unwalked("--restart and --offline: no service manager runs the walk's tavi, and the release folder is local already");
    },
    "take-out-a-pack-you-no-longer-need": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi plugins remove pdf",
        cli: installed(),
        args: ["plugins", "remove", "pdf"],
        cols: 120,
        lines: 3,
      });
      expect(screen.join("\n")).toContain("Removed the pdf pack.");
      expect(markerPacks()).toEqual(["core"]);
      expect(existsSync(join(home, "tavi", "app", "node_modules", "@tavi", "plugin-pdf"))).toBe(false);
      expect(installedJson<{ installed?: boolean }>(walk.dataDir, "plugins", "show", "tavi.pdf").installed).toBe(false);
    },
    "go-back-to-the-install-before": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi plugins install --rollback",
        cli: installed(),
        args: ["plugins", "install", "--rollback"],
        cols: 120,
        lines: 3,
      });
      expect(screen.join("\n")).toContain("Back to the install before, with core, pdf.");
      expect(markerPacks()).toEqual(["core", "pdf"]);
    },
  },
});

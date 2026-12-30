import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { packRelease } from "../../../scripts/pack-release.mjs";
import { walkGuide } from "../support/walk.js";

/** The walk's own release and home, deleted at the end: this account's own files are not touched. */
const directories = temporaryDirectories();
afterAll(() => directories.cleanup());

walkGuide("get-started/install", {
  configured: false,
  timeoutMs: 1_200_000,
  steps: {
    "run-the-installer": async (walk) => {
      walk.unwalked("the download from GitHub: the walk installs the core of the release this checkout packs, with the same installer");
      const release = directories.create("tavi-guide-release-");
      await packRelease(release);
      const home = directories.create("tavi-guide-home-");
      const { TAVI_PROFILE, TAVI_INSTALL_PROFILE, TAVI_PACKS, TAVI_VERSION, TAVI_DATA_DIR, ...inherited } = process.env;
      const env = {
        ...inherited,
        HOME: home,
        SHELL: "/bin/sh",
        ZDOTDIR: "",
        PATH: `${dirname(process.execPath)}${delimiter}/usr/bin${delimiter}/bin`,
        TAVI_RELEASE_BASE: release,
        TAVI_INSTALL_PROFILE: "device",
        TAVI_SKIP_CHROMIUM: "1",
        TAVI_NO_START: "1",
        npm_config_update_notifier: "false",
      };
      const ran = spawnSync("sh", [join(release, "install.sh")], { encoding: "utf8", env, timeout: 900_000 });
      expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
      expect(existsSync(join(home, ".tavi", "app"))).toBe(true);
      // A new terminal finds it.
      const found = spawnSync("sh", ["-c", '. "$HOME/.profile"; command -v tavi'], { encoding: "utf8", env });
      expect(found.stdout.trim()).toBe(join(home, ".local", "bin", "tavi"));
      const screen = await walk.terminal({
        title: "tavi",
        cli: join(home, ".tavi", "app", "node_modules", "@tavi", "cli", "dist", "executable.mjs"),
        args: [],
      });
      expect(screen.join("\n")).toContain("tavi start    Start it in the background, and open its page");
    },
    "open-the-page": async (walk) => {
      walk.unwalked("tavi start: it would run as this account's own service; the walk's owner and canvas are already running");
      const page = await walk.open("/");
      await page.waitForURL(/\/welcome\/who$/);
      await page.locator("#welcome-who").first().waitFor();
      await walk.shot();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.waitForURL(/\/welcome\/model$/);
      await page.getByRole("heading", { name: "Choose the model Tavi thinks with" }).first().waitFor();
    },
    "check-the-sandbox": async (walk) => {
      const screen = await walk.terminal({ title: "tavi sandbox check", args: ["sandbox", "check"] });
      expect(screen.join("\n")).toMatch(/^sandbox: /m);
      const check = walk.taviJson<{ tier: string; checks: { name: string; ok: boolean }[] }>("sandbox", "check");
      expect(check.checks.every((item) => item.ok)).toBe(true);
    },
    "talk-to-it-in-the-terminal-if-you-like": async (walk) => {
      const screen = await walk.terminal({ title: "tavi chat", args: ["chat"], tty: true, input: [{ wait: 6 }] });
      expect(screen.join("\n")).toContain("No model is set up");
      expect(screen.join("\n")).toContain("tavi onboard");
    },
  },
});

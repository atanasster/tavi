import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PackManifest } from "@tavi/contracts";
import { removeTemporaryDirectories, temporaryDirectory } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import { RELEASE_LOCK_FILE, releaseDependencies, windowsOnlyInLock, writeReleaseLock } from "../scripts/pack-release.mjs";

/**
 * The lockfile a release ships (`tavi-lock.json`, `scripts/pack-release.mjs`), which install.sh installs from: what it
 * is resolved for, and in what layout. The real resolution needs the registry; `tests/release.test.ts` makes it under
 * TAVI_RELEASE_INSTALL=1 and installs from it.
 */

afterAll(() => {
  removeTemporaryDirectories();
});

const DIGEST = (fill: string) => fill.repeat(64);

/** A release manifest of two packs: one package each, a third-party package each, and the browser's Playwright. */
const manifest = {
  packs: [
    {
      id: "core",
      packages: [{ name: "@tavi/cli", version: "1.0.0", file: "tavi-cli-1.0.0.tgz", sha256: DIGEST("a") }],
      external: [{ name: "zod", range: "^4.0.0" }],
    },
    {
      id: "browser",
      packages: [{ name: "@tavi/plugin-browser", version: "1.0.0", file: "tavi-plugin-browser-1.0.0.tgz", sha256: DIGEST("b") }],
      external: [
        { name: "playwright", range: "^1.50.0" },
        { name: "ajv", range: "^8.0.0" },
      ],
    },
  ],
} as unknown as PackManifest;

describe("the release's lockfile", () => {
  it("is resolved for every pack's packages by their cached tarball and every third-party package but Playwright", () => {
    expect(releaseDependencies(manifest)).toEqual({
      "@tavi/cli": `file:../cache/${DIGEST("a")}.tgz`,
      "@tavi/plugin-browser": `file:../cache/${DIGEST("b")}.tgz`,
      ajv: "^8.0.0",
      zod: "^4.0.0",
    });
  });

  it("is resolved in the layout install.sh installs in, lock only, and copied into the release", () => {
    const out = temporaryDirectory("tavi-release-lock-");
    writeFileSync(join(out, "tavi-cli-1.0.0.tgz"), "cli");
    writeFileSync(join(out, "tavi-plugin-browser-1.0.0.tgz"), "browser");
    const asked: { cwd: string; args: readonly string[] }[] = [];
    const file = writeReleaseLock(out, manifest, (cwd, args) => {
      asked.push({ cwd, args });
      // As npm sees it: the app beside its cache, each tarball named by its digest.
      expect(cwd.endsWith("app.new")).toBe(true);
      expect(readFileSync(join(cwd, "..", "cache", `${DIGEST("a")}.tgz`), "utf8")).toBe("cli");
      expect(readFileSync(join(cwd, "..", "cache", `${DIGEST("b")}.tgz`), "utf8")).toBe("browser");
      const app = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as Record<string, unknown>;
      expect(app).toEqual({ name: "tavi-app", private: true, version: "0.0.0", dependencies: releaseDependencies(manifest) });
      writeFileSync(join(cwd, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, name: "tavi-app" }));
    });
    expect(file).toBe(RELEASE_LOCK_FILE);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.args).toEqual(expect.arrayContaining(["install", "--package-lock-only", "--ignore-scripts"]));
    expect(JSON.parse(readFileSync(join(out, RELEASE_LOCK_FILE), "utf8"))).toEqual({ lockfileVersion: 3, name: "tavi-app" });
    // The layout it resolved in is gone.
    expect(existsSync(asked[0]?.cwd ?? "")).toBe(false);
  });

  it("marks Windows-only packages optional and win32-only, wherever npm put them, and nothing else (SER8 INST-7)", () => {
    const mxc = { version: "0.4.0", resolved: "https://registry.example/mxc.tgz", peer: true };
    const lock = {
      lockfileVersion: 3,
      packages: {
        "": { name: "tavi-app" },
        "node_modules/@microsoft/mxc-sdk": mxc,
        "node_modules/@anthropic-ai/sandbox-runtime/node_modules/@microsoft/mxc-sdk": mxc,
        "node_modules/@microsoft/mxc-sdk-extra": { version: "1.0.0" },
        "node_modules/node-pty": { version: "1.0.0" },
      },
    };
    const marked = windowsOnlyInLock(lock).packages;
    expect(marked["node_modules/@microsoft/mxc-sdk"]).toEqual({ ...mxc, optional: true, os: ["win32"] });
    expect(marked["node_modules/@anthropic-ai/sandbox-runtime/node_modules/@microsoft/mxc-sdk"]).toEqual({
      ...mxc,
      optional: true,
      os: ["win32"],
    });
    expect(marked["node_modules/@microsoft/mxc-sdk-extra"]).toEqual({ version: "1.0.0" });
    expect(marked["node_modules/node-pty"]).toEqual({ version: "1.0.0" });
    expect(marked[""]).toEqual({ name: "tavi-app" });
  });

  it("fails the pack, with npm's word, when it cannot be resolved", () => {
    const out = temporaryDirectory("tavi-release-lock-");
    writeFileSync(join(out, "tavi-cli-1.0.0.tgz"), "cli");
    writeFileSync(join(out, "tavi-plugin-browser-1.0.0.tgz"), "browser");
    expect(() =>
      writeReleaseLock(out, manifest, () => {
        throw new Error("npm install --package-lock-only failed: ETARGET");
      }),
    ).toThrow(/ETARGET/);
    expect(existsSync(join(out, RELEASE_LOCK_FILE))).toBe(false);
  });
});

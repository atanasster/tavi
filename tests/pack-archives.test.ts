import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { removeTemporaryDirectories, temporaryDirectory } from "@tavi/test-support";

import { archiveFile, nodeRuntime, packsFor, pruneForeignBinaries, withWindowsPackages } from "../scripts/pack-archives.mjs";
import { packRelease, windowsOnlyInLock, writeChecksums } from "../scripts/pack-release.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

afterAll(() => removeTemporaryDirectories());

/** What `packsFor` reads of a pack. */
const pack = (id: string, needs: readonly string[], platforms: readonly string[] | null = null) => ({ id, needs, platforms });

/** The rest of the archives' tests need gpg or a shell: `release.test.ts`. */
describe("a release's archives", () => {
  it("carry a Node.js that every package's engines field takes", () => {
    const floor = /^NODE_FLOOR="([^"]+)"$/m.exec(readFileSync(join(repositoryRoot, "scripts", "install.sh"), "utf8"))?.[1] ?? "";
    expect(nodeRuntime().version.localeCompare(floor, "en", { numeric: true })).toBeGreaterThanOrEqual(0);
  });

  it("are named by their version and system, and SHA256SUMS lists them", () => {
    const release = temporaryDirectory("tavi-archives-");
    const file = archiveFile("1.2.3", "linux-x64");
    expect(file).toBe("tavi-1.2.3-linux-x64.tar.gz");
    writeFileSync(join(release, file), "an archive");
    writeFileSync(join(release, "notes.md"), "not part of it");
    writeChecksums(release);
    expect(readFileSync(join(release, "SHA256SUMS"), "utf8")).toMatch(/^[0-9a-f]{64} {2}tavi-1\.2\.3-linux-x64\.tar\.gz\n$/);
  });

  it("are never left over from another release: packing refuses a folder that has one", async () => {
    const release = temporaryDirectory("tavi-archives-");
    writeFileSync(join(release, archiveFile("1.2.2", "linux-x64")), "an older archive");
    await expect(packRelease(release)).rejects.toThrow(/already holds tarballs \(tavi-1\.2\.2-linux-x64\.tar\.gz\)/);
  });

  it("hold the full profile's packs that run on their system, without those that need one that does not", () => {
    const packs = [pack("core", []), pack("screen", ["core"], ["darwin"]), pack("hands", ["screen"]), pack("pdf", ["core"])];
    const full = ["screen", "hands", "pdf"];
    const manifest = { packs: [...packs, pack("speech", ["core"])], profiles: { full } } as unknown as Parameters<typeof packsFor>[0];
    expect(packsFor(manifest, "darwin").map(({ id }) => id)).toEqual(["core", "screen", "hands", "pdf"]);
    expect(packsFor(manifest, "linux").map(({ id }) => id)).toEqual(["core", "pdf"]);
  });

  it("keep a package's prebuilt addon for their own system alone, however deep it is", () => {
    const modules = temporaryDirectory("tavi-prebuilds-");
    const builds = ["darwin-arm64", "darwin-x64", "darwin-x64+arm64", "linux-arm64", "linux-x64", "linuxmusl-x64", "win32-x64"];
    const places = [join(modules, "pty", "prebuilds"), join(modules, "@a", "b", "node_modules", "pty", "prebuilds")];
    for (const place of places) for (const build of builds) mkdirSync(join(place, build), { recursive: true });
    const addons = join(modules, "sqlite", "prebuilds");
    mkdirSync(addons, { recursive: true });
    for (const build of builds) writeFileSync(join(addons, `${build}.node`), "");
    const sandbox = join(modules, "@microsoft", "mxc-sdk", "bin");
    for (const arch of ["arm64", "x64"]) mkdirSync(join(sandbox, arch), { recursive: true });
    pruneForeignBinaries(modules, { platform: "darwin", arch: "arm64" });
    expect(readdirSync(sandbox)).toEqual(["arm64"]);
    expect(readdirSync(addons).sort()).toEqual(["darwin-arm64.node", "darwin-x64+arm64.node"]);
    for (const place of places) expect(readdirSync(place).sort()).toEqual(["darwin-arm64", "darwin-x64+arm64"]);
  });

  it("ask npm for Windows' own packages as for any other, which it refuses on the system that packs them otherwise", () => {
    const packages = { "": {}, "node_modules/a": { os: ["linux"] }, "node_modules/@microsoft/mxc-sdk": { version: "1.2.0" } };
    expect(withWindowsPackages(windowsOnlyInLock({ packages }))).toEqual({ packages });
  });
});

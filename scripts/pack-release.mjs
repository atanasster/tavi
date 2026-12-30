// Packs a prebuilt Tavi for people who are not building it: every package a
// `tavi` install needs (the set `tests/release.test.ts` packs and installs),
// with the pack manifest, the installer, the schemas archive, the lockfile the
// installer installs from (`tavi-lock.json`) and a checksum list, into
// `release/<version>/`. The release workflow attaches that folder to a GitHub
// Release; `install.sh` reads it back.
//
//   node scripts/pack-release.mjs            # build, then pack
//   node scripts/pack-release.mjs --no-build # pack what is already built
//
// Prints the folder it wrote.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

import { packManifest, tarballFacts, tarEntries } from "./pack-manifest.mjs";
import { readManifest, releasePackageDirectories } from "../tests/support/dependency-rules.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_DIRECTORY = "apps/cli";

/** Run `pnpm` through the workspace's wrapper; any failure ends the script with its status. */
function pnpm(args) {
  const result = spawnSync(process.execPath, [join(root, "scripts", "pnpmw.mjs"), ...args], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** Packs the workspace package in `directory` into `out`: the tarball's file name and `tarballFacts`. */
function packPackage(directory, out) {
  const before = new Set(readdirSync(out));
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts", "pnpmw.mjs"), "--filter", `./${directory}`, "pack", "--pack-destination", out],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  if (result.status !== 0) throw new Error(`packing ${directory} failed:\n${result.stdout}${result.stderr}`);
  // What packing produced, confirmed by its manifest: pnpm's file name does not round-trip every version.
  const produced = readdirSync(out).filter((name) => !before.has(name) && name.endsWith(".tgz"));
  const name = readManifest(root, directory).name;
  const [file] = produced;
  if (produced.length !== 1 || file === undefined)
    throw new Error(`packing ${name} produced ${produced.length} tarballs: ${produced.join(", ")}`);
  withoutSourceMaps(join(out, file));
  const facts = tarballFacts(join(out, file));
  if (facts.name !== name) throw new Error(`packing ${name} produced ${file}, which is ${facts.name}`);
  return { file, ...facts };
}

/**
 * Rewrites the package tarball at `file` without its source maps (`*.map`). The builds keep them for development, but
 * a release leaves them out: on a device they were over half the CLI's files.
 */
export function withoutSourceMaps(file) {
  const entries = [...tarEntries(gunzipSync(readFileSync(file)))];
  const kept = entries.filter(({ name }) => !name.endsWith(".map"));
  if (kept.length === entries.length) return;
  writeFileSync(file, gzipSync(Buffer.concat([...kept.flatMap(({ blocks }) => blocks), Buffer.alloc(1024)]), { level: 9 }));
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** The lockfile a release ships, which install.sh installs from: an npm `package-lock.json` for every pack. */
export const RELEASE_LOCK_FILE = "tavi-lock.json";

/**
 * What a full install's `package.json` depends on, as install.sh writes it: each pack's own packages by their
 * tarball in `../cache/<sha256>.tgz` (the app's cache beside it), and each pack's third-party packages at the range
 * `packs.json` names; Playwright, which install.sh adds after the install and never fails it for, is left out.
 */
export function releaseDependencies(manifest) {
  const dependencies = {};
  for (const pack of manifest.packs) {
    for (const entry of pack.packages) dependencies[entry.name] = `file:../cache/${entry.sha256}.tgz`;
    for (const { name, range } of pack.external) if (name !== "playwright") dependencies[name] = range;
  }
  return Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * `tavi-lock.json` in `out`: npm's lockfile for an install of every pack, resolved now from the registry
 * (`npm install --package-lock-only`, no install scripts) in the layout install.sh installs in (`app.new/` beside
 * `cache/<sha256>.tgz`). An install of fewer packs keeps the versions it names and leaves the rest out, so every
 * install of one release gets the same third-party versions, whenever it runs. Returns its file name.
 */
export function writeReleaseLock(out, manifest, npm = runNpm) {
  const scratch = mkdtempSync(join(tmpdir(), "tavi-release-lock-"));
  try {
    const cache = join(scratch, "cache");
    const app = join(scratch, "app.new");
    mkdirSync(cache);
    mkdirSync(app);
    for (const pack of manifest.packs)
      for (const entry of pack.packages) copyFileSync(join(out, entry.file), join(cache, `${entry.sha256}.tgz`));
    writeFileSync(
      join(app, "package.json"),
      json({ name: "tavi-app", private: true, version: "0.0.0", dependencies: releaseDependencies(manifest) }),
    );
    npm(app, ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"]);
    const lock = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"));
    writeFileSync(join(out, RELEASE_LOCK_FILE), json(windowsOnlyInLock(lock)));
    return RELEASE_LOCK_FILE;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Packages only Windows loads, which npm would otherwise install everywhere: `@microsoft/mxc-sdk`, an optional peer of
 * the sandbox runtime that it and Tavi load on win32 only, is 117 MB of Windows binaries on a Linux device (SER8
 * INST-7). Each is marked optional and win32-only in the lock, so npm leaves it out elsewhere.
 */
export const WINDOWS_ONLY_PACKAGES = ["@microsoft/mxc-sdk"];

/** `lock` with every copy of a {@link WINDOWS_ONLY_PACKAGES} package marked optional and `os: ["win32"]`. */
export function windowsOnlyInLock(lock) {
  if (lock.packages === undefined) return lock;
  const windowsOnly = (path) =>
    WINDOWS_ONLY_PACKAGES.some((name) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`));
  return {
    ...lock,
    packages: Object.fromEntries(
      Object.entries(lock.packages).map(([path, entry]) => [path, windowsOnly(path) ? { ...entry, optional: true, os: ["win32"] } : entry]),
    ),
  };
}

/** `npm <args>` in `cwd`; a failure throws with its output. */
function runNpm(cwd, args) {
  const result = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, npm_config_update_notifier: "false" },
    shell: process.platform === "win32",
  });
  if (result.status !== 0) throw new Error(`npm ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
}

/** What a release ships packed: its packages, and an archive for each system. */
const TARBALL = /\.(?:tgz|tar\.gz)$/;

/**
 * Packs the built workspace into `out`, in this order: every release package but the CLI; the CLI's own copy of the
 * pack manifest (`dist/packs.json`, no tarball names or digests), so it ships inside the CLI; the CLI; the release's
 * `packs.json`; the installer; the schemas (`packSchemas`); the lockfile (`writeReleaseLock`, unless `lock` is
 * false); `SHA256SUMS`. Both manifests are checked against their schemas before they are written.
 * Refuses a folder that already holds a tarball. Returns the release's manifest.
 */
export async function packRelease(out, { lock = true } = {}) {
  mkdirSync(out, { recursive: true });
  // SHA256SUMS lists every tarball in `out`, so one this run did not pack would be listed and shipped while packs.json,
  // which install.sh installs from, leaves it out.
  const stale = readdirSync(out).filter((name) => TARBALL.test(name));
  if (stale.length > 0) throw new Error(`${out} already holds tarballs (${stale.join(", ")}): pack a release into an empty folder`);
  const { EmbeddedPackManifestSchema, PackManifestSchema } = await import("@tavi/contracts");
  const packed = new Map();
  const record = (facts) => packed.set(facts.name, facts);
  for (const directory of releasePackageDirectories(root).filter((directory) => directory !== CLI_DIRECTORY))
    record(packPackage(directory, out));
  const generatedAt = new Date().toISOString();
  // The CLI's own copy names core's size too, which counts the CLI: packed once aside with the copy as it would be
  // without that size, then the copy written with it (a few bytes of digits apart) (SER8 INST-25).
  const aside = mkdtempSync(join(tmpdir(), "tavi-cli-size-"));
  try {
    writeFileSync(join(root, CLI_DIRECTORY, "dist", "packs.json"), json(packManifest(root, packed, { generatedAt, embedded: true })));
    const measured = packPackage(CLI_DIRECTORY, aside);
    packed.set(measured.name, {
      name: measured.name,
      version: measured.version,
      bytes: measured.bytes,
      unpackedBytes: measured.unpackedBytes,
    });
  } finally {
    rmSync(aside, { recursive: true, force: true });
  }
  const embedded = EmbeddedPackManifestSchema.parse(packManifest(root, packed, { generatedAt, embedded: true }));
  writeFileSync(join(root, CLI_DIRECTORY, "dist", "packs.json"), json(embedded));
  record(packPackage(CLI_DIRECTORY, out));
  const manifest = PackManifestSchema.parse(packManifest(root, packed, { generatedAt }));
  writeFileSync(join(out, "packs.json"), json(manifest));
  copyFileSync(join(root, "scripts", "install.sh"), join(out, "install.sh"));
  copyFileSync(join(root, "scripts", "install.ps1"), join(out, "install.ps1"));
  packSchemas(out, manifest.version);
  if (lock) writeReleaseLock(out, manifest);
  writeChecksums(out);
  return manifest;
}

/** The folders under `docs/` that `tavi-schemas-<version>.tgz` carries: the JSON Schemas with their vectors, and the motion and display vectors. */
export const SCHEMA_FOLDERS = ["schemas", "motion-vectors", "display-vectors"];

/**
 * `tavi-schemas-<version>.tgz` in `out`: the contracts as JSON Schemas (`docs/schemas`, their accept and reject vectors
 * in `schemas/vectors`) and the motion and display vectors, for an implementation in another language to check itself
 * against. Not a package: no pack names it, and the installer never reads it. Returns its file name.
 */
export function packSchemas(out, version) {
  const file = `tavi-schemas-${version}.tgz`;
  // macOS's tar would add a `._` file beside each file (COPYFILE_DISABLE) and each file's extended attributes to its
  // header (--no-xattrs), which GNU tar warns about. GNU tar 1.27+ and Windows's bsdtar take the flag too.
  const result = spawnSync("tar", ["--no-xattrs", "-czf", join(out, file), "-C", join(root, "docs"), ...SCHEMA_FOLDERS], {
    encoding: "utf8",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  if (result.status !== 0) throw new Error(`packing the schemas failed:\n${result.stdout}${result.stderr}`);
  return file;
}

/**
 * `SHA256SUMS` in `directory`: one line per tarball and archive
 * (`scripts/pack-archives.mjs`), the pack manifest, the lockfile and the
 * installer, as `sha256sum -c` and `shasum -a 256 -c` read
 * them. install.sh checks packs.json and the lockfile against their lines, and
 * each tarball of the packs it installs against its line and packs.json's digest.
 */
export function writeChecksums(directory) {
  const files = readdirSync(directory)
    .filter((name) => TARBALL.test(name) || ["packs.json", RELEASE_LOCK_FILE, "install.sh", "install.ps1"].includes(name))
    .sort();
  const sums = files.map(
    (name) =>
      `${createHash("sha256")
        .update(readFileSync(join(directory, name)))
        .digest("hex")}  ${name}`,
  );
  writeFileSync(join(directory, "SHA256SUMS"), `${sums.join("\n")}\n`);
}

/**
 * The `## <heading>` section of the changelog, without its heading line, or
 * `undefined`. A heading may go on after the version: `## 0.2.0 — 2026-11-20`.
 */
export function changelogSection(changelog, heading) {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => {
    const trimmed = line.trim();
    return trimmed === `## ${heading}` || trimmed.startsWith(`## ${heading} `);
  });
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

async function main() {
  const version = JSON.parse(readFileSync(join(root, "apps", "cli", "package.json"), "utf8")).version;
  const out = join(root, "release", version);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  if (!process.argv.includes("--no-build")) pnpm(["run", "build"]);
  await packRelease(out);

  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const notes = changelogSection(changelog, version) ?? changelogSection(changelog, "Unreleased") ?? "";
  const install = [
    "## Install",
    "",
    "macOS, Linux or WSL2:",
    "",
    "```bash",
    "curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh",
    "```",
    "",
    "Windows 11 (x64 or ARM64):",
    "",
    "```powershell",
    "irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex",
    "```",
    "",
    "Then `tavi setup`. Nothing has to be there before: Tavi brings its own Node.js. Both installers verify every file against `SHA256SUMS`.",
  ].join("\n");
  writeFileSync(join(out, "RELEASE_NOTES.md"), `${install}\n\n${notes}\n`);

  process.stdout.write(`${out}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

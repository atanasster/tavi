// Packs a prebuilt Tavi for people who are not building it: every package a
// `tavi` install needs (the set `tests/release.test.ts` packs and installs),
// with the pack manifest, the installer, the schemas archive and a checksum list, into
// `release/<version>/`. The release workflow attaches that folder to a GitHub
// Release; `install.sh` reads it back.
//
//   node scripts/pack-release.mjs            # build, then pack
//   node scripts/pack-release.mjs --no-build # pack what is already built
//
// Prints the folder it wrote.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * Packs the built workspace into `out`, in this order: every release package but the CLI; the CLI's own copy of the
 * pack manifest (`dist/packs.json`, no tarball names or digests), so it ships inside the CLI; the CLI; the release's
 * `packs.json`; the installer; the schemas (`packSchemas`); `SHA256SUMS`. Both manifests are checked against their
 * schemas before they are written.
 * Refuses a folder that already holds a tarball. Returns the release's manifest.
 */
export async function packRelease(out) {
  mkdirSync(out, { recursive: true });
  // SHA256SUMS lists every tarball in `out`, so one this run did not pack would be listed and shipped while packs.json,
  // which install.sh installs from, leaves it out.
  const stale = readdirSync(out).filter((name) => name.endsWith(".tgz"));
  if (stale.length > 0) throw new Error(`${out} already holds tarballs (${stale.join(", ")}): pack a release into an empty folder`);
  const { EmbeddedPackManifestSchema, PackManifestSchema } = await import("@tavi/contracts");
  const packed = new Map();
  const record = (facts) => packed.set(facts.name, facts);
  for (const directory of releasePackageDirectories(root).filter((directory) => directory !== CLI_DIRECTORY))
    record(packPackage(directory, out));
  const generatedAt = new Date().toISOString();
  const embedded = EmbeddedPackManifestSchema.parse(packManifest(root, packed, { generatedAt, embedded: true }));
  writeFileSync(join(root, CLI_DIRECTORY, "dist", "packs.json"), json(embedded));
  record(packPackage(CLI_DIRECTORY, out));
  const manifest = PackManifestSchema.parse(packManifest(root, packed, { generatedAt }));
  writeFileSync(join(out, "packs.json"), json(manifest));
  copyFileSync(join(root, "scripts", "install.sh"), join(out, "install.sh"));
  packSchemas(out, manifest.version);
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
 * `SHA256SUMS` in `directory`: one line per tarball, the pack manifest and the
 * installer, as `sha256sum -c` and `shasum -a 256 -c` read them. install.sh
 * checks packs.json against its line, and each tarball of the packs it installs
 * against its line and packs.json's digest.
 */
export function writeChecksums(directory) {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".tgz") || name === "packs.json" || name === "install.sh")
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
    "macOS, Linux or WSL2, with Node.js 24.15.0 or later:",
    "",
    "```bash",
    "curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh",
    "```",
    "",
    "Then `tavi setup`. The installer verifies every file against `SHA256SUMS`.",
  ].join("\n");
  writeFileSync(join(out, "RELEASE_NOTES.md"), `${install}\n\n${notes}\n`);

  process.stdout.write(`${out}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

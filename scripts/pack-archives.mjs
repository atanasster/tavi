// Packs a release's archives: for each system Tavi runs on, one file with the full
// profile installed and a Node.js of its own, so a computer with no Node.js can
// run it. `scripts/install.sh` and `install.ps1` unpack one as `$TAVI_HOME/app`:
//
//   node/                Node.js as nodejs.org ships it, with npm and its licence, less what NODE_LEFT_OUT names
//   node_modules/        what `npm install` puts there from the release's lockfile, and Playwright
//   package.json, package-lock.json
//
// The installer adds the marker that makes the folder a whole install, and the `tavi` command.
//
//   node scripts/pack-archives.mjs                      # every system, into release/<version>/
//   node scripts/pack-archives.mjs --target linux-x64   # one (repeatable)
//
// Run it after scripts/pack-release.mjs, whose folder it reads and adds to; it
// writes SHA256SUMS again. It runs on macOS or Linux for every target: npm is
// told the system to install for, and no install script runs. It downloads
// Node.js from nodejs.org and packages from the npm registry, and needs `gpg`,
// `tar` and `unzip`.
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { RELEASE_LOCK_FILE, WINDOWS_ONLY_PACKAGES, releaseDependencies, writeChecksums } from "./pack-release.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = join(root, "scripts", "node-runtime");

/** The systems an archive is made for, by the name in its file name: Node's own words for each. */
export const ARCHIVE_TARGETS = {
  "darwin-arm64": { platform: "darwin", arch: "arm64" },
  "darwin-x64": { platform: "darwin", arch: "x64" },
  "linux-arm64": { platform: "linux", arch: "arm64" },
  "linux-x64": { platform: "linux", arch: "x64" },
  "win32-arm64": { platform: "win32", arch: "arm64" },
  "win32-x64": { platform: "win32", arch: "x64" },
};

/** `tavi-<version>-<target>.tar.gz`, as both installers ask for it. */
export const archiveFile = (version, target) => `tavi-${version}-${target}.tar.gz`;

/** Runs a program; a failure throws with what it printed. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 2 ** 20, ...options });
  if (result.error !== undefined) throw new Error(`${command} could not be run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  return result.stdout ?? "";
}

/** Which Node.js the archives carry, and the people whose signature on it counts (`scripts/node-runtime/`). */
export function nodeRuntime(folder = RUNTIME) {
  const { version, signers } = JSON.parse(readFileSync(join(folder, "node-runtime.json"), "utf8"));
  return { version, signers: Object.keys(signers), keys: join(folder, "release-keys.asc") };
}

/**
 * The checksums in `signed`, a clear-signed `SHASUMS256.txt.asc`: read only once gpg says one of `signers` made the
 * signature, with the keys kept in the repository and no others. Throws otherwise.
 */
export function signedChecksums(signed, { signers, keys }) {
  // A short path: gpg's agent keeps a socket in it, whose path may be 100 characters.
  const home = mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "tavi-gpg-"));
  const gpg = (args, options) => run("gpg", ["--homedir", home, "--batch", "--no-autostart", ...args], options);
  try {
    chmodSync(home, 0o700);
    gpg(["--quiet", "--import", keys]);
    const text = join(home, "sums.txt");
    const status = gpg(["--status-fd", "1", "--output", text, "--decrypt"], { input: signed });
    // gpg answers alike for a key that is no longer good, but for this line: GOODSIG is said of a good one alone.
    if (!/^\[GNUPG:\] GOODSIG /m.test(status)) throw new Error("Node.js's checksums have no good signature by a key that is still valid");
    // VALIDSIG's last field is the primary key's fingerprint, whichever of its subkeys signed.
    const by = [...status.matchAll(/^\[GNUPG:\] VALIDSIG .* ([0-9A-F]{40})$/gm)].map((match) => match[1]);
    if (!by.some((fingerprint) => signers.includes(fingerprint)))
      throw new Error(`Node.js's checksums are signed by ${by.join(", ") || "nobody known"}, not by one of its releasers`);
    const lines = readFileSync(text, "utf8").split("\n");
    return new Map(lines.flatMap((line) => (/^[0-9a-f]{64} {2}\S+$/.test(line) ? [[line.slice(66), line.slice(0, 64)]] : [])));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** The file on nodejs.org that holds Node.js `version` for a target. */
function nodeFile(version, { platform, arch }) {
  return platform === "win32" ? `node-v${version}-win-${arch}.zip` : `node-v${version}-${platform}-${arch}.tar.gz`;
}

/** What of Node's folder an archive leaves out: a person who runs Tavi compiles nothing and reads no manual there. */
const NODE_LEFT_OUT = ["include", "share", "CHANGELOG.md", "README.md", "lib/node_modules/corepack", "node_modules/corepack"];
const NODE_COMMANDS_LEFT_OUT = /^(?:corepack|install_tools\.bat|nodevars\.bat)/;

/** Puts Node.js for `target` in `to`, its file checked against the signed checksums. */
async function addNode(to, target, runtime, sums, scratch) {
  const file = nodeFile(runtime.version, target);
  const expected = sums.get(file);
  if (expected === undefined) throw new Error(`Node.js ${runtime.version} has no ${file}`);
  const bytes = await download(`https://nodejs.org/dist/v${runtime.version}/${file}`);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) throw new Error(`${file} does not match Node.js's signed checksums`);
  const packed = join(scratch, file);
  writeFileSync(packed, bytes);
  const unpacked = join(scratch, "node-unpacked");
  mkdirSync(unpacked);
  if (file.endsWith(".zip")) run("unzip", ["-q", packed, "-d", unpacked]);
  else run("tar", ["-xzf", packed, "-C", unpacked]);
  const [folder] = readdirSync(unpacked);
  renameSync(join(unpacked, folder), to);
  for (const path of NODE_LEFT_OUT) rmSync(join(to, path), { recursive: true, force: true });
  const commands = target.platform === "win32" ? to : join(to, "bin");
  for (const name of readdirSync(commands)) if (NODE_COMMANDS_LEFT_OUT.test(name)) rmSync(join(commands, name));
  if (!existsSync(join(to, "LICENSE"))) throw new Error(`${file} has no LICENSE`);
}

/** The full profile's packs as an installer chooses them on `platform`: with what each needs, less what does not run there. */
export function packsFor(manifest, platform) {
  const wanted = new Set(["core", ...manifest.profiles.full]);
  for (const id of wanted) for (const need of manifest.packs.find((pack) => pack.id === id)?.needs ?? []) wanted.add(need);
  const kept = new Map(
    manifest.packs
      .filter(({ id, platforms }) => wanted.has(id) && (platforms == null || platforms.includes(platform)))
      .map((pack) => [pack.id, pack]),
  );
  for (let dropped = true; dropped; ) {
    dropped = false;
    for (const pack of kept.values())
      if (!pack.needs.every((need) => kept.has(need))) {
        kept.delete(pack.id);
        dropped = true;
      }
  }
  return [...kept.values()];
}

/**
 * Takes out of `modules` what only another system can load: packages carry a prebuilt addon for each in `prebuilds`,
 * as `<platform>-<arch>.node` or a folder `<platform>-<arch>`, and Windows' sandbox its programs in `bin/<arch>`.
 */
export function pruneForeignBinaries(modules, { platform, arch }) {
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    const folder = join(entry.parentPath, entry.name);
    // The listing was made before anything was taken out of it.
    if (!entry.isDirectory() || !existsSync(folder)) continue;
    const foreign =
      entry.name === "prebuilds"
        ? (name) => {
            const [system, ...arches] = name.replace(/\.node$/, "").split(/[-+]/);
            return system !== platform || !arches.includes(arch);
          }
        : folder.endsWith(join("@microsoft", "mxc-sdk", "bin"))
          ? (name) => ["arm64", "x64"].includes(name) && name !== arch
          : () => false;
    for (const name of readdirSync(folder).filter(foreign)) rmSync(join(folder, name), { recursive: true, force: true });
  }
}

/**
 * `lock` with the packages the release's lockfile keeps for Windows alone (`windowsOnlyInLock`) as any other: npm holds
 * one it was asked for by name against the system it runs on, whichever system it installs for.
 */
export function withWindowsPackages(lock) {
  const plain = ({ os: _os, optional: _optional, ...entry }) => entry;
  return {
    ...lock,
    packages: Object.fromEntries(
      Object.entries(lock.packages).map(([path, entry]) => [
        path,
        WINDOWS_ONLY_PACKAGES.some((name) => path.endsWith(`node_modules/${name}`)) ? plain(entry) : entry,
      ]),
    ),
  };
}

/**
 * npm writes a package's commands for the system it runs on, unless this says another. On Windows they are files beside
 * a link's name, and npm installs a package again whose files are not there, from a tarball an archive does not have.
 */
const SHIMS_FOR = "__TESTING_BIN_LINKS_PLATFORM__";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Builds the app folder for `target` from the release in `release`, in `scratch`. Returns its path. */
async function buildApp(release, manifest, target, runtime, sums, scratch) {
  // Laid out as an installed one: the app beside `cache/`, where its package.json names Tavi's own packages.
  const app = join(scratch, "app");
  const cache = join(scratch, "cache");
  mkdirSync(app);
  mkdirSync(cache);
  const packs = packsFor(manifest, target.platform);
  for (const pack of packs) for (const entry of pack.packages) copyFileSync(join(release, entry.file), join(cache, `${entry.sha256}.tgz`));
  writeFileSync(
    join(app, "package.json"),
    json({ name: "tavi-app", private: true, version: "0.0.0", dependencies: releaseDependencies({ ...manifest, packs }) }),
  );
  const lock = JSON.parse(readFileSync(join(release, RELEASE_LOCK_FILE), "utf8"));
  writeFileSync(join(app, "package-lock.json"), json(target.platform === "win32" ? withWindowsPackages(lock) : lock));
  const windows = target.platform === "win32";
  const npm = (...packages) =>
    run(
      "npm",
      [
        "install",
        `--os=${target.platform}`,
        `--cpu=${target.arch}`,
        ...(target.platform === "linux" ? ["--libc=glibc"] : []),
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--loglevel=error",
        ...packages,
      ],
      { cwd: app, env: { ...process.env, npm_config_update_notifier: "false", ...(windows ? { [SHIMS_FOR]: "win32" } : {}) } },
    );
  npm();
  // The engine of the browser tools, at the version their pack names. Its Chromium is not here.
  const playwright = packs.flatMap(({ external }) => external).find(({ name }) => name === "playwright");
  if (playwright !== undefined) npm(`playwright@${playwright.range}`);
  if (windows && !existsSync(join(app, "node_modules", ".bin", "tavi.cmd")))
    throw new Error(`npm wrote no commands for Windows (${SHIMS_FOR}): an install could not change its packs`);
  pruneForeignBinaries(join(app, "node_modules"), target);
  // Without its own system's build an archive installs and then does not start, and no runner tries every one.
  const addon = join("node_modules", "better-sqlite3", "prebuilds", `${target.platform}-${target.arch}.node`);
  if (!existsSync(join(app, addon))) throw new Error(`the archive for ${target.platform}-${target.arch} would have no ${addon}`);
  await addNode(join(app, "node"), target, runtime, sums, scratch);
  return app;
}

/** Packs `app` into `out`: no owner, no extended attributes, so it unpacks alike everywhere. */
function packApp(app, out) {
  const bsd = run("tar", ["--version"]).startsWith("bsdtar");
  const owner = bsd ? ["--uid", "0", "--gid", "0", "--uname", "", "--gname", ""] : ["--owner=0", "--group=0", "--numeric-owner"];
  run("tar", ["--no-xattrs", ...owner, "-czf", out, "-C", app, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
}

/** Adds an archive for each of `targets` to the release in `release`, and lists them in its SHA256SUMS. */
export async function packArchives(release, targets = Object.keys(ARCHIVE_TARGETS)) {
  const manifest = JSON.parse(readFileSync(join(release, "packs.json"), "utf8"));
  const runtime = nodeRuntime();
  const signed = await download(`https://nodejs.org/dist/v${runtime.version}/SHASUMS256.txt.asc`);
  const sums = signedChecksums(signed, runtime);
  for (const name of targets) {
    const scratch = mkdtempSync(join(tmpdir(), "tavi-archive-"));
    try {
      const app = await buildApp(release, manifest, ARCHIVE_TARGETS[name], runtime, sums, scratch);
      const file = archiveFile(manifest.version, name);
      packApp(app, join(scratch, file));
      cpSync(join(scratch, file), join(release, file));
      process.stdout.write(`${file}\n`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  writeChecksums(release);
}

async function main() {
  const { values } = parseArgs({ options: { target: { type: "string", multiple: true }, release: { type: "string" } } });
  const unknown = (values.target ?? []).filter((name) => !(name in ARCHIVE_TARGETS));
  if (unknown.length > 0) throw new Error(`no such target: ${unknown.join(", ")} (they are ${Object.keys(ARCHIVE_TARGETS).join(", ")})`);
  const { version } = JSON.parse(readFileSync(join(root, "apps", "cli", "package.json"), "utf8"));
  await packArchives(values.release ?? join(root, "release", version), values.target);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

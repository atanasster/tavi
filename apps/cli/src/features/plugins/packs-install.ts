import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { cp, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { EmbeddedPackManifestSchema, PackManifestSchema, type EmbeddedPackManifest, type PackManifest } from "@tavi/contracts";
import { coreEnglish, type CoreKey } from "@tavi/contracts/locales/core";
import { errorMessage } from "@tavi/contracts/util";
import { sleep } from "@tavi/node-kit";
import { z } from "zod";

/**
 * Adding, removing and rolling back capability packs in an install `scripts/install.sh` made: the same steps as the
 * installer, so the two cannot drift. A pack's packages are installed into a copy of the app (`app.new`), checked, and
 * swapped in by two renames (`app` → `app.old`, `app.new` → `app`); a run stopped between them is finished or undone
 * by the next (the new tree is complete once its marker is written). One run at a time, under the installer's lock.
 * npm, the network and the processes are reached through `PackDeps`, which a test fakes.
 */

/** The marker an install leaves in `$TAVI_HOME/app`: what it installed, and from where. */
export const INSTALL_MARKER = ".tavi-install.json";
/** Where the release a version came from is, when the marker names none that serves it. */
const RELEASE_REPOSITORY = "atanasster/tavi";

const InstallMarkerSchema = z.object({
  schema: z.literal(1),
  version: z.string(),
  releaseBase: z.string(),
  packs: z.array(z.string()),
});
export type InstallMarker = z.infer<typeof InstallMarkerSchema>;

/** The installer's strict patterns: a tarball's file name, a third-party package's name and range (`install.sh`). */
const TARBALL_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/;
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PACKAGE_RANGE = /^[0-9A-Za-z.^~<>=|*+][0-9A-Za-z.^~<>=|*+ -]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** A pack's id: never a plugin's (`acme.weather`, always dotted) nor a folder's path. */
export const PACK_ID = /^[a-z][a-z0-9-]*$/;

/** How this Tavi was installed: by the installer (its packs can change), from a checkout, or by a package manager. */
export type Installation =
  | { readonly kind: "managed"; readonly home: string; readonly app: string; readonly marker: InstallMarker; readonly cliPackage: string }
  | { readonly kind: "source"; readonly cliPackage: string }
  /** The installer's layout with no marker: an install from before pack changes, which the installer marks when run again. */
  | { readonly kind: "unmarked"; readonly home: string; readonly cliPackage: string }
  | { readonly kind: "package-manager"; readonly cliPackage: string };

/** The CLI's own package folder: the nearest `package.json` named `@tavi/cli` above `from` (`src/` or `dist/` alike). */
function cliPackageDirectory(from: string = fileURLToPath(import.meta.url)): string {
  for (let directory = dirname(from); ; directory = dirname(directory)) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { readonly name?: unknown };
      if (manifest.name === "@tavi/cli") return directory;
    } catch {
      // No manifest here, or one that is not JSON: keep going up.
    }
    if (dirname(directory) === directory) throw new Error(`no @tavi/cli package above ${from}`);
  }
}

/**
 * Which kind of install the CLI at `cliPackage` is. The installer puts it at `$TAVI_HOME/app/node_modules/@tavi/cli`
 * and marks `app` (`INSTALL_MARKER`; one from before the marker is `unmarked`); any other `node_modules` is a package
 * manager's; anything else is a checkout.
 */
export function locateInstallation(cliPackage: string = cliPackageDirectory()): Installation {
  const real = realpathSync(cliPackage);
  const parts = real.split(sep);
  const app = dirname(dirname(dirname(real)));
  if (parts.at(-1) === "cli" && parts.at(-2) === "@tavi" && parts.at(-3) === "node_modules" && basename(app) === "app") {
    const markerPath = join(app, INSTALL_MARKER);
    if (existsSync(markerPath)) {
      let marker: InstallMarker;
      try {
        marker = InstallMarkerSchema.parse(JSON.parse(readFileSync(markerPath, "utf8")));
      } catch {
        throw new PackError("failed", say("cli.packs.markerUnreadable", { path: markerPath }));
      }
      return { kind: "managed", home: dirname(app), app, marker, cliPackage: real };
    }
    return { kind: "unmarked", home: dirname(app), cliPackage: real };
  }
  return parts.includes("node_modules") ? { kind: "package-manager", cliPackage: real } : { kind: "source", cliPackage: real };
}

/** The CLI's own copy of its release's pack manifest (`dist/packs.json`), or `undefined` when this build has none. */
export function embeddedManifest(cliPackage: string): EmbeddedPackManifest | undefined {
  const path = join(cliPackage, "dist", "packs.json");
  if (!existsSync(path)) return undefined;
  return EmbeddedPackManifestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** A manifest of either kind: the packs and their needs are the same in both. */
type AnyManifest = PackManifest | EmbeddedPackManifest;
type AnyPack = AnyManifest["packs"][number];

/**
 * In a checkout, which has no `dist/packs.json` until a release is packed, the packs as `scripts/packs.config.json`
 * names them (their ids and plugins); `undefined` when it cannot be read.
 */
export function checkoutPacks(
  cliPackage: string,
): readonly { readonly id: string; readonly plugins: readonly string[]; readonly platforms: readonly string[] | null }[] | undefined {
  try {
    const config = JSON.parse(readFileSync(join(cliPackage, "..", "..", "scripts", "packs.config.json"), "utf8")) as {
      readonly packs?: readonly { readonly id?: unknown; readonly plugins?: unknown; readonly platforms?: unknown }[];
    };
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
    return (config.packs ?? []).flatMap((pack) =>
      typeof pack.id === "string"
        ? [{ id: pack.id, plugins: strings(pack.plugins), platforms: Array.isArray(pack.platforms) ? strings(pack.platforms) : null }]
        : [],
    );
  } catch {
    return undefined;
  }
}

/** The packs this Tavi knows, with their platforms: its release's `dist/packs.json`, else a checkout's config. */
let knownPacks:
  | readonly { readonly id: string; readonly plugins: readonly string[]; readonly platforms: readonly string[] | null }[]
  | undefined;
function packsKnownHere(): typeof knownPacks {
  if (knownPacks !== undefined) return knownPacks;
  try {
    const cliPackage = cliPackageDirectory();
    knownPacks = embeddedManifest(cliPackage)?.packs ?? checkoutPacks(cliPackage) ?? [];
  } catch {
    knownPacks = [];
  }
  return knownPacks;
}

/**
 * The platforms a built-in plugin's pack runs on when that is not every one (`tavi.desktop`'s `darwin`), or
 * `undefined` when it runs anywhere or no pack brings it. Advice to install it is given only where it runs (SER8 INST-8).
 */
export function builtinPlatforms(
  pluginId: string,
  packs: readonly {
    readonly id: string;
    readonly plugins: readonly string[];
    readonly platforms: readonly string[] | null;
  }[] = packsKnownHere() ?? [],
): readonly string[] | undefined {
  const pack = packs.find((candidate) => candidate.plugins.includes(pluginId));
  return pack?.platforms ?? undefined;
}

/** Whether a built-in plugin's pack runs on `platform` (one no pack brings runs everywhere). */
export function builtinRunsOn(
  pluginId: string,
  platform: string = process.platform,
  packs?: Parameters<typeof builtinPlatforms>[1],
): boolean {
  const platforms = builtinPlatforms(pluginId, packs);
  return platforms === undefined || platforms.includes(platform);
}

/** The pack `target` names: a pack's id, or a built-in plugin id it brings; `undefined` for neither. */
export function packOf<P extends { readonly id: string; readonly plugins: readonly string[] }>(
  manifest: { readonly packs: readonly P[] },
  target: string,
): P | undefined {
  return manifest.packs.find((pack) => pack.id === target) ?? manifest.packs.find((pack) => pack.plugins.includes(target));
}

/** Whether `pack` runs on `platform`. */
const runsOn = (pack: AnyPack, platform: string): boolean => pack.platforms === null || pack.platforms.includes(platform);

/** A refusal or failure with the exit it maps to; its message is the line printed. */
export class PackError extends Error {
  readonly exit: "usage" | "failed" | "unavailable" | "owned";
  constructor(exit: PackError["exit"], message: string) {
    super(message);
    this.exit = exit;
  }
}

/** The English words of `key` (they are in every language's catalogue; the CLI's stderr keeps English). */
function say(key: CoreKey, params: Readonly<Record<string, string>> = {}): string {
  return coreEnglish(key, params);
}

/** A `tavi serve` running from an install. */
export interface OwnerProcess {
  readonly pid: number;
  /** Whether a service manager (launchd, systemd) started it, and so starts it again when it stops. */
  readonly serviceManaged: boolean;
}

/** What the pack steps reach outside the files: a test fakes each. */
export interface PackDeps {
  readonly platform: NodeJS.Platform;
  /** The bytes at a URL; throws when they cannot be fetched. */
  readonly fetch: (url: string) => Promise<Uint8Array>;
  /** `npm <args>` in `cwd`: its exit code and its output. */
  readonly npm: (args: readonly string[], cwd: string, offline: boolean) => Promise<{ readonly code: number; readonly output: string }>;
  /** `node <args>` in `cwd` (the new install's `tavi --version`, Playwright's browser download). */
  readonly node: (args: readonly string[], cwd: string) => Promise<{ readonly code: number; readonly output: string }>;
  /** The owners running code from `app`. */
  readonly owners: (app: string) => Promise<readonly OwnerProcess[]>;
  /** Whether this process may signal `pid` (false when it runs as another user). */
  readonly mayStop: (pid: number) => boolean;
  /** Stops an owner; whether it exited. */
  readonly stop: (pid: number) => Promise<boolean>;
  /**
   * `trees`, the folders about to be renamed, and the folders holding them, flushed to disk before the renames that
   * make one the install (`flushWithin`: never every filesystem, never failing the change).
   */
  readonly sync: (trees: readonly string[]) => Promise<void>;
  /** A progress line. */
  readonly say: (line: string) => void;
  /** `rename`, which a test makes fail to stop a run between the two renames. */
  readonly rename: (from: string, to: string) => Promise<void>;
  /** Whether Playwright and its Chromium are skipped (`TAVI_SKIP_CHROMIUM`, as the installer reads it). */
  readonly skipChromium: boolean;
}

/** One change of the installed packs. */
export type PackRequest =
  | { readonly action: "install"; readonly target: string; readonly from?: string; readonly offline: boolean; readonly restart: boolean }
  | { readonly action: "remove"; readonly target: string; readonly offline: boolean; readonly restart: boolean }
  | { readonly action: "rollback"; readonly restart: boolean };

/** Where a managed install keeps its trees, its lock and its cache. */
function paths(home: string) {
  return {
    app: join(home, "app"),
    next: join(home, "app.new"),
    old: join(home, "app.old"),
    lock: join(home, ".install.lock"),
    cache: join(home, "cache"),
  };
}

/**
 * Step 0, as the installer does it: with no `app`, a run stopped between its renames is finished when the new tree is
 * complete (its marker written, the last thing a run does in it), else the tree before is put back.
 */
export async function recoverSwap(home: string, deps: Pick<PackDeps, "say" | "rename">): Promise<void> {
  const at = paths(home);
  if (existsSync(at.app)) return;
  if (existsSync(join(at.next, INSTALL_MARKER))) {
    deps.say(say("cli.packs.recoverFinish"));
    await deps.rename(at.next, at.app);
    await rm(at.old, { recursive: true, force: true });
  } else if (existsSync(at.old)) {
    deps.say(say("cli.packs.recoverUndo"));
    await deps.rename(at.old, at.app);
    await rm(at.next, { recursive: true, force: true });
  }
}

/**
 * What an interrupted run leaves, as the installer's trap does: the lock, and `app.new` unless it is complete (its
 * marker written), which the next run's recovery then finishes.
 */
export function interruptedCleanup(home: string): void {
  const at = paths(home);
  if (!existsSync(join(at.next, INSTALL_MARKER))) rmSync(at.next, { recursive: true, force: true });
  rmSync(at.lock, { recursive: true, force: true });
}

/** Whether process `pid` is there: only ESRCH says it is gone (EPERM is another user's, still running). */
export function processAlive(pid: number, kill: (pid: number, signal: 0) => unknown = (id, signal) => process.kill(id, signal)): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code !== "ESRCH";
  }
}

/**
 * Takes the installer's lock on `home`: the folder, with this process's id in `pid` (as `install.sh` writes it). A
 * lock whose `pid` names a process that is gone was left by an install that stopped: said, removed and taken, once.
 * One with no readable `pid` is taken as live.
 */
export async function takeInstallLock(
  home: string,
  say_: (line: string) => void,
  alive: (pid: number) => boolean = processAlive,
): Promise<void> {
  const { lock } = paths(home);
  // Busy, not owned: exit 5 is only ever about the data directory's owner (CLI.md, SER8 INST-18).
  const locked = () => new PackError("unavailable", say("cli.packs.locked", { home, lock }));
  for (let attempt = 0; ; attempt += 1) {
    try {
      await mkdir(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = await lockHolder(lock);
      if (attempt > 0 || holder === undefined || holder === process.pid || alive(holder)) throw locked();
      // Moved aside in one step, then checked: of two runs that saw the same dead holder, only one moves its lock, and
      // a lock a live run made meanwhile is put back rather than removed.
      const aside = `${lock}.stale-${process.pid}`;
      try {
        await rename(lock, aside);
      } catch {
        throw locked();
      }
      if ((await lockHolder(aside)) !== holder) {
        await rename(aside, lock).catch(() => undefined);
        throw locked();
      }
      say_(say("cli.packs.staleLock"));
      await rm(aside, { recursive: true, force: true });
      continue;
    }
    // The lock is ours from here: one whose holder could not be written would never be taken over, so it goes.
    try {
      await writeFile(join(lock, "pid"), String(process.pid));
      return;
    } catch (error) {
      await rm(lock, { recursive: true, force: true });
      throw error;
    }
  }
}

/** The process id a lock's `pid` file names; none when it is absent or not a number. */
async function lockHolder(lock: string): Promise<number | undefined> {
  try {
    const text = (await readFile(join(lock, "pid"), "utf8")).trim();
    return /^[0-9]+$/.test(text) ? Number(text) : undefined;
  } catch {
    return undefined;
  }
}

/** The installer's lock on `home`, held while `work` runs; Ctrl-C, SIGTERM or SIGHUP cleans up and exits 130. */
async function withInstallLock<T>(home: string, say_: (line: string) => void, work: () => Promise<T>): Promise<T> {
  const { lock } = paths(home);
  await takeInstallLock(home, say_);
  const interrupted = () => {
    interruptedCleanup(home);
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  process.once("SIGHUP", interrupted);
  try {
    return await work();
  } finally {
    process.removeListener("SIGINT", interrupted);
    process.removeListener("SIGTERM", interrupted);
    process.removeListener("SIGHUP", interrupted);
    await rm(lock, { recursive: true, force: true });
  }
}

/**
 * Removes the binaries `tree`'s `node_modules` holds for other platforms, as `install.sh` does before it writes the
 * marker: off Windows, `@microsoft/mxc-sdk/bin` (the Windows sandbox's), and every `node-pty/prebuilds/<dir>` not
 * named for `platform`. Only those well-known paths are touched.
 */
export async function pruneForeignBinaries(tree: string, platform: NodeJS.Platform): Promise<void> {
  const modules = join(tree, "node_modules");
  if (!existsSync(modules)) return;
  const entries = await readdir(modules, { recursive: true, withFileTypes: true });
  const doomed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    if (platform !== "win32" && entry.name === "mxc-sdk" && basename(entry.parentPath) === "@microsoft") doomed.push(join(path, "bin"));
    if (entry.name === "node-pty" && existsSync(join(path, "prebuilds")))
      for (const build of await readdir(join(path, "prebuilds"), { withFileTypes: true }))
        if (build.isDirectory() && !build.name.startsWith(`${platform}-`)) doomed.push(join(path, "prebuilds", build.name));
  }
  for (const path of new Set(doomed)) await rm(path, { recursive: true, force: true });
}

const isUrl = (base: string): boolean => /^https?:\/\//.test(base);
const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Writes `bytes` to `path` whole or not at all. */
async function writeAtomically(path: string, bytes: Uint8Array | string): Promise<void> {
  const temporary = `${path}.${String(process.pid)}.tmp`;
  // Its bytes on disk before its name appears.
  const handle = await open(temporary, "w");
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

/** How long flushing a changed install to disk may take before the change goes on without waiting for it. */
const FLUSH_DEADLINE_MS = 120_000;
/** Files flushed at once. */
const FLUSH_AT_ONCE = 32;
/** What some filesystems answer to an fsync of a folder, which they cannot do: passed over. */
const FOLDER_FSYNC_UNSUPPORTED = new Set(["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EBADF"]);

/** What Windows answers to an fsync of a file it would not open for writing (one marked read-only): passed over. */
const WINDOWS_FILE_FSYNC_REFUSED = new Set(["EPERM", "EACCES"]);

/**
 * One file's or folder's `fsync`; a folder its filesystem cannot fsync is passed over. Windows cannot fsync a folder
 * at all, nor a file opened read-only (`FlushFileBuffers` needs write access): there a folder is skipped, a file is
 * opened for writing, and one it refuses is passed over, silently, as the installer does (SER8 INST-13).
 */
export async function fsyncPath(path: string, folder: boolean, platform: NodeJS.Platform = process.platform): Promise<void> {
  const windows = platform === "win32";
  if (windows && folder) return;
  try {
    const handle = await open(path, windows ? "r+" : "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = String((error as { code?: unknown }).code);
    if (windows && WINDOWS_FILE_FSYNC_REFUSED.has(code)) return;
    if (!folder || !FOLDER_FSYNC_UNSUPPORTED.has(code)) throw error;
  }
}

/**
 * Flushes each of `trees`: its files, a few at a time, then its folders deepest first and itself, then the folders
 * holding the trees. Only the filesystem the install is on is touched, never every mounted one (`sync`), which one
 * stuck mount can hold forever.
 */
export async function fsyncTrees(
  trees: readonly string[],
  fsync: (path: string, folder: boolean) => Promise<void> = fsyncPath,
): Promise<void> {
  for (const root of trees) {
    if (!existsSync(root)) continue;
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    for (let start = 0; start < files.length; start += FLUSH_AT_ONCE)
      await Promise.all(files.slice(start, start + FLUSH_AT_ONCE).map(async (file) => await fsync(file, false)));
    const depth = (path: string) => path.split(sep).length;
    const folders = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort((a, b) => depth(b) - depth(a));
    for (const folder of [...folders, root]) await fsync(folder, true);
  }
  for (const parent of new Set(trees.map((tree) => dirname(tree)))) await fsync(parent, true);
}

/**
 * `fsyncTrees` within `deadlineMs`. A flush still going then, or one that failed, is warned about and the change goes
 * on: its renames are what make it the install, and a flush that cannot finish must not hold them, and the lock,
 * forever.
 */
export async function flushWithin(
  trees: readonly string[],
  options: {
    readonly warn: (line: string) => void;
    readonly deadlineMs?: number;
    readonly fsync?: (path: string, folder: boolean) => Promise<void>;
  },
): Promise<void> {
  const deadlineMs = options.deadlineMs ?? FLUSH_DEADLINE_MS;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((settle) => {
    timer = setTimeout(() => settle("late"), deadlineMs);
  });
  const flushing = fsyncTrees(trees, options.fsync).then(() => "done" as const);
  // A flush that fails after the deadline has nobody waiting for it.
  flushing.catch(() => {});
  try {
    if ((await Promise.race([flushing, late])) === "late")
      options.warn(say("cli.packs.flushSlow", { seconds: String(Math.ceil(deadlineMs / 1000)) }));
  } catch (error) {
    options.warn(say("cli.packs.flushFailed", { detail: errorMessage(error) }));
  } finally {
    clearTimeout(timer);
  }
}

/** The release folder or URL to read packs from: `--from`, else the marker's, else this version's on GitHub. */
export function releaseBaseFor(marker: InstallMarker, cliVersion: string, from: string | undefined): string {
  if (from !== undefined) return from.replace(/\/+$/, "");
  const recorded = marker.releaseBase.replace(/\/+$/, "");
  // `latest` is another version once a newer release is out: this version's own release instead.
  if (recorded !== "" && !recorded.endsWith("/releases/latest/download")) return recorded;
  return `https://github.com/${RELEASE_REPOSITORY}/releases/download/v${cliVersion}`;
}

/** `SHA256SUMS` as a map of file to digest, every name a plain file name of the release. */
function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n").filter((candidate) => candidate.trim() !== "")) {
    const [digest = "", file = ""] = line.trim().split(/\s+\*?/);
    if (file.includes("/") || file.includes("\\") || file.startsWith(".") || !SHA256.test(digest))
      throw new PackError("failed", say("cli.packs.sumsUnexpected", { file }));
    sums.set(file, digest);
  }
  return sums;
}

/** A release's `packs.json` and `SHA256SUMS`, read and checked against each other, and against this version. */
interface Release {
  readonly base: string;
  readonly manifest: PackManifest;
  readonly sums: ReadonlyMap<string, string>;
}

/**
 * Step 1: the release's `SHA256SUMS` and `packs.json`, the second checked against the first, and its version against
 * the CLI's. A URL is fetched (and the two kept in the cache for an offline run); a folder is read. Offline with a URL,
 * the cache's copy is read instead, when it is this version's.
 */
async function loadRelease(base: string, cliVersion: string, cache: string, offline: boolean, deps: PackDeps): Promise<Release> {
  const read = async (name: string): Promise<Uint8Array> => {
    if (isUrl(base)) {
      if (offline) {
        const cached = join(cache, name);
        if (!existsSync(cached)) throw new PackError("unavailable", say("cli.packs.offlineNoRelease", { base }));
        return await readFile(cached);
      }
      try {
        return await deps.fetch(`${base}/${name}`);
      } catch (error) {
        throw new PackError("unavailable", say("cli.packs.fetchFailed", { what: `${base}/${name}`, reason: errorMessage(error) }));
      }
    }
    try {
      return await readFile(join(base, name));
    } catch {
      throw new PackError("unavailable", say("cli.packs.notThere", { what: join(base, name) }));
    }
  };
  const sumsBytes = await read("SHA256SUMS");
  const sums = parseSums(Buffer.from(sumsBytes).toString("utf8"));
  const listed = sums.get("packs.json");
  if (listed === undefined) throw new PackError("failed", say("cli.packs.noManifest", { base }));
  const manifestBytes = await read("packs.json");
  if (digestOf(manifestBytes) !== listed) throw new PackError("failed", say("cli.packs.manifestDigest"));
  let manifest: PackManifest;
  try {
    manifest = PackManifestSchema.parse(JSON.parse(Buffer.from(manifestBytes).toString("utf8")));
  } catch (error) {
    throw new PackError("failed", say("cli.packs.manifestUnreadable", { reason: errorMessage(error) }));
  }
  if (manifest.version !== cliVersion)
    throw new PackError("usage", say("cli.packs.versionMismatch", { base, version: manifest.version, cli: cliVersion }));
  if (isUrl(base) && !offline) {
    await mkdir(cache, { recursive: true });
    await writeAtomically(join(cache, "SHA256SUMS"), sumsBytes);
    await writeAtomically(join(cache, "packs.json"), manifestBytes);
  }
  return { base, manifest, sums };
}

/** Every pack `ids` needs, `ids` included, in the manifest's order. */
function withNeeds<P extends AnyPack>(packs: readonly P[], ids: readonly string[]): readonly P[] {
  const wanted = new Set(ids);
  for (const id of wanted) for (const need of packs.find((pack) => pack.id === id)?.needs ?? []) wanted.add(need);
  return packs.filter((pack) => wanted.has(pack.id));
}

/** A pack's third-party packages as npm arguments, each checked as the installer checks it; Playwright apart. */
function externalArguments(packs: readonly AnyPack[]): { readonly specs: readonly string[]; readonly playwright: string | undefined } {
  const specs: string[] = [];
  let playwright: string | undefined;
  for (const pack of packs)
    for (const { name, range } of pack.external) {
      if (!PACKAGE_NAME.test(name)) throw new PackError("failed", say("cli.packs.unexpectedPackage", { name }));
      if (!PACKAGE_RANGE.test(range)) throw new PackError("failed", say("cli.packs.unexpectedRange", { name, range }));
      // The browser tools' engine, added after the install and never a reason for it to fail.
      if (name === "playwright") playwright = range;
      else specs.push(`${name}@${range}`);
    }
  return { specs: [...new Set(specs)], playwright };
}

/**
 * Step 2: each tarball of `packs`, in the cache as `<sha256>.tgz`, its digest packs.json's and SHA256SUMS' alike. One
 * already cached is used; else it is copied from the release folder or fetched (never offline).
 */
async function cachedTarballs(
  release: Release,
  packs: readonly PackManifest["packs"][number][],
  cache: string,
  offline: boolean,
  deps: PackDeps,
): Promise<string[]> {
  await mkdir(cache, { recursive: true });
  const tarballs: string[] = [];
  for (const pack of packs)
    for (const entry of pack.packages) {
      if (!TARBALL_FILE.test(entry.file)) throw new PackError("failed", say("cli.packs.unexpectedFile", { file: entry.file }));
      if (release.sums.get(entry.file) !== entry.sha256) throw new PackError("failed", say("cli.packs.disagree", { file: entry.file }));
      const target = join(cache, `${entry.sha256}.tgz`);
      if (existsSync(target) && digestOf(await readFile(target)) === entry.sha256) {
        tarballs.push(target);
        continue;
      }
      let bytes: Uint8Array;
      if (!isUrl(release.base)) {
        try {
          bytes = await readFile(join(release.base, entry.file));
        } catch {
          throw new PackError("unavailable", say("cli.packs.notThere", { what: join(release.base, entry.file) }));
        }
      } else if (offline) {
        throw new PackError("unavailable", say("cli.packs.offlineMissing", { file: entry.file }));
      } else {
        try {
          bytes = await deps.fetch(`${release.base}/${entry.file}`);
        } catch (error) {
          throw new PackError(
            "unavailable",
            say("cli.packs.fetchFailed", { what: `${release.base}/${entry.file}`, reason: errorMessage(error) }),
          );
        }
      }
      if (digestOf(bytes) !== entry.sha256) throw new PackError("failed", say("cli.packs.tarballDigest", { file: entry.file }));
      await writeAtomically(target, bytes);
      tarballs.push(target);
    }
  return [...new Set(tarballs)];
}

const NPM_QUIET = ["--no-audit", "--no-fund", "--loglevel=error", "--ignore-scripts"] as const;

/**
 * Steps 3 to 7: `app` copied to `app.new`, `change` run in it, the copy checked (`tavi --version` runs, and each of
 * `expected` is installed), its marker written, the owners checked again (one may have started while npm ran), and,
 * everything synced to disk, the two renames. Any failure or refusal before the renames removes `app.new` and leaves
 * `app` as it was. `app.old` keeps the tree before, for `--rollback`. Answers the owners to restart after the swap.
 */
async function rebuild(
  home: string,
  marker: InstallMarker,
  change: (next: string) => Promise<void>,
  expected: readonly string[],
  restart: boolean,
  deps: PackDeps,
): Promise<readonly OwnerProcess[]> {
  const at = paths(home);
  let owners: readonly OwnerProcess[] = [];
  await rm(at.next, { recursive: true, force: true });
  try {
    // Symlinks (node_modules/.bin) stay relative, pointing inside the copy.
    await cp(at.app, at.next, { recursive: true, verbatimSymlinks: true });
    await rm(join(at.next, INSTALL_MARKER), { force: true });
    await change(at.next);
    const cliEntry =
      deps.platform === "win32"
        ? join(at.next, "node_modules", "@tavi", "cli", "dist", "executable.mjs")
        : join(at.next, "node_modules", ".bin", "tavi");
    const check = await deps.node([cliEntry, "--version"], at.next);
    if (check.code !== 0)
      throw new PackError("failed", say("cli.packs.checkFailed", { detail: check.output.trim() || `exit ${String(check.code)}` }));
    for (const name of expected)
      if (!existsSync(join(at.next, "node_modules", ...name.split("/"), "package.json")))
        throw new PackError("failed", say("cli.packs.checkFailed", { detail: say("cli.packs.missingAfter", { name }) }));
    await pruneForeignBinaries(at.next, deps.platform);
    await writeAtomically(join(at.next, INSTALL_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
    owners = await ownersToRestart(at.app, restart, deps);
    await deps.sync([at.next]);
  } catch (error) {
    await rm(at.next, { recursive: true, force: true });
    throw error;
  }
  await rm(at.old, { recursive: true, force: true });
  await deps.rename(at.app, at.old);
  await deps.rename(at.next, at.app);
  return owners;
}

/** Runs npm in `cwd`, a failure thrown with its output. */
async function npmOrFail(
  args: readonly string[],
  cwd: string,
  offline: boolean,
  verb: string,
  deps: PackDeps,
  offlineNames: readonly string[] = [],
): Promise<void> {
  const { code, output } = await deps.npm([...args, ...(offline ? ["--offline"] : [])], cwd, offline);
  if (code === 0) return;
  // Offline, a third-party package comes only from npm's own cache: say which ones it needed.
  const lead =
    offline && offlineNames.length > 0
      ? say("cli.packs.offlineExternal", { packages: offlineNames.join(", ") })
      : say("cli.packs.npmFailed", { verb });
  throw new PackError("failed", `${lead}\n${output.trim()}`);
}

/** Pack ids as one line. */
const listed = (ids: readonly string[]): string => ids.join(", ");

/**
 * The owners running from this install: refused unless `restart`, and then only when every one has a service manager
 * to start it again (one in a terminal cannot be started again from here). Answers the ones to stop after the swap.
 */
async function ownersToRestart(app: string, restart: boolean, deps: PackDeps): Promise<readonly OwnerProcess[]> {
  const owners = await deps.owners(app);
  if (owners.length === 0) return [];
  const pids = owners.map((owner) => String(owner.pid)).join(", ");
  if (!restart) throw new PackError("owned", say("cli.packs.ownerRunning", { pids }));
  const unmanaged = owners.find((owner) => !owner.serviceManaged);
  if (unmanaged !== undefined) throw new PackError("owned", say("cli.packs.ownerInTerminal", { pid: String(unmanaged.pid) }));
  // One run by another user (a system service) cannot be stopped from here: refused before anything changes.
  const denied = owners.find((owner) => !deps.mayStop(owner.pid));
  if (denied !== undefined) throw new PackError("owned", say("cli.packs.restartDenied", { pid: String(denied.pid) }));
  return owners;
}

/**
 * After the swap, not before: stopped then, its service manager starts it from the new install. Stopped before, it
 * could be started again on the old tree, or into a missing `app` between the renames.
 */
async function restartOwners(owners: readonly OwnerProcess[], deps: PackDeps): Promise<void> {
  if (owners.length === 0) return;
  const stopped: string[] = [];
  for (const owner of owners) if (await deps.stop(owner.pid)) stopped.push(String(owner.pid));
  const pids = owners.map((owner) => String(owner.pid));
  if (stopped.length === pids.length) deps.say(say("cli.packs.restarted", { pids: pids.join(", ") }));
  else throw new PackError("failed", say("cli.packs.restartFailed", { pids: pids.filter((pid) => !stopped.includes(pid)).join(", ") }));
}

/** What a change did: the packs installed after it. */
export interface PackOutcome {
  readonly packs: readonly string[];
  readonly changed: boolean;
  /** A rollback to an install from before packs: it carries every pack, though no marker lists them. */
  readonly beforePacks?: true;
}

/** One change of a managed install's packs: install (with its needs), remove, or roll back. */
export async function changePacks(
  installation: Extract<Installation, { kind: "managed" }>,
  request: PackRequest,
  context: { readonly cliVersion: string; readonly embedded: EmbeddedPackManifest | undefined },
  deps: PackDeps,
): Promise<PackOutcome> {
  const { home } = installation;
  const at = paths(home);
  return await withInstallLock(home, deps.say, async () => {
    await recoverSwap(home, deps);
    const marker = readMarker(at.app) ?? installation.marker;
    if (request.action === "rollback") {
      // Only a complete tree is one to go back to: its marker written, or an install from before packs (0.5.0 and
      // earlier wrote no marker), whose CLI is in place.
      if (!completeTree(at.old))
        throw new PackError("usage", say(existsSync(at.old) ? "cli.packs.noRollbackIncomplete" : "cli.packs.noRollback", { old: at.old }));
      const owners = await ownersToRestart(at.app, request.restart, deps);
      // The installer's renames: the tree being replaced is app.new (complete, its marker in it) until app.old is app.
      await rm(at.next, { recursive: true, force: true });
      await deps.sync([at.app, at.old]);
      await deps.rename(at.app, at.next);
      await deps.rename(at.old, at.app);
      await deps.rename(at.next, at.old);
      const restored = readMarker(at.app);
      const packs = restored?.packs ?? [];
      deps.say(restored === undefined ? say("cli.packs.rolledBackBeforePacks") : say("cli.packs.rolledBack", { packs: listed(packs) }));
      await restartOwners(owners, deps);
      return { packs, changed: true, ...(restored === undefined ? { beforePacks: true as const } : {}) };
    }
    if (request.action === "remove") return await removePack(home, marker, request, context.embedded, deps);
    return await installPack(home, marker, request, context.cliVersion, deps);
  });
}

/** Whether `tree` is a whole install to go back to: its marker written, or (from before packs) its CLI in place. */
function completeTree(tree: string): boolean {
  if (existsSync(join(tree, INSTALL_MARKER))) return true;
  return existsSync(join(tree, "node_modules", "@tavi", "cli", "package.json"));
}

/** Whether each of `pack`'s own packages is in `app` (an external-only pack is taken as there: npm keeps those). */
function packagesPresent(app: string, pack: { readonly packages: readonly { readonly name: string }[] }): boolean {
  return pack.packages.every((entry) => existsSync(join(app, "node_modules", ...entry.name.split("/"), "package.json")));
}

/** The marker in `app`, or `undefined` when it is not there or cannot be read. */
function readMarker(app: string): InstallMarker | undefined {
  try {
    return InstallMarkerSchema.parse(JSON.parse(readFileSync(join(app, INSTALL_MARKER), "utf8")));
  } catch {
    return undefined;
  }
}

async function installPack(
  home: string,
  marker: InstallMarker,
  request: Extract<PackRequest, { action: "install" }>,
  cliVersion: string,
  deps: PackDeps,
): Promise<PackOutcome> {
  const at = paths(home);
  const base = releaseBaseFor(marker, cliVersion, request.from);
  if (request.offline && request.from !== undefined && isUrl(request.from))
    throw new PackError("usage", say("cli.packs.offlineUrl", { base: request.from }));
  const release = await loadRelease(base, cliVersion, at.cache, request.offline, deps);
  const target = packOf(release.manifest, request.target);
  if (target === undefined) throw new PackError("usage", say("cli.packs.unknown", { id: request.target }));
  if (target.id !== request.target) deps.say(say("cli.packs.ofPlugin", { pluginId: request.target, pack: target.id }));
  const wanted = withNeeds(release.manifest.packs, [target.id]);
  for (const pack of wanted)
    if (!runsOn(pack, deps.platform))
      throw new PackError("unavailable", say("cli.packs.notHere", { id: pack.id, platforms: (pack.platforms ?? []).join(", ") }));
  // A pack the marker names whose packages were deleted by hand is not installed: it is installed again, so
  // `doctor`'s fix repairs it rather than answering "Already installed" (SER8 INST-10).
  const broken = new Set(
    release.manifest.packs.filter((pack) => marker.packs.includes(pack.id) && !packagesPresent(at.app, pack)).map((pack) => pack.id),
  );
  const installed = new Set(marker.packs.filter((id) => !broken.has(id)));
  const adding = wanted.filter((pack) => !installed.has(pack.id));
  const repairing = adding.filter((pack) => broken.has(pack.id)).map((pack) => pack.id);
  if (repairing.length > 0) deps.say(say("cli.packs.repairing", { packs: listed(repairing) }));
  if (adding.length === 0) {
    deps.say(say("cli.packs.already", { packs: listed(wanted.map((pack) => pack.id)) }));
    return { packs: marker.packs, changed: false };
  }
  // Refused now, before the download; checked again just before the swap.
  await ownersToRestart(at.app, request.restart, deps);
  const { specs, playwright } = externalArguments(adding);
  const tarballs = await cachedTarballs(release, adding, at.cache, request.offline, deps);
  const packs = release.manifest.packs.filter((pack) => installed.has(pack.id) || adding.includes(pack)).map((pack) => pack.id);
  const added = adding.map((pack) => pack.id);
  const names = [
    ...new Set([
      ...adding.flatMap((pack) => pack.packages.map((entry) => entry.name)),
      ...specs.map((spec) => spec.slice(0, spec.lastIndexOf("@"))),
    ]),
  ];
  deps.say(say("cli.packs.installing", { packs: listed(added) }));
  const owners = await rebuild(
    home,
    { schema: 1, version: release.manifest.version, releaseBase: release.base, packs },
    async (next) => {
      await npmOrFail(["install", ...NPM_QUIET, ...tarballs, ...specs], next, request.offline, "install", deps, specs);
      if (playwright !== undefined) await addPlaywright(next, playwright, request.offline, deps);
    },
    names,
    request.restart,
    deps,
  );
  await pruneCache(home);
  deps.say(say("cli.packs.installed", { packs: listed(added) }));
  await restartOwners(owners, deps);
  return { packs, changed: true };
}

/**
 * Playwright and its Chromium beside the browser pack, as the installer adds them: never a reason to fail, and both
 * skipped with `TAVI_SKIP_CHROMIUM`.
 */
async function addPlaywright(next: string, range: string, offline: boolean, deps: PackDeps): Promise<void> {
  const app = join(dirname(next), "app");
  // By this Node.js and its npm: an install with a Node.js of its own has neither on PATH.
  const own = npmOf(process.execPath);
  const npm = own === undefined ? "npm" : `"${process.execPath}" "${own}"`;
  const chromiumLater = `"${process.execPath}" "${join(app, "node_modules", "playwright", "cli.js")}" install chromium`;
  const later = `cd "${app}" && ${npm} install --ignore-scripts playwright@${range} && ${chromiumLater}`;
  if (deps.skipChromium) {
    deps.say(say("cli.packs.playwrightSkipped", { command: later }));
    return;
  }
  const { code } = await deps.npm(["install", ...NPM_QUIET, `playwright@${range}`, ...(offline ? ["--offline"] : [])], next, offline);
  if (code !== 0) {
    deps.say(say("cli.packs.playwrightLater", { command: later }));
    return;
  }
  if (offline) {
    deps.say(say("cli.packs.chromiumLater", { command: chromiumLater }));
    return;
  }
  const chromium = await deps.node([join(next, "node_modules", "playwright", "cli.js"), "install", "chromium"], next);
  if (chromium.code !== 0) deps.say(say("cli.packs.chromiumLater", { command: chromiumLater }));
}

async function removePack(
  home: string,
  marker: InstallMarker,
  request: Extract<PackRequest, { action: "remove" }>,
  embedded: EmbeddedPackManifest | undefined,
  deps: PackDeps,
): Promise<PackOutcome> {
  if (embedded === undefined) throw new PackError("failed", say("cli.packs.noEmbedded"));
  const target = packOf(embedded, request.target);
  if (target === undefined) throw new PackError("usage", say("cli.packs.unknown", { id: request.target }));
  if (target.id === "core") throw new PackError("usage", say("cli.packs.coreRemoval"));
  if (target.id !== request.target) deps.say(say("cli.packs.ofPlugin", { pluginId: request.target, pack: target.id }));
  if (!marker.packs.includes(target.id)) {
    deps.say(say("cli.packs.notInstalled", { id: target.id }));
    return { packs: marker.packs, changed: false };
  }
  const dependents = embedded.packs
    .filter((pack) => marker.packs.includes(pack.id) && pack.needs.includes(target.id))
    .map((pack) => pack.id);
  if (dependents.length > 0) throw new PackError("usage", say("cli.packs.neededBy", { id: target.id, dependents: listed(dependents) }));
  await ownersToRestart(paths(home).app, request.restart, deps);
  const remaining = embedded.packs.filter((pack) => marker.packs.includes(pack.id) && pack.id !== target.id);
  // A package another pack still has (the channel kit three channels share) stays.
  const kept = new Set(
    remaining.flatMap((pack) => [...pack.packages.map((entry) => entry.name), ...pack.external.map((entry) => entry.name)]),
  );
  const names = [...target.packages.map((entry) => entry.name), ...target.external.map((entry) => entry.name)].filter(
    (name) => !kept.has(name),
  );
  for (const name of names) if (!PACKAGE_NAME.test(name)) throw new PackError("failed", say("cli.packs.unexpectedPackage", { name }));
  const packs = marker.packs.filter((id) => id !== target.id);
  const owners = await rebuild(
    home,
    { ...marker, packs },
    async (next) => {
      if (names.length > 0) await npmOrFail(["uninstall", ...NPM_QUIET, ...names], next, request.offline, "uninstall", deps);
    },
    [],
    request.restart,
    deps,
  );
  await pruneCache(home);
  deps.say(say("cli.packs.removed", { id: target.id }));
  await restartOwners(owners, deps);
  return { packs, changed: true };
}

/** The cached tarballs neither `app` nor `app.old` installs from are removed. */
async function pruneCache(home: string): Promise<void> {
  const at = paths(home);
  const used = new Set<string>();
  for (const tree of [at.app, at.old])
    for (const file of ["package.json", "package-lock.json"]) {
      const path = join(tree, file);
      if (!existsSync(path)) continue;
      for (const match of readFileSync(path, "utf8").matchAll(/([0-9a-f]{64})\.tgz/g)) used.add(`${match[1] ?? ""}.tgz`);
    }
  let entries: string[];
  try {
    entries = await readdir(at.cache);
  } catch {
    return;
  }
  for (const entry of entries.filter((name) => /^[0-9a-f]{64}\.tgz$/.test(name) && !used.has(name)))
    await rm(join(at.cache, entry), { force: true });
}

/**
 * The npm that came with the Node.js at `node`: its script, run by that Node.js, so an install with a Node.js of its
 * own needs none on `PATH`, and on Windows nothing in the arguments reaches `cmd.exe`. `undefined` when it has none.
 */
export function npmOf(node: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const folder = platform === "win32" ? dirname(node) : join(dirname(node), "..", "lib");
  const script = join(folder, "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(script) ? script : undefined;
}

/** Runs `command` and collects what it prints. */
function collect(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  options?: { readonly shell?: boolean },
) {
  return new Promise<{ readonly code: number; readonly output: string }>((resolve) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], shell: options?.shell ?? false });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.on("error", (error) => resolve({ code: 127, output: `${output}${errorMessage(error)}` }));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/** Whether `path` is `root` or inside it. */
function inside(path: string, root: string): boolean {
  const between = relative(root, path);
  return between === "" || (!between.startsWith("..") && !isAbsolute(between));
}

/** How `ownersInListing` reaches the files and processes; a test fakes it. */
export interface ListingLookup {
  /** The real path of `path`, or `undefined` when it does not exist. */
  readonly realpath: (path: string) => string | undefined;
  /** The working directory of `pid`, or `undefined` when it cannot be read. */
  readonly cwdOf: (pid: number) => string | undefined;
  /** This process, never an owner. */
  readonly self: number;
}

/** The positions of one of `commands` as a whole argument in `args`. */
function commandAt(args: string, commands: readonly string[]): number[] {
  return [...args.matchAll(/(?<=^|\s)[a-z]+(?=\s|$)/g)].filter(([word]) => commands.includes(word)).map((match) => match.index);
}

/**
 * The `tavi serve` processes in `listing` (`ps -axww -o pid=,args=`) running from `root` (a real path): a `serve`
 * argument after a path that is, or links to, a file inside it. Arguments are matched in the whole command line, not
 * split, so a path with spaces counts; a relative path is read from the process's own working directory. `commands`
 * finds others that keep running than `serve`. Pure.
 */
export function ownersInListing(
  listing: string,
  root: string,
  lookup: ListingLookup,
  commands: readonly string[] = ["serve"],
): readonly number[] {
  const owners: number[] = [];
  for (const line of listing.split("\n")) {
    const match = /^\s*(\d+)\s+(.*?)\s*$/.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const args = match[2] ?? "";
    const serves = commandAt(args, commands);
    if (pid === lookup.self || serves.length === 0) continue;
    const lastServe = Math.max(...serves);
    // Where an argument may start (the line's start, or after a space) and where it may end (a space, or the end).
    const starts = [0, ...[...args.matchAll(/\s/g)].map((space) => space.index + 1)].filter((at) => at < lastServe);
    const ends = [...[...args.matchAll(/\s/g)].map((space) => space.index), args.length];
    let cwd: string | undefined | null = null;
    const fromHere = (raw: string): string | undefined => {
      const path = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
      if (isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path)) return lookup.realpath(path);
      if (path.startsWith("-")) return undefined;
      if (cwd === null) cwd = lookup.cwdOf(pid);
      return cwd === undefined ? undefined : lookup.realpath(join(cwd, path));
    };
    const found = starts.some((from) =>
      ends.some((to) => {
        if (to <= from || to >= lastServe) return false;
        const real = fromHere(args.slice(from, to));
        return real !== undefined && inside(real, root);
      }),
    );
    if (found) owners.push(pid);
  }
  return owners;
}

/**
 * Whether a process's environment (`/proc/<pid>/environ`, NUL-separated, or `ps -E` on macOS, its command line then
 * its environment) has `TAVI_SERVICE=1`, which the service units `tavi service unit` writes set. Pure.
 */
export function isServiceManaged(environment: string): boolean {
  return /(?:^|[\s\0])TAVI_SERVICE=1(?=$|[\s\0])/.test(environment);
}

/** Runs `command` and answers what it prints, or `undefined` when it fails. */
function output(command: string, args: readonly string[]): string | undefined {
  const result = spawnSync(command, [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return result.status === 0 ? result.stdout : undefined;
}

/** The environment of `pid` as one string, or "" when it cannot be read (then it is not service-managed). */
function environmentOf(pid: number): string {
  if (process.platform === "win32") return "";
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${String(pid)}/environ`, "utf8");
    } catch {
      return "";
    }
  }
  return output("ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)]) ?? "";
}

/** The working directory of `pid`, from `/proc` on Linux and `lsof` on macOS. */
function cwdOf(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  if (process.platform === "linux") {
    try {
      return readlinkSync(`/proc/${String(pid)}/cwd`);
    } catch {
      return undefined;
    }
  }
  const lines = output("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  return lines
    ?.split("\n")
    .find((line) => line.startsWith("n"))
    ?.slice(1);
}

/**
 * The `tavi serve` processes (or `commands`) running from `app`, read with `ps` on macOS/Linux or CIM on Windows.
 * When processes cannot be listed it is a refusal: an owner nobody saw would be swapped under.
 */
export async function servingFrom(
  app: string,
  ps: () => Promise<{ readonly code: number; readonly output: string }> = () =>
    process.platform === "win32"
      ? collect(
          "powershell.exe",
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
          ],
          process.cwd(),
        )
      : collect("ps", ["-axww", "-o", "pid=,args="], "/"),
  commands: readonly string[] = ["serve"],
): Promise<readonly OwnerProcess[]> {
  const listing = await ps();
  if (listing.code !== 0)
    throw new PackError("owned", say("cli.packs.ownersUnknown", { detail: listing.output.trim() || `exit ${String(listing.code)}` }));
  let root: string;
  try {
    root = realpathSync(app);
  } catch {
    return [];
  }
  const realpath = (path: string): string | undefined => {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  };
  return ownersInListing(listing.output, root, { realpath, cwdOf, self: process.pid }, commands).map((pid) => ({
    pid,
    serviceManaged: isServiceManaged(environmentOf(pid)),
  }));
}

/** `process.kill`'s shape, so a test can answer ESRCH or EPERM. */
export type Kill = (pid: number, signal: NodeJS.Signals | 0) => void;

/** The code of a `kill` error (ESRCH: no such process; EPERM: another user's). */
const killCode = (error: unknown): unknown => (error as NodeJS.ErrnoException | undefined)?.code;

/** Whether `pid` may be signalled from here: false only for EPERM (one that is gone needs no stop). */
export function mayStop(pid: number, kill: Kill = process.kill): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return killCode(error) !== "EPERM";
  }
}

/**
 * SIGTERM, then up to `limit` ms for it to exit. Only ESRCH means it is gone; EPERM, or any other error, is a stop
 * that did not happen.
 */
export async function stopProcess(
  pid: number,
  kill: Kill = process.kill,
  pause: (ms: number) => Promise<void> = sleep,
  limit = 30_000,
): Promise<boolean> {
  try {
    kill(pid, "SIGTERM");
  } catch (error) {
    return killCode(error) === "ESRCH";
  }
  for (let waited = 0; waited < limit; waited += 250) {
    await pause(250);
    try {
      kill(pid, 0);
    } catch (error) {
      if (killCode(error) === "ESRCH") return true;
    }
  }
  return false;
}

/** The real npm, network, processes and files. */
export function defaultPackDeps(print: (line: string) => void): PackDeps {
  return {
    platform: process.platform,
    fetch: async (url) => {
      const response = await fetch(url, { redirect: "follow" });
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    npm: (args, cwd, offline) => {
      const env = {
        ...process.env,
        npm_config_update_notifier: "false",
        ...(offline ? { npm_config_offline: "true" } : {}),
      };
      const own = npmOf(process.execPath);
      if (own !== undefined) return collect(process.execPath, [own, ...args], cwd, env);
      return collect("npm", args, cwd, env);
    },
    node: (args, cwd) => collect(process.execPath, args, cwd),
    owners: (app) => servingFrom(app),
    mayStop: (pid) => mayStop(pid),
    stop: (pid) => stopProcess(pid),
    sync: (trees) => flushWithin(trees, { warn: print }),
    say: print,
    rename: (from, to) => rename(from, to),
    skipChromium: !["", "0", "false"].includes(process.env["TAVI_SKIP_CHROMIUM"] ?? ""),
  };
}

/** One pack as `tavi plugins available` shows it. */
export interface PackListing {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly plugins: readonly string[];
  readonly installed: boolean;
  /** Whether any of its plugins is enabled in the data directory; `null` for a pack with no plugin, or unknown. */
  readonly enabled: boolean | null;
  /** On disk once installed; `null` when not measured. */
  readonly installedBytes: number | null;
  readonly needs: readonly string[];
  readonly uses: readonly string[];
  readonly platforms: readonly string[] | null;
  readonly runsHere: boolean;
  /** Whether installing it downloads Chromium too (Playwright's), which `installedBytes` does not count. */
  readonly downloadsChromium: boolean;
  readonly cost: AnyPack["cost"];
}

/**
 * Every pack of `manifest`: installed (the marker's whose packages resolve, in a managed install; else whether its
 * packages resolve here), enabled (whether any of its plugins is, by `enabled`), and the rest as the manifest says it.
 */
export function packListings(
  manifest: AnyManifest,
  installation: Installation,
  resolves: (packageName: string) => boolean,
  enabled: ((pluginId: string) => boolean) | undefined,
  platform: string,
): readonly PackListing[] {
  return manifest.packs.map((pack) => {
    const names = pack.packages.length > 0 ? pack.packages.map((entry) => entry.name) : pack.external.map((entry) => entry.name);
    // In a managed install the marker names it and its own packages are there: one deleted by hand is not installed.
    // A pack only for this platform that core brings with it (`sandbox-windows` on Windows), its packages there, is
    // installed with core though the marker may not name it (SER8 INST-14).
    const ownPresent = pack.packages.every((entry) => resolves(entry.name));
    const broughtByCore =
      installation.kind === "managed" &&
      installation.marker.packs.includes("core") &&
      pack.platforms !== null &&
      runsOn(pack, platform) &&
      pack.needs.includes("core") &&
      pack.packages.length > 0 &&
      ownPresent;
    const installed =
      installation.kind === "managed"
        ? (installation.marker.packs.includes(pack.id) && ownPresent) || broughtByCore
        : pack.id === "core" || names.every((name) => resolves(name));
    return {
      id: pack.id,
      title: pack.title,
      kind: pack.kind,
      plugins: pack.plugins,
      installed,
      enabled: pack.plugins.length === 0 || enabled === undefined ? null : pack.plugins.some((pluginId) => enabled(pluginId)),
      installedBytes: pack.installedBytes,
      needs: pack.needs,
      uses: pack.uses,
      platforms: pack.platforms,
      runsHere: runsOn(pack, platform),
      downloadsChromium: pack.external.some((entry) => entry.name === "playwright"),
      cost: pack.cost,
    };
  });
}

/** A release's manifest for `available --from`: checked against its SHA256SUMS, any version. */
export async function releaseManifest(base: string, deps: PackDeps): Promise<PackManifest> {
  const trimmed = base.replace(/\/+$/, "");
  const read = async (name: string): Promise<Uint8Array> => {
    try {
      return isUrl(trimmed) ? await deps.fetch(`${trimmed}/${name}`) : await readFile(join(trimmed, name));
    } catch (error) {
      throw new PackError("unavailable", say("cli.packs.fetchFailed", { what: `${trimmed}/${name}`, reason: errorMessage(error) }));
    }
  };
  const sums = parseSums(Buffer.from(await read("SHA256SUMS")).toString("utf8"));
  const listedDigest = sums.get("packs.json");
  if (listedDigest === undefined) throw new PackError("failed", say("cli.packs.noManifest", { base: trimmed }));
  const bytes = await read("packs.json");
  if (digestOf(bytes) !== listedDigest) throw new PackError("failed", say("cli.packs.manifestDigest"));
  try {
    return PackManifestSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch (error) {
    throw new PackError("failed", say("cli.packs.manifestUnreadable", { reason: errorMessage(error) }));
  }
}

/**
 * The answer where a pack cannot be changed by this Tavi: in a checkout, in an unmarked install, or under a package
 * manager (naming the packages to add or remove with it). `undefined` in a managed install, where it can.
 */
export function unmanagedAnswer(
  installation: Installation,
  _platform: NodeJS.Platform,
  action: PackRequest["action"],
  pack: AnyPack | undefined,
): { readonly exit: "ok" | "usage" | "unavailable"; readonly message: string } | undefined {
  if (installation.kind === "managed") return undefined;
  if (installation.kind === "source")
    return action === "install"
      ? { exit: "ok", message: say("cli.packs.sourceCheckout") }
      : { exit: "usage", message: say("cli.packs.sourceCheckoutChange") };
  if (installation.kind === "unmarked") return { exit: "usage", message: say("cli.packs.unmarkedInstall", { home: installation.home }) };
  const names =
    pack === undefined
      ? "<packages>"
      : [...pack.packages.map((entry) => entry.name), ...pack.external.map((entry) => entry.name)].join(" ");
  const command = action === "remove" ? `npm uninstall -g ${names}` : `npm install -g ${names}`;
  return {
    exit: "usage",
    message: say(action === "rollback" ? "cli.packs.packageManagerRollback" : "cli.packs.packageManager", {
      command,
      pack: pack?.id ?? "<pack>",
    }),
  };
}

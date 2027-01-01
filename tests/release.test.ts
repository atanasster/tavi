import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { AddressInfo, Socket } from "node:net";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EmbeddedPackManifestSchema, PackManifestSchema, type PackManifest } from "@tavi/contracts";
import { delay, needsPosix, removeTemporaryDirectories, temporaryDirectory } from "@tavi/test-support";

import {
  ADD_ON_ONLY,
  packPackagesBeside,
  HEADLESS_FORBIDDEN,
  installedClosure,
  licenceAllowed,
  releasePackageDirectories,
  requiredFrameworkPeers,
  violations,
  type DependencyManifest,
} from "./support/dependency-rules.js";
import { chatRecording } from "./support/chat-recording.js";
import { importedBy } from "./support/imports.js";
import { run } from "./support/process.js";
import { directorySize, walk } from "./support/tree.js";
import { underTerminal } from "./support/terminal.js";
import { ARCHIVE_TARGETS, nodeRuntime, signedChecksums } from "../scripts/pack-archives.mjs";
import { SCHEMA_FOLDERS, changelogSection, packRelease, writeChecksums } from "../scripts/pack-release.mjs";
import { stopOwner, waitForOwner } from "../scripts/profile-serve.mjs";

/** Windows skips this file's POSIX cases (`POSIX_ONLY` says why). */
const posixOnly = needsPosix(import.meta.url);

/**
 * Headless release packaging and install isolation.
 *
 * Two gates live here that no package-local suite can check:
 *
 *  - **the packed artifacts are the release** (always run, hermetic): only built
 *    output ships, the published `exports` map has no source condition, workspace
 *    ranges are concrete, every declared export target exists, and the dependency
 *    closure that a consumer actually resolves contains no desktop or browser
 *    package;
 *  - **a clean install runs** (opt-in, `TAVI_RELEASE_INSTALL=1` or
 *    `pnpm run test:release`): the tarballs are installed into a tree outside the
 *    repository with the ordinary installer, and the installed CLI composes its
 *    runtime there — which exercises the shipped entry points, the migrations and
 *    the native SQLite binding in a tree that never saw the monorepo.
 *
 * The install half needs the public registry, an `npm` on `PATH` and POSIX `tar`,
 * so it is not part of the default suite: `pnpm check` must pass offline. When it
 * is skipped it says so, loudly, because a packaging gate that silently does not
 * run is worse than one that fails.
 */

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installGateEnabled = process.env["TAVI_RELEASE_INSTALL"] === "1";
if (!installGateEnabled) {
  // Loud on purpose: a packaging gate that silently does not run is worse than
  // one that fails, so the skip is visible in the default suite's output.
  console.warn(
    "release install gate skipped: run `pnpm run test:release` (TAVI_RELEASE_INSTALL=1) to install " +
      "the packed artifacts and run the installed CLI",
  );
}

interface WorkspacePackage {
  readonly directory: string;
  readonly name: string;
  readonly manifest: Record<string, unknown>;
  tarball?: string;
}

/**
 * Everything a `tavi` install needs, packed: every headless workspace package and the web canvas (`@tavi/canvas`,
 * the `web-ui` pack's static build), read from the tree as the workspace gate reads it. That includes the private built-in plugin
 * packages (`packages/builtin/*`), which exist nowhere but here (an install
 * of the CLI alone would ask the registry for them), and the client front
 * ends share.
 */
const packages: WorkspacePackage[] = releasePackageDirectories(repositoryRoot).map((directory) => {
  const manifest = JSON.parse(readFileSync(join(repositoryRoot, directory, "package.json"), "utf8")) as Record<string, unknown>;
  return { directory, name: String(manifest["name"]), manifest };
});

/** Entry stems each pack must not ship: test-only surfaces. */
const TEST_ONLY: Readonly<Record<string, readonly string[]>> = {
  "@tavi/channel-kit": ["conformance"],
  "@tavi/plugin-kit": ["heartbeat/conformance", "ideas/conformance", "memory/conformance", "onboarding/conformance"],
};

/**
 * What `tavi chat --stats` writes, as far as the gate reads it: the twin of
 * `ChatStats` in `apps/cli/src/tui/index.ts`, restated because the gate reads
 * the installed artifact, not the workspace's source.
 */
interface ChatStats {
  readonly events: number;
  readonly deltas: number;
  readonly treeUpdates: number;
  readonly renders: number;
  readonly committedLines: number;
  readonly peakRssBytes: number;
  readonly heapUsedBytes: number;
  readonly collected: boolean;
  readonly reactBuild: "production" | "development" | "unknown";
  readonly rows: number;
  readonly columns: number;
}

/** Ink's full-terminal clear, scrollback included (Ink issue #990); `apps/cli/test/support/fake-tty.ts` has its twin. */
const CLEAR_SCROLLBACK = `${String.fromCharCode(27)}[3J`;

/**
 * `tavi chat`'s memory budgets, over a baseline of about 150 MiB
 * that the CLI's own start costs. Measured on the installed CLI at 190 MiB
 * peak and 48 MiB retained for 10,000 deltas, and 4 MiB more retained for
 * 100,000; the development reconciler alone would retain ~148 MiB.
 */
const CHAT_PEAK_RSS_BUDGET = 400 * 2 ** 20;
const CHAT_HEAP_BUDGET = 96 * 2 ** 20;
const CHAT_HEAP_SLOPE_BUDGET = 24 * 2 ** 20;

/** Development-only tooling a release consumer must not receive. */
// The upstream checkpoint saver is a test oracle only; it would also install a second native better-sqlite3.
const DEV_ONLY = ["tsdown", "typescript", "vitest", "turbo", "@langchain/langgraph-checkpoint-sqlite"];

let packDirectory = "";
/** The release's `packs.json`, as `packRelease` wrote it. */
let releaseManifest: PackManifest | undefined;
/** `tavi-schemas-<version>.tgz`: beside the tarballs, and no package. */
let schemasFile = "";

/** `releaseManifest`, once packing has written it. */
function packsJson(): PackManifest {
  if (releaseManifest === undefined) throw new Error("the release was not packed");
  return releaseManifest;
}

function tarballPath(entry: WorkspacePackage): string {
  if (entry.tarball === undefined) throw new Error(`${entry.name} was not packed`);
  return entry.tarball;
}

function packedExports(entry: WorkspacePackage): Record<string, unknown> {
  return (entry.manifest["publishConfig"] as { readonly exports?: Record<string, unknown> } | undefined)?.exports ?? {};
}

/** A file's SHA-256, in hex, as `SHA256SUMS` lists it. */
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The entries of a packed artifact. */
// Each tarball is read once: every test walks every pack, and a `tar` per package per test is slow.
const entriesByTarball = new Map<string, readonly string[]>();
const manifestByTarball = new Map<string, Record<string, unknown>>();

function tarballEntries(tarball: string): readonly string[] {
  let entries = entriesByTarball.get(tarball);
  if (entries === undefined) {
    // Windows's bsdtar ends its lines with CRLF.
    entries = run("tar", ["-tzf", tarball], { encoding: "utf8", cwd: repositoryRoot })
      .split(/\r?\n/)
      .filter((line) => line !== "");
    entriesByTarball.set(tarball, entries);
  }
  return entries;
}

/** The manifest exactly as a consumer receives it. */
function packedManifest(tarball: string): Record<string, unknown> {
  let manifest = manifestByTarball.get(tarball);
  if (manifest === undefined) {
    manifest = JSON.parse(run("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8", cwd: repositoryRoot })) as Record<
      string,
      unknown
    >;
    manifestByTarball.set(tarball, manifest);
  }
  return manifest;
}

/** One installed package, as the tree resolved it. */
interface InstalledPackage {
  readonly name: string;
  readonly version: string;
  readonly directory: string;
}

/**
 * Every package `node_modules` contains at any depth.
 *
 * The whole tree is walked, not just its top level: a forbidden or dev-only
 * package nested under a dependency is exactly what a top-level scan misses, and
 * nested copies are how a native module ends up installed twice.
 */
function installedPackages(nodeModulesRoot: string): readonly InstalledPackage[] {
  const found: InstalledPackage[] = [];
  for (const entry of walk(nodeModulesRoot)) {
    if (!entry.isDirectory) continue;
    // A package directory sits directly in `node_modules`, or in a scope folder
    // inside it — which is why the check is on the parent's own name.
    const parentName = basename(dirname(entry.path));
    if (parentName !== "node_modules" && !parentName.startsWith("@")) continue;
    const manifestPath = join(entry.path, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      readonly name?: string;
      readonly version?: string;
    };
    if (manifest.name === undefined) continue;
    found.push({
      name: manifest.name,
      version: manifest.version ?? "unknown",
      directory: entry.path,
    });
  }
  return found;
}

/** Node's own lookup: the nearest installed `<name>` at or above `from`. */
function resolveInstalled(installed: readonly InstalledPackage[], name: string, from: string): InstalledPackage {
  let directory = from;
  for (;;) {
    const candidate = join(directory, "node_modules", name);
    const match = installed.find((entry) => entry.directory === candidate);
    if (match !== undefined) return match;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(`${name} is not installed at or above ${from}`);
}

function readInstalledManifest(entry: InstalledPackage): DependencyManifest {
  return JSON.parse(readFileSync(join(entry.directory, "package.json"), "utf8")) as DependencyManifest;
}

/** Everything `root` reaches: its dependencies, its required peers, and the optional ones installed. */
function closureOf(installed: readonly InstalledPackage[], root: InstalledPackage): Map<string, InstalledPackage> {
  const seen = new Map<string, InstalledPackage>();
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || seen.has(current.directory)) continue;
    seen.set(current.directory, current);
    const manifest = readInstalledManifest(current);
    const required = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}).filter((name) => manifest.peerDependenciesMeta?.[name]?.optional !== true),
    ];
    for (const name of required) queue.push(resolveInstalled(installed, name, current.directory));
    for (const name of Object.keys(manifest.optionalDependencies ?? {})) {
      try {
        queue.push(resolveInstalled(installed, name, current.directory));
      } catch {
        // Not installed on this platform: an optional dependency may be absent.
      }
    }
  }
  return seen;
}

beforeAll(async () => {
  // The artifacts are what is under test, so build them once (turbo-cached).
  run(process.execPath, [join(repositoryRoot, "scripts", "pnpmw.mjs"), "run", "build"], {
    encoding: "utf8",
    cwd: repositoryRoot,
  });
  packDirectory = temporaryDirectory("tavi-release-pack-");
  // As a release is packed (`scripts/pack-release.mjs`): every package, the CLI last with its copy of the pack
  // manifest, then `packs.json`, the installer, the schemas archive, the lockfile and `SHA256SUMS`. The lockfile is
  // resolved from the registry, so only under the install gate, which installs from it.
  releaseManifest = await packRelease(packDirectory, { lock: installGateEnabled });
  schemasFile = `tavi-schemas-${releaseManifest.version}.tgz`;
  // Each tarball is matched to its package by the manifest it carries, not by pnpm's file name, which does not
  // round-trip a prerelease or build-metadata version.
  const byName = new Map(packages.map((entry) => [entry.name, entry]));
  // The schemas archive is no package: it carries no manifest.
  for (const file of readdirSync(packDirectory).filter((name) => name.endsWith(".tgz") && name !== schemasFile)) {
    const tarball = join(packDirectory, file);
    const entry = byName.get(String(packedManifest(tarball)["name"]));
    if (entry === undefined) throw new Error(`${file} is no release package`);
    if (entry.tarball !== undefined) throw new Error(`${entry.name} was packed twice`);
    entry.tarball = tarball;
  }
}, 600_000);

// The installs this file made are large: removing them takes longer than a hook's default 10 s.
afterAll(() => {
  removeTemporaryDirectories();
}, 120_000);

// Windows 10 and later ship bsdtar as `tar`, and pnpm runs through node, so this half runs everywhere.
describe("packed release artifacts", { timeout: 60_000 }, () => {
  it("ships only built output", () => {
    for (const entry of packages) {
      const entries = tarballEntries(tarballPath(entry));
      expect(entries).toContain("package/package.json");
      // pnpm packs the repository's MIT licence into each package, so its notice travels with every copy.
      expect(entries, entry.name).toContain("package/LICENSE");
      for (const path of entries) {
        // The prefix check is the real guard; no sources, tests, fixtures or
        // installed dependencies may ship.
        // The PDF writer's core font ships as data, with its licence.
        const font =
          entry.name === "@tavi/plugin-pdf" &&
          (path === "package/assets/NotoSans-Regular.ttf" || path === "package/assets/NotoSans-OFL.txt");
        // The confined browser's wrapper and shim run as they are, as Playwright's executable and inside the sandbox.
        const browserBin =
          entry.name === "@tavi/plugin-browser" &&
          (path === "package/bin/confined-chromium.mjs" || path === "package/bin/chromium-shim.mjs");
        // Desktop control's helper ships as its Swift source, compiled on the Mac it runs on: never a binary built here.
        const desktopHelper = entry.name === "@tavi/plugin-desktop" && path === "package/native/helper.swift";
        expect(
          path === "package/package.json" ||
            path === "package/LICENSE" ||
            path.startsWith("package/dist/") ||
            font ||
            browserBin ||
            desktopHelper,
          `${entry.name}: ${path}`,
        ).toBe(true);
        expect(path).not.toContain("node_modules");
        // The builds keep source maps for development; a release leaves them out (`withoutSourceMaps`).
        expect(path.endsWith(".map"), `${entry.name}: ${path}`).toBe(false);
      }
    }
  });

  it("ships what a package bundles with its notices, and PDFium's wasm beside the PDF parser", () => {
    // Bundled code is not installed, so its licences ship in the build.
    for (const entry of packages) {
      const manifest = packedManifest(tarballPath(entry));
      if (!Array.isArray(manifest["taviBundled"])) continue;
      const entries = tarballEntries(tarballPath(entry));
      expect(entries, entry.name).toContain("package/dist/THIRD-PARTY-NOTICES.txt");
      for (const name of manifest["taviBundled"] as string[])
        expect(Object.keys((manifest["dependencies"] ?? {}) as Record<string, string>), `${entry.name} bundles ${name}`).not.toContain(
          name,
        );
    }
    const pdf = packages.find((entry) => entry.name === "@tavi/plugin-pdf");
    if (pdf === undefined) throw new Error("@tavi/plugin-pdf was not packed");
    expect(tarballEntries(tarballPath(pdf))).toEqual(
      expect.arrayContaining(["package/dist/child.mjs", "package/dist/pdfium.wasm", "package/assets/NotoSans-Regular.ttf"]),
    );
    // The pose add-on packs its child and its (empty) list of bundled assets, and nothing outside dist/.
    const pose = packages.find((entry) => entry.name === "@tavi/video-pose");
    if (pose === undefined) throw new Error("@tavi/video-pose was not packed");
    expect(tarballEntries(tarballPath(pose))).toEqual(
      expect.arrayContaining(["package/dist/child.mjs", "package/dist/index.mjs", "package/dist/assets.json"]),
    );
    const transcribe = packages.find((entry) => entry.name === "@tavi/video-transcribe");
    if (transcribe === undefined) throw new Error("@tavi/video-transcribe was not packed");
    expect(tarballEntries(tarballPath(transcribe))).toEqual(
      expect.arrayContaining(["package/dist/child.mjs", "package/dist/index.mjs", "package/dist/assets.json"]),
    );
    // The speech pack ships its child, and no engine and no model.
    const speech = packages.find((entry) => entry.name === "@tavi/speech");
    if (speech === undefined) throw new Error("@tavi/speech was not packed");
    const speechFiles = tarballEntries(tarballPath(speech));
    expect(speechFiles).toEqual(expect.arrayContaining(["package/dist/child.mjs", "package/dist/index.mjs"]));
    expect(speechFiles.filter((path) => path.startsWith("package/dist/") && !/\.(mjs|d\.mts|map)$/.test(path))).toEqual([]);
    const matter = packages.find((entry) => entry.name === "@tavi/matter");
    if (matter === undefined) throw new Error("@tavi/matter was not packed");
    expect(tarballEntries(tarballPath(matter))).toEqual(expect.arrayContaining(["package/dist/index.mjs"]));
    // Everything else a video add-on packs under dist/ is an asset its list names: a weight or a binary
    // dropped there without its licence fails here.
    for (const addOn of [pose, transcribe]) {
      const listed = new Set(
        (
          JSON.parse(readFileSync(join(repositoryRoot, "packages", addOn.name.replace("@tavi/", ""), "dist", "assets.json"), "utf8")) as {
            readonly assets: readonly { readonly file: string }[];
          }
        ).assets.map((asset) => `package/dist/${asset.file}`),
      );
      const unlisted = tarballEntries(tarballPath(addOn)).filter(
        (path) =>
          path.startsWith("package/dist/") && !/\.(mjs|d\.mts|map)$/.test(path) && path !== "package/dist/assets.json" && !listed.has(path),
      );
      expect(unlisted, addOn.name).toEqual([]);
    }
  });

  it("ships the LangChain-derived checkpoint saver with LangChain's licence", () => {
    // `packages/runtime/src/persistence/checkpoints.ts` is adapted from LangChain's MIT saver. Whichever pack's
    // build carries it must carry LangChain's notice too: in the same file (`/*! @license` survives bundling) or
    // in that pack's `dist/THIRD-PARTY-NOTICES.txt`.
    const marker = "Adapted from LangChain's MIT-licensed saver";
    const notice = "Copyright (c) 2024 LangChain";
    const carriers: string[] = [];
    for (const entry of packages) {
      const tarball = tarballPath(entry);
      const entries = tarballEntries(tarball);
      const read = (path: string): string => run("tar", ["-xzOf", tarball, path], { encoding: "utf8", cwd: repositoryRoot });
      const notices = entries.includes("package/dist/THIRD-PARTY-NOTICES.txt") ? read("package/dist/THIRD-PARTY-NOTICES.txt") : "";
      for (const path of entries.filter((candidate) => /^package\/dist\/.+\.mjs$/.test(candidate))) {
        const built = join(repositoryRoot, entry.directory, path.slice("package/".length));
        if (!existsSync(built) || !readFileSync(built, "utf8").includes(marker)) continue;
        const shipped = read(path);
        expect(shipped.includes(notice) || notices.includes(notice), `${entry.name}: ${path} ships without LangChain's licence`).toBe(true);
        carriers.push(`${entry.name}:${path}`);
      }
    }
    expect(carriers, "the adapted saver ships in some pack").not.toEqual([]);
  });

  it("ships the web canvas as its own package, and only there", () => {
    const builtRoot = join(repositoryRoot, "apps/ui/dist");
    const builtFiles = (prefix: string) =>
      [...walk(builtRoot)]
        .filter((entry) => !entry.isDirectory)
        .map((entry) => `${prefix}${relative(builtRoot, entry.path).split("\\").join("/")}`)
        .sort();
    // `@tavi/canvas`, the `web-ui` pack's package: its build as `dist/`, and nothing it is built from.
    const canvas = packages.find((entry) => entry.name === "@tavi/canvas");
    if (canvas === undefined) throw new Error("@tavi/canvas was not packed");
    const packed = tarballEntries(tarballPath(canvas));
    expect(packed.filter((path) => path.startsWith("package/dist/")).sort()).toEqual(builtFiles("package/dist/"));
    expect(packed).toEqual(expect.arrayContaining(["package/dist/index.html", "package/dist/THIRD-PARTY-NOTICES.txt"]));
    expect(packed.some((path) => /^package\/dist\/assets\/[^/]+\.js$/.test(path))).toBe(true);
    const manifest = packedManifest(tarballPath(canvas));
    // A package with nothing to install: its React DOM and Vite are inside its build.
    for (const section of ["dependencies", "peerDependencies", "optionalDependencies"])
      expect(manifest[section] ?? {}, `@tavi/canvas ${section}`).toEqual({});
    // The CLI keeps no copy: a core-only install carries no web UI.
    const cli = packages.find((entry) => entry.name === "@tavi/cli");
    if (cli === undefined) throw new Error("@tavi/cli was not packed");
    expect(
      tarballEntries(tarballPath(cli)).filter((path) => !path.startsWith("package/dist/") && /\.(html|css|woff2?)$/.test(path)),
    ).toEqual([]);
    // Nothing the CLI installs pulls it in: it is installed beside the CLI, as the packs' packages are.
    expect(Object.keys((packedManifest(tarballPath(cli))["dependencies"] ?? {}) as Record<string, string>)).not.toContain("@tavi/canvas");
    expect(packPackagesBeside(repositoryRoot)).toContain("@tavi/canvas");
  });

  it("ships no test-only surface in any pack", () => {
    for (const entry of packages) {
      const entries = tarballEntries(tarballPath(entry));
      for (const stem of TEST_ONLY[entry.name] ?? []) {
        expect(
          entries.filter((path) => path.startsWith(`package/dist/${stem}.`)),
          `${entry.name} ships ${stem}`,
        ).toEqual([]);
        expect(Object.keys(packedExports(entry)), `${entry.name} exports ./${stem}`).not.toContain(`./${stem}`);
      }
    }
    // The shared fakes live in the private test-support package, which is never packed or depended on.
    for (const entry of packages) {
      const manifest = packedManifest(tarballPath(entry));
      expect(
        tarballEntries(tarballPath(entry)).filter((path) => /^package\/dist\/fixture\./.test(path)),
        `${entry.name} ships a fixture`,
      ).toEqual([]);
      for (const section of ["dependencies", "peerDependencies", "optionalDependencies"]) {
        expect(Object.keys((manifest[section] ?? {}) as Record<string, string>), `${entry.name} ${section}`).not.toContain(
          "@tavi/test-support",
        );
      }
    }
    const agentHost = packages.find((entry) => entry.name === "@tavi/agent-host");
    if (agentHost === undefined) throw new Error("agent-host package missing");
    const agentHostEntries = tarballEntries(tarballPath(agentHost));
    expect(agentHostEntries).toEqual(expect.arrayContaining(["package/dist/models.mjs", "package/dist/workflow.mjs"]));
    expect(agentHostEntries.filter((path) => /^package\/dist\/(testing|messaging-testing)\./.test(path))).toEqual([]);
  });

  // It reads every pack with `tar`: with every package packed, past the default 5 s.
  it("publishes exactly the workspace publishConfig exports, and every target exists", () => {
    for (const entry of packages) {
      const manifest = packedManifest(tarballPath(entry));
      // The packed map *is* the publishConfig map: equality catches a dropped
      // entry (the `./package.json` regression), an added source path, or a map
      // that drifted between the working tree and the artifact.
      expect(manifest["exports"], entry.name).toEqual(packedExports(entry));
      expect(manifest["exports"], entry.name).toHaveProperty(["./package.json"]);

      // `publishConfig` is a publishing instruction, not artifact content: pnpm
      // derives the map above and strips the instruction.
      expect(manifest["publishConfig"], entry.name).toBeUndefined();

      const entries = tarballEntries(tarballPath(entry));
      for (const [key, value] of Object.entries(packedExports(entry))) {
        if (typeof value === "string") {
          expect(entries, `${entry.name} ${key}`).toContain(`package/${value.replace("./", "")}`);
          continue;
        }
        for (const target of Object.values(value as Record<string, string>)) {
          // A map pointing at an entry the build did not emit is the mismatch
          // this gate exists to catch.
          expect(entries, `${entry.name} ${key} -> ${target}`).toContain(`package/${target.replace("./", "")}`);
        }
      }
    }
  }, 60_000);

  it("publishes every workspace export but the test-only ones, with the same conditions", () => {
    // In the workspace its `exports` map is in force; pnpm swaps in
    // `publishConfig.exports` only when packing. A subpath missing from the
    // latter therefore resolves in every workspace build and test, and fails
    // only in an install: the CLI importing `@tavi/agent-host/schedule-scheduler`
    // failed there with ERR_PACKAGE_PATH_NOT_EXPORTED.
    for (const entry of packages) {
      const workspace = (entry.manifest["exports"] ?? {}) as Record<string, string | Record<string, string>>;
      const published = packedExports(entry);
      const testOnly = new Set((TEST_ONLY[entry.name] ?? []).map((stem) => `./${stem}`));
      for (const key of testOnly) {
        expect(Object.keys(workspace), `${entry.name}: TEST_ONLY names ${key}, which the workspace does not export`).toContain(key);
      }
      for (const [key, value] of Object.entries(workspace)) {
        if (testOnly.has(key)) continue;
        // `development` points at source and must never ship; every other condition must.
        const { development: _source, ...conditions } = typeof value === "string" ? { default: value } : value;
        expect(published[key], `${entry.name} does not publish ${key} as the workspace declares it`).toEqual(
          typeof value === "string" ? value : conditions,
        );
      }
    }
  });

  // Every file of every packed tarball is read: seconds alone, longer beside the full suite.
  it("resolves every @tavi import in a packed file against the packed exports", () => {
    // From the artifacts, not the manifests: shipped code importing a subpath
    // that is not published (a test-only one, say) fails here, offline.
    const published = new Map(
      packages.map((entry) => [entry.name, (packedManifest(tarballPath(entry))["exports"] ?? {}) as Record<string, unknown>]),
    );
    let checked = 0;
    for (const entry of packages) {
      const unpacked = temporaryDirectory("tavi-release-unpacked-");
      run("tar", ["-xzf", tarballPath(entry), "-C", unpacked], { encoding: "utf8", cwd: repositoryRoot });
      for (const file of walk(join(unpacked, "package", "dist"))) {
        if (file.isDirectory || !/\.(mjs|d\.mts)$/.test(file.path)) continue;
        const condition = file.path.endsWith(".d.mts") ? "types" : "import";
        for (const specifier of importedBy(readFileSync(file.path, "utf8")).filter((name) => name.startsWith("@tavi/"))) {
          const [scope, name, ...rest] = specifier.split("/");
          const subpath = rest.length === 0 ? "." : `./${rest.join("/")}`;
          const target = published.get(`${scope}/${name}`)?.[subpath];
          const where = `${entry.name} ${file.path.slice(unpacked.length)} imports ${specifier}`;
          expect(target, `${where}, which is not published`).toBeDefined();
          expect(typeof target === "object" && target !== null && condition in target, `${where}, published without ${condition}`).toBe(
            true,
          );
          checked += 1;
        }
      }
    }
    expect(checked, "the packed files import one another").toBeGreaterThan(0);
  }, 60_000);

  it("declares concrete versions in every dependency section", () => {
    for (const entry of packages) {
      const manifest = packedManifest(tarballPath(entry));
      for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
        const declared = (manifest[section] ?? {}) as Record<string, string>;
        for (const [name, range] of Object.entries(declared)) {
          // A protocol only the workspace's installer understands fails `npm install`.
          expect(range, `${entry.name} ${section} -> ${name}`).not.toMatch(/^(workspace|catalog|link|file|portal):/);
        }
      }
    }
  });

  it("keeps each packed manifest to the workspace's dependency rules", () => {
    // The same table the workspace gate reads, applied to what a consumer receives.
    for (const entry of packages) {
      expect(violations(entry.name, packedManifest(tarballPath(entry)) as DependencyManifest), entry.name).toEqual([]);
    }
  });

  it("makes the core pack exactly the CLI's @tavi closure, and puts every other packed package in a pack", () => {
    // Hermetic: followed through the packed manifests, so a package the CLI
    // needs but nothing packs fails here rather than 404ing in the install half.
    const byName = new Map(packages.map((entry) => [entry.name, packedManifest(tarballPath(entry))]));
    const reached = new Set<string>();
    const queue = ["@tavi/cli"];
    while (queue.length > 0) {
      const name = queue.pop();
      if (name === undefined || reached.has(name)) continue;
      reached.add(name);
      const manifest = byName.get(name);
      expect(manifest, `${name} is depended on but not packed`).toBeDefined();
      for (const dependency of Object.keys((manifest?.["dependencies"] ?? {}) as Record<string, string>)) {
        if (dependency.startsWith("@tavi/")) queue.push(dependency);
      }
    }
    const packs = packsJson().packs;
    const core = packs.find((pack) => pack.id === "core");
    expect(core?.packages.map((entry) => entry.name).sort()).toEqual([...reached].sort());
    // Every other packed package is a pack's, installed beside the CLI: an install may leave its pack out, so the
    // CLI's install does not pull it in. A packed package in no pack is one no install uses.
    const others = new Set(packs.filter((pack) => pack.id !== "core").flatMap((pack) => pack.packages.map((entry) => entry.name)));
    expect([...byName.keys()].filter((name) => !reached.has(name) && !others.has(name))).toEqual([]);
    for (const name of others) expect(byName.has(name), `${name} is packed`).toBe(true);
    const cliDependencies = (byName.get("@tavi/cli")?.["dependencies"] ?? {}) as Record<string, string>;
    for (const name of others) expect(cliDependencies, `@tavi/cli depends on ${name}`).not.toHaveProperty(name);
  });

  it("writes a packs.json that parses, names every tarball SHA256SUMS lists, and digests each as SHA256SUMS does", () => {
    const onDisk = PackManifestSchema.parse(JSON.parse(readFileSync(join(packDirectory, "packs.json"), "utf8")));
    const cliVersion = (JSON.parse(readFileSync(join(repositoryRoot, "apps", "cli", "package.json"), "utf8")) as { version: string })
      .version;
    expect(onDisk.version).toBe(cliVersion);
    const sums = new Map(
      readFileSync(join(packDirectory, "SHA256SUMS"), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          const [digest = "", file = ""] = line.split(/ {2}/);
          return [file, digest] as const;
        }),
    );
    // Every line's digest is its file's, the manifest's and the installer's among them.
    for (const [file, digest] of sums) expect(sha256(join(packDirectory, file)), file).toBe(digest);
    expect([...sums.keys()]).toEqual(expect.arrayContaining(["packs.json", "install.sh"]));
    const listed = new Map(onDisk.packs.flatMap((pack) => pack.packages.map((entry) => [entry.file, entry] as const)));
    // The tarballs SHA256SUMS lists are exactly the ones the manifest's packs name, each with its digest and size.
    expect([...sums.keys()].filter((file) => file.endsWith(".tgz") && file !== schemasFile).sort()).toEqual([...listed.keys()].sort());
    for (const [file, entry] of listed) {
      expect(entry.sha256, file).toBe(sums.get(file));
      expect(entry.bytes, file).toBe(statSync(join(packDirectory, file)).size);
      expect(packedManifest(join(packDirectory, file))["name"], file).toBe(entry.name);
      expect(entry.unpackedBytes, file).toBeGreaterThan(entry.bytes / 2);
    }
    // A pack's third-party packages are at the ranges the packed CLI or the pack's own packed package declares.
    const declared = (file: string) => {
      const manifest = packedManifest(join(packDirectory, file)) as DependencyManifest;
      return { ...manifest.dependencies, ...manifest.peerDependencies };
    };
    const cli = onDisk.packs.flatMap((pack) => pack.packages).find((entry) => entry.name === "@tavi/cli");
    if (cli === undefined) throw new Error("the core pack has no @tavi/cli");
    for (const pack of onDisk.packs)
      for (const external of pack.external) {
        const ranges = [cli, ...pack.packages].map((entry) => declared(entry.file)[external.name]);
        expect(
          ranges.find((range) => range !== undefined),
          `${pack.id}: ${external.name}`,
        ).toBe(external.range);
      }
  });

  it("ships the schemas and both vector sets beside the tarballs, listed in SHA256SUMS, and nothing else", () => {
    const tarball = join(packDirectory, schemasFile);
    expect(readFileSync(join(packDirectory, "SHA256SUMS"), "utf8")).toContain(`${sha256(tarball)}  ${schemasFile}`);
    const entries = tarballEntries(tarball)
      .map((entry) => entry.replace(/^\.\//, ""))
      .filter((entry) => !entry.endsWith("/"));
    const docs = join(repositoryRoot, "docs");
    const expected = SCHEMA_FOLDERS.flatMap((folder) =>
      readdirSync(join(docs, folder), { recursive: true, withFileTypes: true })
        .filter((found) => found.isFile())
        .map((found) => relative(docs, join(found.parentPath, found.name)).split("\\").join("/")),
    );
    // Exactly the docs' files: no `._` file of extended attributes, nothing from elsewhere.
    expect([...entries].sort()).toEqual(expected.sort());
    expect(entries).toEqual(
      expect.arrayContaining([
        "schemas/inspect.schema.json",
        "schemas/vectors/inspect.json",
        "motion-vectors/cues.json",
        "display-vectors/face.json",
      ]),
    );
  });

  it("ships the CLI with its own copy of packs.json: the same packs, no tarball names or digests", () => {
    const cli = packages.find((entry) => entry.name === "@tavi/cli");
    if (cli === undefined) throw new Error("cli package missing");
    const raw = JSON.parse(
      run("tar", ["-xzOf", tarballPath(cli), "package/dist/packs.json"], { encoding: "utf8", cwd: repositoryRoot }),
    ) as {
      readonly packs: readonly { readonly packages: readonly Record<string, unknown>[] }[];
    };
    const embedded = EmbeddedPackManifestSchema.parse(raw);
    for (const entry of raw.packs.flatMap((pack) => pack.packages)) {
      expect(entry, String(entry["name"])).not.toHaveProperty("sha256");
      expect(entry, String(entry["name"])).not.toHaveProperty("file");
    }
    const release = packsJson();
    expect(embedded.packs.map((pack) => [pack.id, pack.packages.map((entry) => entry.name)])).toEqual(
      release.packs.map((pack) => [pack.id, pack.packages.map((entry) => entry.name)]),
    );
    expect(embedded.profiles).toEqual(release.profiles);
    // Every size is known when the copy is written: the CLI's own too, from packing it once aside (SER8 INST-25).
    for (const entry of embedded.packs.flatMap((pack) => pack.packages)) expect(entry.bytes, entry.name).not.toBeNull();
  });

  it("keeps the CLI entry point and its declared dependencies", () => {
    const cli = packages.find((entry) => entry.name === "@tavi/cli");
    if (cli === undefined) throw new Error("cli package missing");
    const manifest = packedManifest(tarballPath(cli));
    expect(manifest["bin"]).toEqual({ tavi: "./dist/executable.mjs" });
    // The bin target must exist in the artifact, or the shim is broken on install.
    expect(tarballEntries(tarballPath(cli))).toContain("package/dist/executable.mjs");
    // And it must start with a shebang: the installer links `.bin/tavi` at this
    // file and makes it executable, so without one the shim fails with ENOEXEC.
    const executableEntry = run("tar", ["-xzOf", tarballPath(cli), "package/dist/executable.mjs"], {
      encoding: "utf8",
      cwd: repositoryRoot,
    });
    expect(executableEntry.split("\n")[0]).toBe("#!/usr/bin/env node");
    expect(Object.keys((manifest["dependencies"] ?? {}) as Record<string, string>)).toEqual(
      expect.arrayContaining([
        "@tavi/contracts",
        "@tavi/agent-host",
        "@tavi/runtime",
        "@tavi/plugin-defaults",
        "@tavi/plugin-local",
        "@tavi/plugin-sandbox",
      ]),
    );
    // The Node the CLI needs travels with it, as the workspace declares it.
    const workspaceEngines = (
      JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as {
        readonly engines: { readonly node: string };
      }
    ).engines;
    expect((manifest["engines"] as { readonly node?: string } | undefined)?.node).toBe(workspaceEngines.node);
  });
});

describe.skipIf(posixOnly)("clean core-only install", () => {
  /** The tree the packed artifacts are installed into, once, for every test below. */
  let installDirectory = "";

  beforeAll(() => {
    if (!installGateEnabled) return;
    installDirectory = temporaryDirectory("tavi-release-install-");
    writeFileSync(
      join(installDirectory, "package.json"),
      `${JSON.stringify({ name: "tavi-release-install", private: true, version: "0.0.0" }, null, 2)}\n`,
    );

    // The ordinary installer a user would run, against the ordinary registry
    // for the external graph. `npm_config_cache` is redirected because this
    // sandbox cannot write to the default cache location.
    run("npm", ["install", "--no-audit", "--no-fund", ...packages.map((entry) => tarballPath(entry))], {
      encoding: "utf8",
      cwd: installDirectory,
      env: {
        ...process.env,
        npm_config_cache: join(installDirectory, ".npm-cache"),
        npm_config_update_notifier: "false",
      },
    });
    // The terminal UI (`terminal-ui`'s Ink and React) is a pack of the CLI's optional peers, which npm leaves out:
    // `tavi chat` is run from this install below, so they are added at the versions the packed CLI asks for.
    const cli = packages.find((entry) => entry.name === "@tavi/cli");
    if (cli === undefined) throw new Error("cli package missing");
    const peers = (packedManifest(tarballPath(cli)) as { readonly peerDependencies?: Record<string, string> }).peerDependencies ?? {};
    const terminalUi = ["ink", "react"].map((name) => {
      const range = peers[name];
      // An undeclared peer would install whatever the registry has last: the packed CLI must name its version.
      if (range === undefined) throw new Error(`the packed CLI declares no ${name} peer`);
      return `${name}@${range}`;
    });
    run("npm", ["install", "--no-audit", "--no-fund", ...terminalUi], {
      encoding: "utf8",
      cwd: installDirectory,
      env: {
        ...process.env,
        npm_config_cache: join(installDirectory, ".npm-cache"),
        npm_config_update_notifier: "false",
      },
    });
  }, 900_000);

  it.skipIf(!installGateEnabled)(
    "installs the artifacts outside the repository and runs the CLI from them",
    () => {
      const nodeModules = join(installDirectory, "node_modules");
      const installed = installedPackages(nodeModules);
      const names = installed.map((entry) => entry.name);

      // The headless graph must not pull a desktop shell, a renderer or a
      // browser, at any depth — and must not install our development tooling.
      for (const forbidden of [...HEADLESS_FORBIDDEN, ...DEV_ONLY]) {
        expect(
          names.filter((name) => name === forbidden),
          `${forbidden} must not be installed`,
        ).toEqual([]);
      }

      // A package only an add-on may hold is installed inside that add-on's own tree, if at all: but where the
      // add-on depends on it outright, npm may put it at the top.
      for (const [name, addOn] of Object.entries(ADD_ON_ONLY)) {
        const holder = packages.find((entry) => entry.name === addOn);
        if (holder === undefined) throw new Error(`${addOn} was not packed`);
        const outright = (packedManifest(tarballPath(holder)) as { readonly dependencies?: Record<string, string> }).dependencies ?? {};
        if (name in outright) continue;
        for (const copy of installed.filter((entry) => entry.name === name))
          expect(copy.directory, `${name} outside ${addOn}`).toContain(join("node_modules", ...addOn.split("/"), "node_modules"));
      }

      // Native staging: the pinned SQLite binding must be present exactly once, and nothing
      // may install a second copy beside it.
      const sqlite = installed.filter((entry) => entry.name === "better-sqlite3");
      // The packed manifest names the version pnpm resolved from the catalog.
      const runtimePackage = packages.find((entry) => entry.name === "@tavi/runtime");
      if (runtimePackage === undefined) throw new Error("@tavi/runtime was not packed");
      const pinnedSqlite =
        (packedManifest(tarballPath(runtimePackage)) as { readonly dependencies?: Record<string, string> }).dependencies?.[
          "better-sqlite3"
        ] ?? "";
      expect(pinnedSqlite, "the runtime must declare a better-sqlite3 pin").not.toBe("");
      const versions = sqlite.map((entry) => entry.version).sort();
      expect(versions).toEqual([pinnedSqlite]);
      // How each copy reached this platform is part of the evidence, not an
      // implementation detail: a prebuilt binary needs no compiler on the target
      // machine, a `build/Release` binary means one was invoked here.
      const binding = `${process.platform}-${process.arch}.node`;
      const staging = sqlite.map((copy) => {
        const prebuilt = existsSync(join(copy.directory, "prebuilds", binding));
        const compiled = existsSync(join(copy.directory, "build", "Release", "better_sqlite3.node"));
        expect(prebuilt || compiled, `${copy.name}@${copy.version} has no binding for ${binding}`).toBe(true);
        return `${copy.version}=${prebuilt ? "prebuilt" : "compiled"}`;
      });

      // The canvas `tavi ui` serves: a full install has the canvas package, built.
      expect(existsSync(join(nodeModules, "@tavi", "canvas", "dist", "index.html")), "the web canvas is installed").toBe(true);
      // And the installed CLI resolves it by its manifest, as `tavi ui` does.
      expect(
        run(process.execPath, ["--input-type=module", "-e", "console.log(import.meta.resolve('@tavi/canvas/package.json'))"], {
          encoding: "utf8",
          cwd: join(nodeModules, "@tavi", "cli"),
        }).trim(),
      ).toContain("/node_modules/@tavi/canvas/package.json");

      for (const entry of packages) {
        const installedPackage = join(nodeModules, entry.name);
        expect(existsSync(installedPackage), `${entry.name} is installed`).toBe(true);
        expect(existsSync(join(installedPackage, "src")), `${entry.name} ships src`).toBe(false);
        // Every package manifest must resolve from the installed tree: the
        // published map without `./package.json` broke exactly this.
        const resolvedManifest = run(
          process.execPath,
          ["--input-type=module", "-e", `console.log(import.meta.resolve('${entry.name}/package.json'))`],
          { encoding: "utf8", cwd: installDirectory },
        ).trim();
        expect(resolvedManifest).toContain(`/node_modules/${entry.name}/package.json`);
      }

      // The installed tree resolves through `exports` to `dist`, with no
      // `--conditions development` and no source files present.
      const resolved = run(process.execPath, ["--input-type=module", "-e", "console.log(import.meta.resolve('@tavi/runtime'))"], {
        encoding: "utf8",
        cwd: installDirectory,
      }).trim();
      expect(resolved).toContain("/node_modules/@tavi/runtime/dist/index.mjs");

      // The dependency closure a consumer actually resolves, followed
      // transitively from the CLI through the installed tree rather than seeded
      // from the workspace list.
      const reachable = new Map<string, InstalledPackage>();
      const queue: InstalledPackage[] = [resolveInstalled(installed, "@tavi/cli", installDirectory)];
      while (queue.length > 0) {
        const current = queue.pop();
        if (current === undefined || reachable.has(current.directory)) continue;
        reachable.set(current.directory, current);
        const manifest = JSON.parse(readFileSync(join(current.directory, "package.json"), "utf8")) as {
          readonly dependencies?: Record<string, string>;
        };
        for (const name of Object.keys(manifest.dependencies ?? {})) {
          const dependency = resolveInstalled(installed, name, current.directory);
          if (!reachable.has(dependency.directory)) queue.push(dependency);
        }
      }
      const reachableNames = [...reachable.values()].map((entry) => entry.name);
      // The core pack is what the CLI reaches; every other pack's packages are installed beside it.
      for (const entry of packsJson().packs.find((pack) => pack.id === "core")?.packages ?? []) {
        expect(reachableNames, `${entry.name} must be reachable from @tavi/cli`).toContain(entry.name);
      }
      for (const forbidden of HEADLESS_FORBIDDEN) {
        expect(
          reachableNames.filter((name) => name === forbidden),
          `${forbidden} reachable`,
        ).toEqual([]);
      }
      // `react` may be installed for the CLI's TUI, and for nothing else: no
      // other package of ours may reach it — through a dependency, a required
      // peer or an installed optional one — and before the CLI declares it,
      // nothing may install it at all.
      const cli = [...reachable.values()].find((installedPackage) => installedPackage.name === "@tavi/cli");
      const cliManifest = cli === undefined ? undefined : readInstalledManifest(cli);
      const cliDeclaresReact = cliManifest !== undefined && "react" in { ...cliManifest.dependencies, ...cliManifest.peerDependencies };
      if (!cliDeclaresReact) expect(names, "react is installed with no declared consumer").not.toContain("react");
      const ours = [...reachable.values()].filter((candidate) => candidate.name.startsWith("@tavi/") && candidate.name !== "@tavi/cli");
      for (const entry of ours) {
        const closure = [...closureOf(installed, entry).values()].map((candidate) => candidate.name);
        expect(closure, `${entry.name} reaches react`).not.toContain("react");
      }
      // Everything the CLI reaches, as the workspace gate walks it (dependencies, required peers, installed
      // optional ones, the TUI stack left to its own rule): no UI framework is a required peer anywhere, and
      // every shipped dependency is permissively licensed, read from the
      // packed install.
      // The packs' packages installed beside it are walked too: their graphs are the install's.
      const walked = ["@tavi/cli", ...packPackagesBeside(repositoryRoot)].map((name) => join("node_modules", ...name.split("/")));
      for (const candidate of installedClosure(installDirectory, walked, { bundled: "skip" })) {
        const name = candidate.manifest.name ?? candidate.directory;
        expect(requiredFrameworkPeers(candidate.manifest), name).toEqual([]);
        if (!name.startsWith("@tavi/"))
          expect(
            licenceAllowed(name, candidate.manifest.license),
            `${name}@${candidate.manifest.version}: ${JSON.stringify(candidate.manifest.license)}`,
          ).toBe(true);
      }

      // Running the installed CLI composes the runtime, opens SQLite through the
      // shipped native binding and applies the migrations. `doctor` proves the
      // plugin composition; `tasks` proves a real file-backed database, since
      // doctor deliberately falls back to an in-memory store.
      const dataDirectory = temporaryDirectory("tavi-release-data-", 0o700);
      const workerProbe = run(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import { DatabaseClient, AsyncDataDirectoryOwner } from '@tavi/runtime';
        import { join } from 'node:path';
        const owner = await AsyncDataDirectoryOwner.acquire({ dataDirectory: process.argv[1], sessionId: 'release-worker-probe' });
        try {
          const db = await DatabaseClient.open({ databasePath: join(process.argv[1], 'tavi.sqlite') });
          try {
            await db.call('meta.set', { key: 'release.worker', value: 'verified', now: new Date().toISOString() });
            console.log(await db.call('meta.get', { key: 'release.worker' }));
          } finally { await db.close(); }
        } finally {
          const result = await owner.release();
          if (!result.released) throw new Error(result.error);
        }
      `,
          dataDirectory,
        ],
        { encoding: "utf8", cwd: installDirectory },
      );
      expect(workerProbe.trim()).toBe("verified");
      const executable = join(nodeModules, "@tavi", "cli", "dist", "executable.mjs");
      const output = run(process.execPath, [executable, "doctor", "--data-dir", dataDirectory], {
        encoding: "utf8",
        cwd: installDirectory,
      });
      const report = JSON.parse(output) as {
        readonly admissionOpen: boolean;
        readonly plugins: readonly { readonly id: string; readonly phase: string }[];
      };
      expect(report.admissionOpen).toBe(true);
      // Every composed plugin must be ready; "at least one" would pass a
      // half-started runtime.
      expect(report.plugins.filter((plugin) => plugin.phase !== "ready")).toEqual([]);
      expect(report.plugins.length).toBeGreaterThanOrEqual(4);

      expect(report.plugins.some((plugin) => plugin.id === "tavi.router")).toBe(true);
      const routerStatus = JSON.parse(
        run(process.execPath, [executable, "router", "status", "--data-dir", dataDirectory], { encoding: "utf8", cwd: installDirectory }),
      );
      expect(routerStatus).toMatchObject({
        configuration: {
          revision: 0,
          settings: { enabled: false, egress: { taskText: false, memoryExcerpts: false, toolDescriptions: false, skillMetadata: false } },
        },
        provider: { id: "tavi.router", state: "enabled" },
        effectiveModes: { model: "off", memory: "off", tools: "off", skills: "off" },
        credentialPresence: "not-configured",
        liveCredentialValidity: "not-tested",
      });
      const pluginList = JSON.parse(
        run(process.execPath, [executable, "plugins", "list", "--format", "json", "--data-dir", dataDirectory], {
          encoding: "utf8",
          cwd: installDirectory,
        }),
      ) as { plugins: { id: string; core: boolean; kind: string }[] };
      expect(pluginList.plugins.find((plugin) => plugin.id === "tavi.router")).toMatchObject({ kind: "builtin", core: false });

      // The installed `bin` shim, not the file path: that is what a consumer runs.
      const binShim = join(nodeModules, ".bin", "tavi");
      const tasksOutput = run(binShim, ["tasks", "--data-dir", dataDirectory], {
        encoding: "utf8",
        cwd: installDirectory,
      });
      const tasks = JSON.parse(tasksOutput) as {
        readonly dataDirectory: string;
        readonly tasks: readonly unknown[];
      };
      expect(tasks.dataDirectory).toBe(dataDirectory);
      expect(tasks.tasks).toEqual([]);
      // The migrations ran against a real file in the installed tree.
      expect(existsSync(join(dataDirectory, "tavi.sqlite"))).toBe(true);

      const packedBytes = packages.reduce((total, entry) => total + statSync(tarballPath(entry)).size, 0);
      // Measured, not budgeted. The external graph has no lockfile in this tree,
      // so the installed footprint is a function of registry state; the resolved
      // set is logged so a later reader can diff it.
      console.log(
        `release packaging: packed ${(packedBytes / 1024).toFixed(0)} KiB, installed ${(directorySize(nodeModules) / (1024 * 1024)).toFixed(
          1,
        )} MiB, ${installed.length} installed package directories`,
      );
      console.log(`native SQLite copies: ${staging.join(", ")}`);
      console.log(
        `resolved external graph: ${[...new Set(names)]
          .sort()
          .map((name) => `${name}@${installed.find((entry) => entry.name === name)?.version ?? "?"}`)
          .join(", ")}`,
      );
      expect(packedBytes).toBeGreaterThan(0);
    },
    900_000,
  );

  it.skipIf(!installGateEnabled)(
    "runs `tavi chat` from the install in a terminal: frames not events, no scrollback clear, bounded memory",
    () => {
      const nodeModules = join(installDirectory, "node_modules");
      // Ink's layout engine, WebAssembly and all, resolves from the install:
      // the CLI's Ink, wherever npm placed it, and that Ink's `yoga-layout`.
      const resolveFrom = (directory: string, specifier: string): string =>
        run(process.execPath, ["--input-type=module", "-e", `console.log(import.meta.resolve('${specifier}'))`], {
          encoding: "utf8",
          cwd: directory,
        }).trim();
      const ink = fileURLToPath(resolveFrom(join(nodeModules, "@tavi", "cli"), "ink"));
      const yoga = resolveFrom(dirname(ink), "yoga-layout");
      // Against the real path: the temporary directory may sit behind a symlink (`/var` on macOS).
      expect(yoga.startsWith(pathToFileURL(realpathSync(nodeModules)).href), yoga).toBe(true);

      const work = temporaryDirectory("tavi-release-chat-");
      const shim = join(nodeModules, ".bin", "tavi");
      // As a shell with leftovers would start it: `NODE_ENV=development`,
      // which `tavi chat` must override — React's development build retains
      // ~148 MiB — and the collector exposed so `--stats` measures what the
      // session retained, not garbage. `CI` set, as a CI runner sets it: Ink
      // would then print only the last frame, and `tavi chat` must still draw
      // the stream as it plays.
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "development",
        NODE_OPTIONS: "--expose-gc",
        TERM: "xterm-256color",
        CI: "true",
      };
      const replay = (deltas: number, lineEvery: number): { stats: ChatStats; transcript: string } => {
        const fixture = join(work, `run-${deltas}.ndjson`);
        writeFileSync(fixture, chatRecording(deltas, lineEvery));
        const statsFile = join(work, `stats-${deltas}.json`);
        const { transcript } = underTerminal([shim, "chat", "--replay", fixture, "--stats", statsFile], {
          rows: 20,
          columns: 60,
          cwd: installDirectory,
          env,
        });
        return { stats: JSON.parse(readFileSync(statsFile, "utf8")) as ChatStats, transcript };
      };

      // The fixture: 10,000 deltas, a line every 40.
      const { stats, transcript } = replay(10_000, 40);
      expect(stats).toMatchObject({ events: 10_002, deltas: 10_000, committedLines: 250, rows: 20, columns: 60 });
      // The reconciler that ran, not the variable: the development build would
      // also retain ~148 MiB, which the heap budget below refuses too.
      expect(stats.reactBuild).toBe("production");
      expect(stats.collected).toBe(true);
      // Frames, not events: the tree hears of the stream about once a frame
      // (a replay plays 250 events a frame), and Ink draws a bounded few per update.
      expect(stats.treeUpdates).toBeGreaterThan(10);
      expect(stats.treeUpdates).toBeLessThanOrEqual(60);
      expect(stats.renders).toBeLessThanOrEqual(stats.treeUpdates * 3);
      // Ink 7.1.1 never cleared the terminal's scrollback (#990), and every
      // line reached it: each ends on a word numbered by 40.
      expect(transcript).not.toContain(CLEAR_SCROLLBACK);
      for (let word = 40; word <= 10_000; word += 40) expect(transcript).toContain(`w${word}`);
      expect(transcript).toContain("✓ Done.");
      expect(stats.peakRssBytes).toBeLessThan(CHAT_PEAK_RSS_BUDGET);
      expect(stats.heapUsedBytes).toBeLessThan(CHAT_HEAP_BUDGET);

      // The long run: ten times the stream, in short lines, so the transcript,
      // the committed lines and Ink's measuring caches all grow. What the
      // session retains may grow by the transcript it holds, not with time.
      const long = replay(100_000, 8);
      expect(long.stats).toMatchObject({ events: 100_002, committedLines: 12_500, collected: true, reactBuild: "production" });
      expect(long.stats.treeUpdates).toBeLessThanOrEqual(Math.ceil(100_002 / 250) * 1.5);
      expect(long.stats.renders).toBeLessThanOrEqual(long.stats.treeUpdates * 3);
      expect(long.transcript).not.toContain(CLEAR_SCROLLBACK);
      expect(long.stats.peakRssBytes).toBeLessThan(CHAT_PEAK_RSS_BUDGET);
      const slope = long.stats.heapUsedBytes - stats.heapUsedBytes;
      expect(slope, `retained heap grew ${(slope / 2 ** 20).toFixed(1)} MiB over 90,000 more deltas`).toBeLessThan(CHAT_HEAP_SLOPE_BUDGET);
      console.log(
        `tavi chat (installed): 10k deltas ${stats.treeUpdates} tree updates, ${stats.renders} renders, peak RSS ` +
          `${(stats.peakRssBytes / 2 ** 20).toFixed(0)} MiB, retained heap ${(stats.heapUsedBytes / 2 ** 20).toFixed(1)} MiB; ` +
          `100k deltas peak RSS ${(long.stats.peakRssBytes / 2 ** 20).toFixed(0)} MiB, retained heap ` +
          `${(long.stats.heapUsedBytes / 2 ** 20).toFixed(1)} MiB`,
      );
    },
    300_000,
  );
});

describe.skipIf(posixOnly)("a release's archives, built on macOS or Linux", () => {
  describe("Node.js's signed checksums", () => {
    /** nodejs.org's own signed list for 24.24.0. */
    const SIGNED = readFileSync(join(repositoryRoot, "tests", "fixtures", "node-release", "SHASUMS256.txt.asc"), "utf8");

    it("are read where one of its releasers signed them", () => {
      const sums = signedChecksums(SIGNED, nodeRuntime());
      for (const { platform, arch } of Object.values(ARCHIVE_TARGETS)) {
        const file = platform === "win32" ? `node-v24.24.0-win-${arch}.zip` : `node-v24.24.0-${platform}-${arch}.tar.gz`;
        expect(sums.get(file), file).toMatch(/^[0-9a-f]{64}$/);
      }
    });

    it("are refused once a digest was changed, or where nobody we name signed them", () => {
      const runtime = nodeRuntime();
      const digest = /^[0-9a-f]{64}(?= {2}node-v24\.24\.0-linux-x64\.tar\.gz$)/m.exec(SIGNED)?.[0] ?? "";
      expect(digest).not.toBe("");
      expect(() => signedChecksums(SIGNED.replace(digest, "0".repeat(64)), runtime)).toThrow(/BAD signature/);
      const others = runtime.signers.filter((each) => each !== "5BE8A3F6C8A5C01D106C0AD820B1A390B168D356");
      expect(others).toHaveLength(runtime.signers.length - 1);
      expect(() => signedChecksums(SIGNED, { ...runtime, signers: others })).toThrow(/not by one of its releasers/);
    });

    it("are refused with no signature, though gpg reads such a message; and nothing beside the signed part counts", () => {
      const home = temporaryDirectory("tavi-gpg-");
      const digest = "0".repeat(64);
      const { stdout: unsigned } = spawnSync("gpg", ["--homedir", home, "--batch", "--quiet", "--no-autostart", "--armor", "--store"], {
        input: `${digest}  node-v24.24.0-linux-x64.tar.gz\n`,
        encoding: "utf8",
      });
      expect(unsigned).toContain("BEGIN PGP MESSAGE");
      expect(() => signedChecksums(unsigned, nodeRuntime())).toThrow(/no good signature/);
      const sums = signedChecksums(`${digest}  added.tar.gz\n${SIGNED}\n${digest}  added-after.tar.gz\n`, nodeRuntime());
      expect(sums.size).toBeGreaterThan(5);
      expect([...sums.keys()].filter((file) => file.startsWith("added"))).toEqual([]);
    });
  });
});

/**
 * The prebuilt installer (`scripts/install.sh`, attached to each GitHub
 * Release by `scripts/pack-release.mjs`): what it asks of the machine, what it
 * refuses before installing anything, and — in the install gate — a real
 * install from the packed artifacts, as a person runs it.
 */
describe("the prebuilt installer", () => {
  const installer = join(repositoryRoot, "scripts", "install.sh");

  it("asks for the Node every package's engines field asks for", () => {
    const floor = /^NODE_FLOOR="([^"]+)"$/m.exec(readFileSync(installer, "utf8"))?.[1];
    const engines = (JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as { engines: { node: string } }).engines.node;
    expect(`>=${floor}`).toBe(engines);
  });

  it("takes a release's notes from its changelog section", () => {
    const changelog = "# Changelog\n\n## Unreleased\n\n- new\n\n## 0.10.0 — 2026-12-01\n\n- tenth\n\n## 0.1.0 — first release\n\n- first\n";
    expect(changelogSection(changelog, "Unreleased")).toBe("- new");
    // A heading may go on after its version, but a version never matches a longer one.
    expect(changelogSection(changelog, "0.1.0")).toBe("- first");
    expect(changelogSection(changelog, "0.10.0")).toBe("- tenth");
    expect(changelogSection(changelog, "9.9.9")).toBeUndefined();
  });

  describe.skipIf(posixOnly)("from a release folder", () => {
    /**
     * Run the installer against `release`, into `home` (a fresh one unless given); its status, output and where it
     * installed. Node's own folder is first on `PATH`, as a device's bundled Node is.
     */
    const install = (release: string, extra: NodeJS.ProcessEnv = {}, home = temporaryDirectory("tavi-installer-home-")) => {
      // The installer's settings come only from `extra`, never from the shell running the tests.
      const {
        TAVI_PROFILE,
        TAVI_INSTALL_PROFILE,
        TAVI_PACKS,
        TAVI_VERSION,
        TAVI_SKIP_CHROMIUM,
        TAVI_ROLLBACK,
        TAVI_USE_NODE,
        ...inherited
      } = process.env;
      const result = spawnSync("sh", [installer], {
        encoding: "utf8",
        env: {
          ...inherited,
          PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`,
          TAVI_RELEASE_BASE: release,
          TAVI_HOME: join(home, "tavi"),
          TAVI_BIN_DIR: join(home, "bin"),
          // This account's own shell files stay as they are, and nothing is started.
          TAVI_NO_PATH: "1",
          TAVI_NO_START: "1",
          npm_config_cache: join(home, ".npm-cache"),
          npm_config_update_notifier: "false",
          ...extra,
        },
      });
      return { status: result.status, output: `${result.stdout}${result.stderr}`, home };
    };

    it("sends a Windows shell to the README's PowerShell command, and tells any other system what is supported", () => {
      const command = readFileSync(join(repositoryRoot, "README.md"), "utf8")
        .split("\n")
        .find((line) => line.startsWith("irm ") && line.endsWith("/install.ps1 | iex"));
      if (command === undefined) throw new Error("the README has no PowerShell install command");
      const bin = temporaryDirectory("tavi-uname-");
      const refusalOn = (system: string) => {
        writeFileSync(join(bin, "uname"), `#!/bin/sh\necho ${system}\n`, { mode: 0o755 });
        const { status, output } = install(bin, { PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}` });
        expect(status).toBe(1);
        return output;
      };
      for (const shell of ["MINGW64_NT-10.0-26100", "MSYS_NT-10.0-26100", "CYGWIN_NT-10.0-26100"])
        expect(refusalOn(shell)).toContain(command);
      expect(refusalOn("FreeBSD")).toContain("macOS, Linux or WSL2");
    });
    /** The marker an install leaves in its app folder. */
    const markerOf = (home: string): Record<string, unknown> =>
      JSON.parse(readFileSync(join(home, "tavi", "app", ".tavi-install.json"), "utf8")) as Record<string, unknown>;
    /** The packs an install chose, from the line it prints before installing anything. */
    const chosenPacks = (output: string): string | undefined => /^tavi: packs: (.*)$/m.exec(output)?.[1];

    /**
     * A release folder of stand-in packs: each pack one stand-in tarball (not a package, so npm refuses it and the
     * install stops after choosing its packs), with packs.json and SHA256SUMS naming them as `packRelease` does.
     * `edit` may change the manifest before it is written; SHA256SUMS lists the files the folder holds.
     */
    const standInRelease = (
      packs: readonly { readonly id: string; readonly needs?: readonly string[]; readonly platforms?: readonly string[] }[],
      edit: (manifest: { packs: { packages: { file: string; sha256: string }[] }[] }) => void = () => {},
    ): string => {
      const release = temporaryDirectory("tavi-installer-release-");
      const digest = (file: string) =>
        createHash("sha256")
          .update(readFileSync(join(release, file)))
          .digest("hex");
      const manifest = {
        schema: 1,
        version: "0.0.1",
        profiles: { device: ["core"], full: packs.map((pack) => pack.id) },
        packs: packs.map((pack) => {
          const file = `tavi-${pack.id}-0.0.1.tgz`;
          writeFileSync(join(release, file), `stand-in for the ${pack.id} pack`);
          return {
            id: pack.id,
            packages: [{ name: `@tavi/${pack.id}`, version: "0.0.1", file, sha256: digest(file) }],
            external: [],
            needs: pack.needs ?? [],
            uses: [],
            platforms: pack.platforms ?? null,
          };
        }),
      };
      edit(manifest);
      writeFileSync(join(release, "packs.json"), JSON.stringify(manifest));
      const files = readdirSync(release).sort();
      writeFileSync(join(release, "SHA256SUMS"), files.map((file) => `${digest(file)}  ${file}\n`).join(""));
      return release;
    };
    const STAND_IN_PACKS = [
      { id: "core" },
      { id: "pdf", needs: ["core"] },
      { id: "ocr", needs: ["pdf"] },
      { id: "elsewhere", needs: ["core"], platforms: ["no-such-platform"] },
      { id: "beside-elsewhere", needs: ["elsewhere"] },
    ];
    /**
     * A home with an app installed before: a file standing for it and, unless `undefined`, its marker's packs (a
     * string is the marker's whole text).
     */
    const homeWithApp = (packs: readonly string[] | string | undefined): string => {
      const home = temporaryDirectory("tavi-installer-home-");
      mkdirSync(join(home, "tavi", "app"), { recursive: true });
      writeFileSync(join(home, "tavi", "app", "before"), "the install before");
      if (packs !== undefined)
        writeFileSync(
          join(home, "tavi", "app", ".tavi-install.json"),
          typeof packs === "string" ? packs : JSON.stringify({ schema: 1, version: "0.0.0", releaseBase: "", packs }),
        );
      return home;
    };

    describe("a release's archive", () => {
      const SYSTEM = `${process.platform}-${process.arch}`;
      /**
       * `release` with an archive for this system: a Node.js that is this one under a name of its own, an npm that
       * notes what it was asked and installs a stand-in, and a CLI that says which Node.js runs it.
       */
      const withArchive = (release: string, node = `#!/bin/sh\nTAVI_TEST_NODE=own exec '${process.execPath}' "$@"\n`): string => {
        const app = temporaryDirectory("tavi-archive-app-");
        const cli = join(app, "node_modules", "@tavi", "cli", "dist");
        for (const folder of [cli, join(app, "node", "bin")]) mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(cli, "executable.mjs"),
          'console.log("tavi 0.0.1 on", process.env.TAVI_TEST_NODE ?? "yours", ...process.argv.slice(2).filter((word) => word !== "--version"));\n',
        );
        mkdirSync(join(app, "node_modules", "playwright"));
        writeFileSync(join(app, "package.json"), "{}");
        writeFileSync(join(app, "node", "bin", "node"), node, { mode: 0o755 });
        const npm = `#!/bin/sh\necho "$PWD" "$@" >"$TAVI_HOME/npm-asked"\nmkdir -p node_modules/.bin\nprintf '#!/bin/sh\\necho by npm\\n' >node_modules/.bin/tavi\nchmod 755 node_modules/.bin/tavi\n`;
        writeFileSync(join(app, "node", "bin", "npm"), npm, { mode: 0o755 });
        run("tar", ["-czf", join(release, `tavi-0.0.1-${SYSTEM}.tar.gz`), "-C", app, "."], { encoding: "utf8" });
        writeChecksums(release);
        return release;
      };
      /** The commands an installer needs, and no `node` or `npm`: the shell's own folders may have them. */
      const withoutNode = (): string => {
        const bin = temporaryDirectory("tavi-no-node-");
        const tools = [
          "awk",
          "cat",
          "chmod",
          "cp",
          "dirname",
          "basename",
          "find",
          "getconf",
          "grep",
          "gzip",
          "ln",
          "mkdir",
          "mv",
          "readlink",
        ];
        for (const tool of [...tools, "rm", "sh", "shasum", "sha256sum", "sleep", "sysctl", "tail", "tar", "uname"]) {
          const found = (process.env["PATH"] ?? "")
            .split(delimiter)
            .concat("/usr/bin", "/bin", "/usr/sbin")
            .map((folder) => join(folder, tool));
          const real = found.find((path) => existsSync(path));
          if (real !== undefined) symlinkSync(real, join(bin, tool));
        }
        return bin;
      };
      const said = (home: string, env: NodeJS.ProcessEnv = {}) =>
        spawnSync(join(home, "bin", "tavi"), ["--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...env } }).stdout.trim();
      const installed = (home: string) => readdirSync(join(home, "tavi")).sort();

      it("installs every pack on a computer with no Node.js, and `tavi` runs on the archive's", () => {
        const { status, output, home } = install(withArchive(standInRelease(STAND_IN_PACKS)), {
          PATH: withoutNode(),
          TAVI_SKIP_CHROMIUM: "1",
        });
        expect(status, output).toBe(0);
        expect(output).toContain("every pack chosen is in the archive");
        expect(output).toContain("installed tavi 0.0.1 on own");
        expect(said(home)).toBe("tavi 0.0.1 on own");
        expect(markerOf(home)).toMatchObject({ version: "0.0.1", packs: ["core", "pdf", "ocr"] });
        // Neither the download nor a tree half made is left, and npm was not asked for anything.
        expect(installed(home)).toEqual(["app", "cache", "node", "tavi"]);
        expect(readdirSync(join(home, "tavi", "cache")).sort()).toEqual(["SHA256SUMS", "packs.json"]);
      });

      it("installs the packs chosen with the archive's own npm, keeping its Node.js", () => {
        const { status, output, home } = install(withArchive(standInRelease(STAND_IN_PACKS)), { PATH: withoutNode(), TAVI_PACKS: "pdf" });
        expect(status, output).toBe(0);
        expect(readFileSync(join(home, "tavi", "npm-asked"), "utf8")).toMatch(/app\.new install .*\.tgz/);
        expect(markerOf(home)["packs"]).toEqual(["core", "pdf"]);
        expect(existsSync(join(home, "tavi", "node", "bin", "node"))).toBe(true);
        expect(existsSync(join(home, "tavi", "app", "node_modules", "@tavi"))).toBe(false);
      });

      it("refuses one that does not match SHA256SUMS, or whose Node.js does not run here, leaving the install before", () => {
        const altered = withArchive(standInRelease(STAND_IN_PACKS));
        writeFileSync(join(altered, `tavi-0.0.1-${SYSTEM}.tar.gz`), "not the packed bytes");
        const elsewhere = withArchive(standInRelease(STAND_IN_PACKS), "#!/bin/sh\necho 'GLIBC_2.28 not found' >&2\nexit 1\n");
        for (const [release, reason] of [
          [altered, "does not match SHA256SUMS; nothing was installed"],
          [elsewhere, "does not run here (GLIBC_2.28 not found); with Node.js 24.15.0 or later installed, TAVI_USE_NODE=1"],
        ] as const) {
          const { status, output, home } = install(release, { PATH: withoutNode() }, homeWithApp(["core"]));
          expect(status).toBe(1);
          expect(output).toContain(reason);
          expect(installed(home)).toEqual(["app"]);
          expect(existsSync(join(home, "tavi", "app", "before"))).toBe(true);
        }
      });

      it("keeps to npm over an install made with it, until told; and asks for a Node.js where npm is to do it", () => {
        const release = withArchive(standInRelease(STAND_IN_PACKS));
        const kept = install(release, {}, homeWithApp(["core", "pdf", "ocr"]));
        expect(kept.output).toContain("installing with npm on your Node.js, as before (TAVI_USE_NODE=0");
        expect(kept.output).not.toContain("every pack chosen is in the archive");
        const moved = install(release, { TAVI_USE_NODE: "0", TAVI_SKIP_CHROMIUM: "1" }, homeWithApp(["core", "pdf", "ocr"]));
        expect(moved.status, moved.output).toBe(0);
        expect(said(moved.home)).toBe("tavi 0.0.1 on own");
        // With its Node.js gone, that install takes the archive by itself.
        const gone = install(release, { PATH: withoutNode(), TAVI_SKIP_CHROMIUM: "1" }, homeWithApp(["core", "pdf", "ocr"]));
        expect(gone.status, gone.output).toBe(0);
        const asked = install(release, { PATH: withoutNode(), TAVI_USE_NODE: "1" });
        expect(asked.status).toBe(1);
        expect(asked.output).toContain("Node.js 24.15.0 or later is needed (https://nodejs.org)");
        const none = install(standInRelease(STAND_IN_PACKS), { PATH: withoutNode() });
        expect(none.output).toContain("is needed (https://nodejs.org); this release has no archive for");
      });

      it("goes back to an install made with npm, and forward again, by the same `tavi`", () => {
        const home = homeWithApp(["core", "pdf", "ocr"]);
        const before = join(home, "tavi", "app", "node_modules", "@tavi", "cli", "dist");
        mkdirSync(before, { recursive: true });
        writeFileSync(join(before, "executable.mjs"), 'console.log("the one before");\n');
        const none = { PATH: withoutNode(), TAVI_SKIP_CHROMIUM: "1" };
        expect(install(withArchive(standInRelease(STAND_IN_PACKS)), none, home).status).toBe(0);
        expect(install("", { ...none, TAVI_ROLLBACK: "1" }, home).output).toContain("back to the one before");
        expect(said(home)).toBe("the one before");
        expect(install("", { ...none, TAVI_ROLLBACK: "1" }, home).output).toContain("back to tavi 0.0.1 on own");
      });

      it("names its own Node.js, which is on no PATH, in what adds Chromium later", () => {
        const { output, home } = install(withArchive(standInRelease([{ id: "core" }, { id: "browser", needs: ["core"] }])), {
          PATH: withoutNode(),
          TAVI_SKIP_CHROMIUM: "1",
        });
        const at = join(home, "tavi");
        expect(output).toContain(`by hand: ${at}/node/bin/node ${at}/app/node_modules/playwright/cli.js install chromium`);
      });

      it("downloads the browser with the install only where it is asked for, or where the install before has one", () => {
        const release = withArchive(standInRelease([{ id: "core" }, { id: "browser", needs: ["core"] }]));
        const later = "the browser (about 300 MB) is downloaded when a chat first opens a page";
        const now = "downloading Chromium for the browser tools";
        const browsers = temporaryDirectory("tavi-browsers-");
        const asIs = { PATH: withoutNode(), PLAYWRIGHT_BROWSERS_PATH: browsers };
        const first = install(release, asIs);
        expect(first.output).toContain(later);
        expect(first.output).not.toContain(now);
        expect(install(release, { ...asIs, TAVI_PACKS: "browser" }).output).toContain(now);
        mkdirSync(join(browsers, "chromium-1200"));
        // Another program's, on a computer that had no Tavi.
        expect(install(release, asIs).output).toContain(later);
        expect(install(release, asIs, first.home).output).toContain(now);
      });

      describe("in the shell of whoever runs it", () => {
        /** An install by an account whose home is `home`, with this shell; what its files say then. */
        const by = (shell: string, home = temporaryDirectory("tavi-installer-home-"), extra: NodeJS.ProcessEnv = {}) => {
          const release = withArchive(standInRelease(STAND_IN_PACKS));
          const account = {
            HOME: home,
            ZDOTDIR: "",
            XDG_CONFIG_HOME: "",
            SHELL: shell,
            TAVI_BIN_DIR: "",
            TAVI_NO_PATH: "",
            PATH: withoutNode(),
          };
          return install(release, { ...account, TAVI_SKIP_CHROMIUM: "1", ...extra }, home);
        };
        const MAC = process.platform === "darwin";

        it.each([
          ["/bin/zsh", ".zshrc"],
          ["/bin/bash", MAC ? ".bash_profile" : ".bashrc"],
          ["/bin/dash", ".profile"],
          ["/usr/bin/fish", join(".config", "fish", "conf.d", "tavi.fish")],
        ])("puts `tavi` on the PATH of a new terminal, once: %s", (shell, file) => {
          const { status, output, home } = by(shell);
          expect(status, output).toBe(0);
          expect(output).toContain(`adding ${home}/.local/bin to your PATH in ${home}/${file}, for new terminals`);
          const text = readFileSync(join(home, file), "utf8");
          expect(text).toContain("$HOME/.local/bin");
          expect(text.trimEnd().endsWith("# added by Tavi's installer")).toBe(true);
          if (!shell.endsWith("fish")) {
            // Read twice, as by a shell started from another, it is on PATH once.
            const read = `. "$HOME/${file}"; . "$HOME/${file}"; echo "$PATH"; tavi`;
            const terminal = spawnSync("sh", ["-c", read], { encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin" } });
            expect(terminal.stdout).toBe(`${home}/.local/bin:/usr/bin:/bin\ntavi 0.0.1 on own\n`);
          }
          expect(by(shell, home).output).toContain("is on the PATH of a new terminal");
          expect(readFileSync(join(home, file), "utf8")).toBe(text);
        });

        it("adds to a file that ends without a new line, and to the one a login shell reads", () => {
          const home = temporaryDirectory("tavi-installer-home-");
          writeFileSync(join(home, ".profile"), "export MINE=1");
          expect(by(MAC ? "/bin/bash" : "/bin/sh", home).status).toBe(0);
          expect(readFileSync(join(home, ".profile"), "utf8")).toMatch(/^export MINE=1\ncase .* # added by Tavi's installer\n$/u);
          expect(existsSync(join(home, ".bash_profile"))).toBe(false);
        });

        it("changes nothing where PATH has it, or where told not to", () => {
          const home = temporaryDirectory("tavi-installer-home-");
          const path = `${withoutNode()}${delimiter}${join(home, ".local", "bin")}`;
          expect(by("/bin/zsh", home, { PATH: path }).output).not.toContain("PATH");
          expect(by("/bin/zsh", home, { TAVI_NO_PATH: "1" }).output).toContain("your PATH is left as it is (TAVI_NO_PATH)");
          expect(existsSync(join(home, ".zshrc"))).toBe(false);
        });
      });

      it("ends a first install on a terminal by starting Tavi, and an upgrade by saying how", (ctx) => {
        if (!existsSync("/usr/bin/script")) return ctx.skip();
        const release = withArchive(standInRelease([{ id: "core" }, { id: "web-ui", needs: ["core"] }]));
        const home = temporaryDirectory("tavi-installer-home-");
        // `curl … | sh`: its input is the script, its output a terminal's.
        const piped = `cat '${installer}' | sh`;
        const onTerminal = () =>
          spawnSync(
            "/usr/bin/script",
            process.platform === "darwin" ? ["-q", "/dev/null", "sh", "-c", piped] : ["-qec", piped, "/dev/null"],
            {
              // macOS takes no socket for its input, which is what a pipe of Node's is.
              stdio: ["ignore", "pipe", "pipe"],
              encoding: "utf8",
              env: {
                PATH: withoutNode(),
                HOME: home,
                TAVI_RELEASE_BASE: release,
                TAVI_HOME: join(home, "tavi"),
                TAVI_BIN_DIR: join(home, "bin"),
                TAVI_NO_PATH: "1",
                TAVI_SKIP_CHROMIUM: "1",
              },
            },
          ).stdout;
        const first = onTerminal();
        expect(first).toContain("tavi 0.0.1 on own start");
        expect(first).not.toContain("next:");
        expect(installed(home)).toEqual(["app", "cache", "node", "tavi"]);
        const again = onTerminal();
        expect(again).toContain(`next: ${join(home, "bin", "tavi")} start`);
        expect(again).not.toContain("on own start");
      });

      it("clears what an install killed while it unpacked one left", () => {
        const home = homeWithApp(["core", "pdf", "ocr"]);
        const at = join(home, "tavi");
        for (const folder of [".install.lock", ".install.download", join("app.new", "node", "bin")])
          mkdirSync(join(at, folder), { recursive: true });
        writeFileSync(join(at, ".install.lock", "pid"), `${spawnSync(process.execPath, ["-e", ""]).pid}\n`);
        writeFileSync(join(at, ".install.download", "part"), "half of it");
        writeFileSync(join(at, "app.new", "node", "bin", "stale"), "");
        // Stopped between the two moves of its Node.js.
        mkdirSync(join(at, "node.old", "bin"), { recursive: true });
        const { status, output } = install(
          withArchive(standInRelease(STAND_IN_PACKS)),
          { PATH: withoutNode(), TAVI_SKIP_CHROMIUM: "1" },
          home,
        );
        expect(status, output).toBe(0);
        expect(installed(home)).toEqual(["app", "app.old", "cache", "node", "tavi"]);
        expect(existsSync(join(at, "node", "bin", "stale"))).toBe(false);
        expect(said(home)).toBe("tavi 0.0.1 on own");
      });

      it("changes to your own Node.js when told, and says that a service's file names the one that is gone", () => {
        const release = withArchive(standInRelease(STAND_IN_PACKS));
        const { home } = install(release, { PATH: withoutNode(), TAVI_SKIP_CHROMIUM: "1" });
        const npm = temporaryDirectory("tavi-npm-");
        writeFileSync(
          join(npm, "npm"),
          "#!/bin/sh\nmkdir -p node_modules/.bin\nprintf '#!/bin/sh\\necho by npm\\n' >node_modules/.bin/tavi\nchmod 755 node_modules/.bin/tavi\n",
          { mode: 0o755 },
        );
        const path = `${npm}${delimiter}${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`;
        const { status, output } = install(release, { PATH: path, TAVI_USE_NODE: "1", TAVI_SKIP_CHROMIUM: "1" }, home);
        expect(status, output).toBe(0);
        expect(output).toContain("Tavi's own Node.js is gone: if Tavi runs as a service, write its file again");
        expect(installed(home)).not.toContain("node");
        expect(said(home)).toBe("by npm");
      });

      it("puts `tavi` in the install's own folder when told to, not a link to itself", () => {
        const home = temporaryDirectory("tavi-installer-home-");
        const release = withArchive(standInRelease(STAND_IN_PACKS));
        const { status, output } = install(
          release,
          { PATH: withoutNode(), TAVI_SKIP_CHROMIUM: "1", TAVI_BIN_DIR: join(home, "tavi") },
          home,
        );
        expect(status, output).toBe(0);
        expect(spawnSync(join(home, "tavi", "tavi"), ["--version"], { encoding: "utf8" }).stdout.trim()).toBe("tavi 0.0.1 on own");
      });
    });

    it("refuses a package that does not match SHA256SUMS, installing nothing", () => {
      const release = standInRelease([{ id: "core" }]);
      writeFileSync(join(release, "tavi-core-0.0.1.tgz"), "not the packed bytes");
      const { status, output, home } = install(release);
      expect(status).toBe(1);
      expect(output).toContain("does not match SHA256SUMS; nothing was installed");
      expect(existsSync(join(home, "tavi", "app"))).toBe(false);
      expect(existsSync(join(home, "bin", "tavi"))).toBe(false);
    });

    it("refuses a lockfile that does not match SHA256SUMS, installing nothing", () => {
      const release = standInRelease([{ id: "core" }]);
      writeFileSync(join(release, "tavi-lock.json"), JSON.stringify({ lockfileVersion: 3 }));
      const sums = readFileSync(join(release, "SHA256SUMS"), "utf8");
      writeFileSync(join(release, "SHA256SUMS"), `${sums}${"0".repeat(64)}  tavi-lock.json\n`);
      const { status, output, home } = install(release);
      expect(status).toBe(1);
      expect(output).toContain("tavi-lock.json does not match SHA256SUMS; nothing was installed");
      expect(existsSync(join(home, "tavi", "app"))).toBe(false);
      // The install's own lock is let go: a later install into the home is not refused as running beside it.
      expect(existsSync(join(home, "tavi", ".install.lock"))).toBe(false);
    });

    it("refuses a packs.json that does not match SHA256SUMS", () => {
      const release = standInRelease([{ id: "core" }]);
      writeFileSync(join(release, "packs.json"), "{}");
      const { status, output } = install(release);
      expect(status).toBe(1);
      expect(output).toContain("packs.json does not match SHA256SUMS; nothing was installed");
    });

    it("refuses a package whose packs.json digest is not SHA256SUMS's, or whose file is outside the release", () => {
      const refused = (release: string, message: string) => {
        const { status, output, home } = install(release);
        expect(status, output).toBe(1);
        expect(output).toContain(message);
        expect(existsSync(join(home, "tavi", "app"))).toBe(false);
      };
      refused(
        standInRelease([{ id: "core" }], (manifest) => {
          for (const entry of manifest.packs[0]?.packages ?? []) entry.sha256 = "f".repeat(64);
        }),
        "packs.json and SHA256SUMS disagree about tavi-core-0.0.1.tgz; nothing was installed",
      );
      refused(
        standInRelease([{ id: "core" }], (manifest) => {
          for (const entry of manifest.packs[0]?.packages ?? []) entry.file = "../x.tgz";
        }),
        "packs.json names an unexpected file: ../x.tgz",
      );
    });

    it("refuses to run beside another install into the same home", () => {
      const home = temporaryDirectory("tavi-installer-home-");
      mkdirSync(join(home, "tavi", ".install.lock"), { recursive: true });
      const { status, output } = install(standInRelease([{ id: "core" }]), {}, home);
      expect(status).toBe(1);
      expect(output).toContain(`another install into ${join(home, "tavi")} is running`);
      // Its lock is the other install's: left in place.
      expect(existsSync(join(home, "tavi", ".install.lock"))).toBe(true);
    });

    it("takes over a lock whose installer is gone, and not one whose installer runs", () => {
      const release = standInRelease([{ id: "core" }]);
      const locked = (pid: string): string => {
        const home = temporaryDirectory("tavi-installer-home-");
        mkdirSync(join(home, "tavi", ".install.lock"), { recursive: true });
        writeFileSync(join(home, "tavi", ".install.lock", "pid"), `${pid}\n`);
        return home;
      };
      // A process that has exited: its id names no installer any more.
      const gone = spawnSync(process.execPath, ["-e", ""]).pid;
      const stale = install(release, { npm_config_offline: "true" }, locked(String(gone)));
      expect(stale.output).toContain("an install that stopped left its lock; taking it over");
      expect(chosenPacks(stale.output)).toBe("core");
      expect(existsSync(join(stale.home, "tavi", ".install.lock"))).toBe(false);
      // This test's own process stands for an installer still running: refused, its lock left in place.
      const running = install(release, {}, locked(String(process.pid)));
      expect(running.status).toBe(1);
      expect(running.output).toContain("another install into");
      expect(existsSync(join(running.home, "tavi", ".install.lock", "pid"))).toBe(true);
    });

    it("cleans up after itself when its terminal closes or its reader goes, stopping the npm it started", async () => {
      // A real package, so npm gets past it, and a third-party one from a registry that never answers: npm waits
      // there, inside the installer's npm install, until the signal.
      const release = temporaryDirectory("tavi-installer-release-");
      const packed = temporaryDirectory("tavi-installer-package-");
      mkdirSync(join(packed, "package"));
      writeFileSync(join(packed, "package", "package.json"), JSON.stringify({ name: "@tavi/core", version: "0.0.1" }));
      const file = "tavi-core-0.0.1.tgz";
      expect(spawnSync("tar", ["-czf", join(release, file), "-C", packed, "package"]).status).toBe(0);
      const digest = (name: string) =>
        createHash("sha256")
          .update(readFileSync(join(release, name)))
          .digest("hex");
      const manifest = {
        schema: 1,
        version: "0.0.1",
        profiles: { device: ["core"], full: ["core"] },
        packs: [
          {
            id: "core",
            packages: [{ name: "@tavi/core", version: "0.0.1", file, sha256: digest(file) }],
            external: [{ name: "tavi-registry-never-answers", range: "1.0.0" }],
            needs: [],
            uses: [],
            platforms: null,
          },
        ],
      };
      writeFileSync(join(release, "packs.json"), JSON.stringify(manifest));
      writeFileSync(join(release, "SHA256SUMS"), [file, "packs.json"].map((name) => `${digest(name)}  ${name}\n`).join(""));

      for (const signal of ["SIGHUP", "SIGPIPE"] as const) {
        const sockets = new Set<Socket>();
        let asked: () => void = () => {};
        const reached = new Promise<void>((resolveReached) => {
          asked = resolveReached;
        });
        const registry = createServer(() => {});
        registry.on("connection", (socket) => {
          sockets.add(socket);
          socket.on("close", () => sockets.delete(socket));
          asked();
        });
        await new Promise<void>((listening) => registry.listen(0, "127.0.0.1", listening));
        const { port } = registry.address() as AddressInfo;
        const home = temporaryDirectory("tavi-installer-home-");
        const temporary = temporaryDirectory("tavi-installer-tmp-");
        const { TAVI_PROFILE, TAVI_INSTALL_PROFILE, TAVI_PACKS, TAVI_VERSION, TAVI_SKIP_CHROMIUM, TAVI_ROLLBACK, ...inherited } =
          process.env;
        const running = spawn("sh", [installer], {
          stdio: "ignore",
          env: {
            ...inherited,
            PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`,
            TAVI_RELEASE_BASE: release,
            TAVI_HOME: join(home, "tavi"),
            TAVI_BIN_DIR: join(home, "bin"),
            TAVI_NO_PATH: "1",
            TAVI_NO_START: "1",
            TMPDIR: temporary,
            npm_config_cache: join(home, ".npm-cache"),
            npm_config_registry: `http://127.0.0.1:${port}/`,
            npm_config_proxy: "",
            npm_config_https_proxy: "",
            npm_config_noproxy: "127.0.0.1",
            npm_config_fetch_retries: "0",
            npm_config_update_notifier: "false",
          },
        });
        const exited = new Promise<number | null>((done) => running.on("exit", (code) => done(code)));
        try {
          await reached;
          expect(existsSync(join(home, "tavi", "app.new")), signal).toBe(true);
          running.kill(signal);
          expect(await exited, signal).toBe(1);
          expect(existsSync(join(home, "tavi", ".install.lock")), `${signal}: the lock`).toBe(false);
          expect(existsSync(join(home, "tavi", "app.new")), `${signal}: app.new`).toBe(false);
          expect(
            readdirSync(temporary).filter((name) => name.startsWith("tavi-install.")),
            `${signal}: the download folder`,
          ).toEqual([]);
          // npm is stopped with it: its connection to the registry closes.
          for (let waited = 0; sockets.size > 0 && waited < 100; waited += 1) await delay(100);
          expect(sockets.size, `${signal}: npm's connections`).toBe(0);
        } finally {
          running.kill("SIGKILL");
          for (const socket of sockets) socket.destroy();
          await new Promise((closed) => registry.close(closed));
        }
      }
    }, 120_000);

    it("names what the commands' sandbox lacks on a Linux, in its own package manager's command", () => {
      const functions = /^sandbox_command\(\) \{\n[\s\S]*?^\}\n/m.exec(readFileSync(installer, "utf8"))?.[0];
      expect(functions, "the function").toBeDefined();
      const on = (programs: readonly string[], { system = "Linux", user = "1000" } = {}) => {
        const bin = temporaryDirectory("tavi-installer-sandbox-");
        const stubs = { uname: `echo ${system}`, id: `echo ${user}`, ...Object.fromEntries(programs.map((name) => [name, ":"])) };
        for (const [name, line] of Object.entries(stubs)) writeFileSync(join(bin, name), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
        return run("/bin/sh", ["-c", `${functions}sandbox_command`], { encoding: "utf8", env: { PATH: bin } }).trim();
      };
      const every = "bubblewrap socat ripgrep";
      expect(on(["apt-get", "sudo"])).toBe(`sudo apt-get update && sudo apt-get install -y ${every}`);
      expect(on(["apt-get"], { user: "0" })).toBe(`apt-get update && apt-get install -y ${every}`);
      expect(on(["apt-get"])).toBe(`as root: apt-get update && apt-get install -y ${every}`);
      expect(on(["dnf", "sudo", "bwrap", "rg"])).toBe("sudo dnf install -y socat");
      expect(on(["pacman", "sudo", "bwrap", "socat"])).toBe("sudo pacman -S --needed --noconfirm ripgrep");
      expect(on(["sudo"])).toBe(`packages: ${every}`);
      expect(on(["apt-get", "sudo", "bwrap", "socat", "rg"])).toBe("");
      expect(on(["sudo"], { system: "Darwin" })).toBe("");
    });

    it("leaves out other operating systems' binaries: the Windows sandbox's executables, node-pty's foreign prebuilds", () => {
      // The installer's own lines, run on a tree laid out as npm leaves it.
      const script = readFileSync(installer, "utf8");
      const prune = /^platform="\$\(node -p 'process\.platform'\)"\n(?:find .*\n){2}/m.exec(script)?.[0];
      expect(prune, "the pruning lines").toBeDefined();
      const staging = temporaryDirectory("tavi-installer-prune-");
      const files = [
        "node_modules/@microsoft/mxc-sdk/bin/x64/wxc-exec.exe",
        "node_modules/@microsoft/mxc-sdk/dist/index.js",
        "node_modules/node-pty/prebuilds/win32-x64/pty.node",
        `node_modules/node-pty/prebuilds/${process.platform}-arm64/pty.node`,
        `node_modules/node-pty/prebuilds/${process.platform}-x64/pty.node`,
        "node_modules/node-pty/lib/index.js",
        "node_modules/@anthropic-ai/sandbox-runtime/node_modules/@microsoft/mxc-sdk/bin/arm64/mxc_ffi.dll",
        "node_modules/other/node_modules/node-pty/prebuilds/win32-arm64/pty.node",
        // Another package's folders of the same names are not node-pty's or the sandbox's: left alone.
        "node_modules/other/prebuilds/win32-x64/addon.node",
        "node_modules/other/bin/tool.exe",
      ];
      for (const file of files) {
        mkdirSync(dirname(join(staging, file)), { recursive: true });
        writeFileSync(join(staging, file), "");
      }
      const ran = spawnSync("sh", ["-euf", "-c", prune ?? "exit 9"], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`, staging },
      });
      expect(ran.status, ran.stderr).toBe(0);
      const left = files.filter((file) => existsSync(join(staging, file)));
      expect(left).toEqual([
        "node_modules/@microsoft/mxc-sdk/dist/index.js",
        `node_modules/node-pty/prebuilds/${process.platform}-arm64/pty.node`,
        `node_modules/node-pty/prebuilds/${process.platform}-x64/pty.node`,
        "node_modules/node-pty/lib/index.js",
        "node_modules/other/prebuilds/win32-x64/addon.node",
        "node_modules/other/bin/tool.exe",
      ]);
    });

    it("refuses a SHA256SUMS that names a file outside the release", () => {
      const release = temporaryDirectory("tavi-installer-release-");
      writeFileSync(join(release, "SHA256SUMS"), `${"0".repeat(64)}  ../elsewhere.tgz\n`);
      const { status, output } = install(release);
      expect(status).toBe(1);
      expect(output).toContain("names an unexpected file: ../elsewhere.tgz");
    });

    it("refuses a pack the release does not have, naming the ones it has", () => {
      const { status, output, home } = install(packDirectory, { TAVI_PACKS: "pdf,no-such-pack" });
      expect(status).toBe(1);
      expect(output).toContain(
        `TAVI_PACKS names no pack no-such-pack; the packs are: ${packsJson()
          .packs.map((pack) => pack.id)
          .join(", ")}`,
      );
      expect(existsSync(join(home, "tavi", "app"))).toBe(false);
      expect(install(packDirectory, { TAVI_INSTALL_PROFILE: "tiny" }).output).toContain(
        "TAVI_INSTALL_PROFILE=tiny is no profile; the profiles are: device, full",
      );
    });

    it("installs the packs asked for with every pack they need, less those that do not run here", () => {
      const release = standInRelease(STAND_IN_PACKS);
      const offline = { npm_config_offline: "true" };
      // `needs` is followed through: ocr needs pdf, which needs core, which every install has.
      expect(chosenPacks(install(release, { ...offline, TAVI_PACKS: "ocr" }).output)).toBe("core, pdf, ocr");
      const elsewhere = install(release, { ...offline, TAVI_PACKS: "beside-elsewhere" }).output;
      expect(elsewhere).toContain("elsewhere runs only on no-such-platform: left out");
      expect(elsewhere).toContain("beside-elsewhere needs elsewhere, which does not run here: left out");
      expect(chosenPacks(elsewhere)).toBe("core");
      // A profile and packs together: both.
      expect(chosenPacks(install(release, { ...offline, TAVI_INSTALL_PROFILE: "device", TAVI_PACKS: "pdf" }).output)).toBe("core, pdf");
      // TAVI_PROFILE is the runtime's device preset: said, and not followed.
      const runtime = install(release, { ...offline, TAVI_PROFILE: "device" }).output;
      expect(runtime).toContain("TAVI_PROFILE is the runtime's setting and does not choose packs; TAVI_INSTALL_PROFILE does");
      expect(chosenPacks(runtime)).toBe("core, pdf, ocr");
      // No variable, no install before: the full profile, less what does not run here.
      expect(chosenPacks(install(release, offline).output)).toBe("core, pdf, ocr");
    });

    it("keeps the packs an upgrade's marker lists, and counts an install from before markers as full", () => {
      const release = standInRelease(STAND_IN_PACKS);
      const offline = { npm_config_offline: "true" };
      const marked = install(release, offline, homeWithApp(["pdf", "retired"]));
      expect(marked.output).toContain("no longer in this release, so left out: retired");
      expect(chosenPacks(marked.output)).toBe("core, pdf");
      // The stand-ins are no packages, so npm refuses them: the install before is untouched.
      expect(marked.status).toBe(1);
      expect(marked.output).toContain("npm install failed; the Tavi installed before, if any, is unchanged");
      expect(readFileSync(join(marked.home, "tavi", "app", "before"), "utf8")).toBe("the install before");
      expect(existsSync(join(marked.home, "tavi", "app.new"))).toBe(false);
      expect(chosenPacks(install(release, offline, homeWithApp(undefined)).output)).toBe("core, pdf, ocr");
      // TAVI_PACKS adds to what an upgrade keeps, and TAVI_PROFILE (the runtime's) changes nothing.
      expect(chosenPacks(install(release, { ...offline, TAVI_PACKS: "ocr" }, homeWithApp(["pdf"])).output)).toBe("core, pdf, ocr");
      expect(chosenPacks(install(release, { ...offline, TAVI_PROFILE: "device" }, homeWithApp(["pdf"])).output)).toBe("core, pdf");
      // TAVI_INSTALL_PROFILE starts again from its profile.
      expect(chosenPacks(install(release, { ...offline, TAVI_INSTALL_PROFILE: "device" }, homeWithApp(["pdf"])).output)).toBe("core");
      // A marker that cannot be read stops the upgrade rather than guess, leaving the install before as it was.
      const unreadable = install(release, offline, homeWithApp("{"));
      expect(unreadable.status).toBe(1);
      expect(unreadable.output).toContain("could not be read; set TAVI_INSTALL_PROFILE (device or full) or TAVI_PACKS to choose the packs");
      expect(readFileSync(join(unreadable.home, "tavi", "app", "before"), "utf8")).toBe("the install before");
      // Either of the two it names repairs it: TAVI_PACKS installs core and those packs, as a fresh install would.
      const repaired = install(release, { ...offline, TAVI_PACKS: "pdf" }, homeWithApp("{"));
      expect(repaired.output).toContain("could not be read: installing core and TAVI_PACKS's packs, which repairs it");
      expect(chosenPacks(repaired.output)).toBe("core, pdf");
      expect(chosenPacks(install(release, { ...offline, TAVI_INSTALL_PROFILE: "device" }, homeWithApp("{")).output)).toBe("core");
    });

    it("install.ps1 chooses packs as install.sh does when the marker cannot be read", () => {
      // install.ps1's resolver is plain Node, run here as install.ps1 runs it: `node resolve.cjs <work> <marker> …`.
      const script = readFileSync(join(repositoryRoot, "scripts", "install.ps1"), "utf8");
      const resolver = /\$resolverScript = @'\r?\n([\s\S]*?)\r?\n'@/.exec(script)?.[1];
      expect(resolver, "install.ps1's resolver").toBeDefined();
      const release = standInRelease(STAND_IN_PACKS);
      const resolve_ = (packs: string | undefined) => {
        const work = temporaryDirectory("tavi-installer-work-");
        for (const name of ["packs.json", "SHA256SUMS"]) writeFileSync(join(work, name), readFileSync(join(release, name)));
        writeFileSync(join(work, "resolve.cjs"), resolver ?? "");
        const app = temporaryDirectory("tavi-installer-app-");
        writeFileSync(join(app, ".tavi-install.json"), "{not json");
        const { TAVI_PROFILE, TAVI_INSTALL_PROFILE, TAVI_PACKS, ...inherited } = process.env;
        const ran = spawnSync(process.execPath, [join(work, "resolve.cjs"), work, join(app, ".tavi-install.json"), "1", release], {
          encoding: "utf8",
          env: packs === undefined ? inherited : { ...inherited, TAVI_PACKS: packs },
        });
        return { status: ran.status, output: `${ran.stdout}${ran.stderr}` };
      };
      const stopped = resolve_(undefined);
      expect(stopped.status).toBe(1);
      expect(stopped.output).toContain("could not be read; set TAVI_INSTALL_PROFILE (device or full) or TAVI_PACKS to choose the packs");
      const repaired = resolve_("pdf");
      expect(repaired.status, repaired.output).toBe(0);
      expect(repaired.output).toContain("could not be read: installing core and TAVI_PACKS's packs, which repairs it");
      expect(chosenPacks(repaired.output)).toBe("core, pdf");
    });

    it("finishes a swap that stopped with the new install complete, and undoes one that stopped before", () => {
      const release = standInRelease([{ id: "core" }]);
      // Stopped between the renames: no app. The run is refused once it reads packs.json, after the recovery.
      const stopped = (newComplete: boolean): string => {
        const home = temporaryDirectory("tavi-installer-home-");
        for (const folder of ["app.new", "app.old"]) {
          mkdirSync(join(home, "tavi", folder), { recursive: true });
          writeFileSync(join(home, "tavi", folder, "which"), folder);
        }
        if (newComplete) writeFileSync(join(home, "tavi", "app.new", ".tavi-install.json"), JSON.stringify({ schema: 1, packs: ["core"] }));
        const { status, output } = install(release, { TAVI_PACKS: "no-such-pack" }, home);
        expect(status).toBe(1);
        expect(output).toContain(newComplete ? "finishing an install that stopped" : "the one before it is back");
        expect(existsSync(join(home, "tavi", "app.new"))).toBe(false);
        expect(existsSync(join(home, "tavi", "app.old"))).toBe(false);
        return readFileSync(join(home, "tavi", "app", "which"), "utf8");
      };
      expect(stopped(true)).toBe("app.new");
      expect(stopped(false)).toBe("app.old");
    });

    it("goes back to the install before with TAVI_ROLLBACK=1, and forward again, downloading nothing", () => {
      const home = homeWithApp(["core"]);
      // No earlier install: refused, the app as it was.
      const none = install("/no/such/release", { TAVI_ROLLBACK: "1" }, home);
      expect(none.status).toBe(1);
      expect(none.output).toContain("there is no earlier install");
      expect(readFileSync(join(home, "tavi", "app", "before"), "utf8")).toBe("the install before");
      mkdirSync(join(home, "tavi", "app.old"));
      writeFileSync(join(home, "tavi", "app.old", "before"), "the one before that");
      writeFileSync(join(home, "tavi", "app.old", ".tavi-install.json"), JSON.stringify({ schema: 1, packs: ["core"] }));
      const back = install("/no/such/release", { TAVI_ROLLBACK: "1" }, home);
      expect(back.status, back.output).toBe(0);
      expect(readFileSync(join(home, "tavi", "app", "before"), "utf8")).toBe("the one before that");
      expect(readFileSync(join(home, "tavi", "app.old", "before"), "utf8")).toBe("the install before");
      expect(existsSync(join(home, "tavi", "app.new"))).toBe(false);
      expect(install("/no/such/release", { TAVI_ROLLBACK: "1" }, home).status).toBe(0);
      expect(readFileSync(join(home, "tavi", "app", "before"), "utf8")).toBe("the install before");
    });

    it("goes back to an install from before packs, which wrote no marker, but not to an incomplete one", () => {
      const home = homeWithApp(["core"]);
      const old = join(home, "tavi", "app.old");
      mkdirSync(old);
      writeFileSync(join(old, "before"), "0.5.0");
      // A folder with no CLI is not an install.
      expect(install("/no/such/release", { TAVI_ROLLBACK: "1" }, home).status).toBe(1);
      mkdirSync(join(old, "node_modules", "@tavi", "cli"), { recursive: true });
      writeFileSync(join(old, "node_modules", "@tavi", "cli", "package.json"), JSON.stringify({ name: "@tavi/cli", version: "0.5.0" }));
      const back = install("/no/such/release", { TAVI_ROLLBACK: "1" }, home);
      expect(back.status, back.output).toBe(0);
      expect(readFileSync(join(home, "tavi", "app", "before"), "utf8")).toBe("0.5.0");
    });

    describe("installing the packed release", () => {
      /** The full install's run and the npm cache it filled, which every later install here reads offline. */
      let full: ReturnType<typeof install> | undefined;
      let npmCache = "";
      const fullInstall = (): ReturnType<typeof install> => {
        if (full === undefined) throw new Error("the full install did not run");
        return full;
      };
      const offline = (): NodeJS.ProcessEnv => ({ npm_config_cache: npmCache, npm_config_offline: "true", TAVI_SKIP_CHROMIUM: "1" });
      /** The third-party packages a lockfile names, by their path in node_modules, with their versions. */
      const thirdParty = (lockfile: string): Map<string, string> =>
        new Map(
          Object.entries(
            (JSON.parse(readFileSync(lockfile, "utf8")) as { packages: Record<string, { version?: string; link?: boolean }> }).packages,
          )
            .filter(([path, entry]) => path.startsWith("node_modules/") && !path.includes("node_modules/@tavi/") && entry.link !== true)
            .map(([path, entry]) => [path, entry.version ?? ""]),
        );
      /** The install in `home` holds only packages the release's lockfile names, each at the version it names. */
      const expectLockedVersions = (home: string): void => {
        const released = thirdParty(join(packDirectory, "tavi-lock.json"));
        const installed = thirdParty(join(home, "tavi", "app", "package-lock.json"));
        expect(installed.size).toBeGreaterThan(0);
        for (const [path, version] of installed) expect(released.get(path), path).toBe(version);
      };
      /** The @tavi packages an install holds. */
      const taviPackages = (home: string): string[] =>
        readdirSync(join(home, "tavi", "app", "node_modules", "@tavi"))
          .map((name) => `@tavi/${name}`)
          .sort();
      const packageNames = (ids: readonly string[]): string[] =>
        [
          ...new Set(
            packsJson()
              .packs.filter((pack) => ids.includes(pack.id))
              .flatMap((pack) => pack.packages.map((entry) => entry.name)),
          ),
        ].sort();

      /** The full profile's packs that run on this platform, in the release's order. */
      const fullPacksHere = (): string[] =>
        packsJson()
          .packs.filter(
            (pack) => packsJson().profiles.full.includes(pack.id) && (pack.platforms === null || pack.platforms.includes(process.platform)),
          )
          .map((pack) => pack.id);

      beforeAll(() => {
        if (!installGateEnabled) return;
        npmCache = temporaryDirectory("tavi-installer-npm-cache-");
        // The release folder as `packRelease` wrote it: the tarballs, packs.json, the installer and SHA256SUMS.
        full = install(packDirectory, { TAVI_SKIP_CHROMIUM: "1", npm_config_cache: npmCache });
      }, 900_000);

      it.skipIf(!installGateEnabled)(
        "installs the packed artifacts and links a tavi that runs, as a person runs it",
        () => {
          const { status, output, home } = fullInstall();
          expect(status, output).toBe(0);
          // By its path: the gate's install leaves PATH as it is.
          expect(output).toContain(`next: ${join(home, "bin", "tavi")} start`);
          const cliVersion = (JSON.parse(readFileSync(join(repositoryRoot, "apps", "cli", "package.json"), "utf8")) as { version: string })
            .version;
          const data = join(home, "data");
          mkdirSync(data, { recursive: true, mode: 0o700 });
          expect(
            run(join(home, "bin", "tavi"), ["--version"], { encoding: "utf8", env: { ...process.env, TAVI_DATA_DIR: data } }).trim(),
          ).toContain(cliVersion);
          // Every pack, the CLI's optional peers included: plugin authoring's bundler is there.
          expect(existsSync(join(home, "tavi", "app", "node_modules", "rolldown", "package.json")), "rolldown is installed").toBe(true);
          // And the terminal UI's: Ink and React.
          for (const name of ["ink", "react"])
            expect(existsSync(join(home, "tavi", "app", "node_modules", name, "package.json")), `${name} is installed`).toBe(true);
          // And MCP servers': the MCP SDK, AJV and undici.
          for (const name of ["@modelcontextprotocol/client", "ajv", "undici"])
            expect(existsSync(join(home, "tavi", "app", "node_modules", ...name.split("/"), "package.json")), `${name} is installed`).toBe(
              true,
            );
          // And each pack's first-party package the CLI keeps only as a development dependency: home sensors', model
          // routing's, the guard's, flight search's, desktop control's, the daily brief's, the video and PDF engines', the
          // browser's (its engine, live view and site skills), the Telegram, Gmail and Mailgun channels', the channel
          // kit they share (no package the CLI installs reaches it any more) and the web canvas among them.
          expect(packPackagesBeside(repositoryRoot)).toEqual(
            expect.arrayContaining([
              "@tavi/plugin-router",
              "@tavi/plugin-sensors",
              "@tavi/plugin-guard",
              "@tavi/plugin-flights",
              "@tavi/plugin-desktop",
              "@tavi/plugin-collectors",
              "@tavi/plugin-video",
              "@tavi/plugin-pdf",
              "@tavi/plugin-browser",
              "@tavi/plugin-browser-view",
              "@tavi/plugin-site-skills",
              "@tavi/plugin-telegram",
              "@tavi/plugin-gmail",
              "@tavi/plugin-mailgun",
              "@tavi/channel-kit",
              "@tavi/canvas",
            ]),
          );
          // Installed where a full-profile pack that holds it runs here; a pack for another platform is left out.
          const installedHere = new Set(packageNames(fullPacksHere()));
          for (const name of packPackagesBeside(repositoryRoot))
            expect(
              existsSync(join(home, "tavi", "app", "node_modules", ...name.split("/"), "package.json")),
              `${name} is ${installedHere.has(name) ? "installed" : "left out on this platform"}`,
            ).toBe(installedHere.has(name));
          // From the release's lockfile: every third-party package at the version it names, and none it does not.
          expect(readFileSync(join(packDirectory, "SHA256SUMS"), "utf8")).toContain(
            `${sha256(join(packDirectory, "tavi-lock.json"))}  tavi-lock.json`,
          );
          expectLockedVersions(home);
        },
        900_000,
      );

      it.skipIf(!installGateEnabled)("marks the full install with the full profile's packs that run here", () => {
        const { home } = fullInstall();
        const ids = fullPacksHere();
        expect(markerOf(home)).toEqual({ schema: 1, version: packsJson().version, releaseBase: packDirectory, packs: ids });
        expect(taviPackages(home)).toEqual(packageNames(ids));
      });

      it.skipIf(!installGateEnabled)(
        "installs core alone for TAVI_INSTALL_PROFILE=device, its native modules loading without install scripts, and upgrades it as core",
        () => {
          const device = install(packDirectory, { ...offline(), TAVI_INSTALL_PROFILE: "device" });
          expect(device.status, device.output).toBe(0);
          // Fewer packs, the same versions: those the release's lockfile names.
          expectLockedVersions(device.home);
          expect(markerOf(device.home)).toEqual({ schema: 1, version: packsJson().version, releaseBase: packDirectory, packs: ["core"] });
          expect(taviPackages(device.home)).toEqual(packageNames(["core"]));
          for (const name of ["ink", "rolldown", "ajv", "playwright"])
            expect(existsSync(join(device.home, "tavi", "app", "node_modules", name)), `${name} is not installed`).toBe(false);
          // better-sqlite3 and koffi ship prebuilt binaries: they load, from where the runtime and node-kit resolve
          // them, though `--ignore-scripts` ran no install script.
          const app = join(device.home, "tavi", "app", "node_modules", "@tavi");
          const loads = (from: string, source: string) =>
            run(process.execPath, ["-e", source], { encoding: "utf8", cwd: join(app, from) }).trim();
          expect(
            loads("runtime", "const D = require('better-sqlite3'); console.log(new D(':memory:').prepare('select 41 + 1 as x').get().x)"),
          ).toBe("42");
          expect(loads("node-kit", "console.log(require('koffi').sizeof('int32_t'))")).toBe("4");

          // An upgrade with neither variable keeps the marker's packs.
          const upgrade = install(packDirectory, offline(), device.home);
          expect(upgrade.status, upgrade.output).toBe(0);
          expect(upgrade.output).toContain("keeping the packs installed before");
          expect(markerOf(device.home)["packs"]).toEqual(["core"]);
          expect(taviPackages(device.home)).toEqual(packageNames(["core"]));
          expect(existsSync(join(device.home, "tavi", "app.new"))).toBe(false);
          // The install before is kept, one generation, for TAVI_ROLLBACK=1 and `tavi plugins install --rollback`.
          expect(JSON.parse(readFileSync(join(device.home, "tavi", "app.old", ".tavi-install.json"), "utf8")).packs).toEqual(["core"]);
        },
        600_000,
      );

      it.skipIf(!installGateEnabled)(
        "adds and removes a pack with the installed tavi, offline from the release folder, and rolls back",
        () => {
          const device = install(packDirectory, { ...offline(), TAVI_INSTALL_PROFILE: "device" });
          expect(device.status, device.output).toBe(0);
          const app = join(device.home, "tavi", "app");
          const data = join(device.home, "data");
          mkdirSync(data, { recursive: true, mode: 0o700 });
          // The installed tavi, its start script run by a shell (never exec'd: it was written by this test), with no registry to reach.
          const { TAVI_PROFILE, TAVI_INSTALL_PROFILE, TAVI_PACKS, TAVI_VERSION, ...inherited } = process.env;
          const tavi = (...args: string[]) => {
            const result = spawnSync("/bin/sh", [join(device.home, "bin", "tavi"), ...args], {
              encoding: "utf8",
              env: {
                ...inherited,
                PATH: `${dirname(process.execPath)}${delimiter}${process.env["PATH"] ?? ""}`,
                TAVI_DATA_DIR: data,
                npm_config_cache: npmCache,
                npm_config_offline: "true",
                npm_config_registry: "http://127.0.0.1:9/",
                npm_config_update_notifier: "false",
                TAVI_SKIP_CHROMIUM: "1",
              },
            });
            return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
          };
          type Listed = { readonly packs: readonly { readonly id: string; readonly installed: boolean }[] };
          const installedPacks = () => {
            const listed = tavi("plugins", "available", "--format", "json");
            expect(listed.status, listed.output).toBe(0);
            const { packs } = JSON.parse(listed.stdout) as Listed;
            expect(packs.map((pack) => pack.id)).toEqual(packsJson().packs.map((pack) => pack.id));
            return packs.filter((pack) => pack.installed).map((pack) => pack.id);
          };
          expect(installedPacks()).toEqual(["core"]);

          // A built-in plugin's id names its pack; the pack comes from the release folder, npm stays offline.
          const added = tavi("plugins", "install", "tavi.pdf", "--from", packDirectory, "--offline");
          expect(added.status, added.output).toBe(0);
          expect(added.output).toContain("tavi.pdf comes with the pdf pack.");
          expect(markerOf(device.home)["packs"]).toEqual(["core", "pdf"]);
          expect(taviPackages(device.home)).toEqual(packageNames(["core", "pdf"]));
          expect(JSON.parse(readFileSync(join(device.home, "tavi", "app.old", ".tavi-install.json"), "utf8")).packs).toEqual(["core"]);
          expect(existsSync(join(device.home, "tavi", "app.new"))).toBe(false);
          expect(installedPacks()).toEqual(["core", "pdf"]);

          const removed = tavi("plugins", "remove", "tavi.pdf");
          expect(removed.status, removed.output).toBe(0);
          expect(markerOf(device.home)["packs"]).toEqual(["core"]);
          expect(existsSync(join(app, "node_modules", "@tavi", "plugin-pdf"))).toBe(false);
          expect(existsSync(join(device.home, "tavi", "app.old"))).toBe(true);
          // Core is Tavi itself.
          const core = tavi("plugins", "remove", "core");
          expect(core.status).toBe(2);
          expect(core.output).toContain("The core pack is Tavi itself and cannot be removed.");

          // Back to the tree before the removal, the pdf pack in it.
          const rolledBack = tavi("plugins", "install", "--rollback");
          expect(rolledBack.status, rolledBack.output).toBe(0);
          expect(markerOf(device.home)["packs"]).toEqual(["core", "pdf"]);
          expect(taviPackages(device.home)).toEqual(packageNames(["core", "pdf"]));
          expect(tavi("--version").status).toBe(0);
        },
        600_000,
      );

      describe("a core-only install (TAVI_INSTALL_PROFILE=device)", () => {
        /** The core-only install the tests below share, made once by the first that needs it. */
        let coreOnly: ReturnType<typeof install> | undefined;
        const coreOnlyInstall = (): ReturnType<typeof install> => {
          coreOnly ??= install(packDirectory, { ...offline(), TAVI_INSTALL_PROFILE: "device" });
          expect(coreOnly.status, coreOnly.output).toBe(0);
          return coreOnly;
        };
        /** Where the installed tavi's packages are, and its environment: no registry, nobody's keychain. */
        const installedApp = (home: string): string => join(home, "tavi", "app");
        const installedEnvironment = (data: string): NodeJS.ProcessEnv => {
          const { TAVI_PROFILE, TAVI_INSTALL_PROFILE, TAVI_PACKS, TAVI_VERSION, ...inherited } = process.env;
          return {
            ...inherited,
            TAVI_DATA_DIR: data,
            TAVI_CREDENTIAL_KEYCHAIN: "off",
            npm_config_offline: "true",
            npm_config_registry: "http://127.0.0.1:9/",
            npm_config_update_notifier: "false",
          };
        };
        type Phased = { readonly id: string; readonly phase?: string; readonly installed?: boolean };
        /** Every `phase`, `status` or `state` in a report that is `failed`, by where it is. */
        const failedIn = (value: unknown, path = ""): string[] =>
          Array.isArray(value)
            ? value.flatMap((item, index) => failedIn(item, `${path}[${index}]`))
            : typeof value === "object" && value !== null
              ? Object.entries(value).flatMap(([key, item]) =>
                  ["phase", "status", "state"].includes(key) && item === "failed" ? [`${path}.${key}`] : failedIn(item, `${path}.${key}`),
                )
              : [];
        /** The `@tavi/plugin-*` packages of the packs a core-only install leaves out: each a built-in it lists as missing. */
        const leftOutPluginPackages = (): string[] =>
          packsJson()
            // A pack that cannot run here (the macOS-only desktop pack elsewhere) is not missing (SER8 INST-8).
            .packs.filter((pack) => pack.id !== "core" && (pack.platforms === null || pack.platforms.includes(process.platform)))
            .flatMap((pack) => pack.packages.map((entry) => entry.name))
            .filter((name, index, names) => name.startsWith("@tavi/plugin-") && names.indexOf(name) === index)
            .sort();

        it.skipIf(!installGateEnabled)(
          "passes the device tests with every @tavi package resolved from the install",
          () => {
            const { home } = coreOnlyInstall();
            const report = join(temporaryDirectory("tavi-release-device-tests-"), "device.json");
            // The workspace's device tests, their @tavi imports resolved from the install (TAVI_TEST_INSTALL_ROOT, read by
            // the repository's vitest config): a device feature that reaches a pack outside core fails to resolve.
            // Vitest's own variables are dropped so the run is a run of its own, not a worker of this one.
            const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")));
            const result = spawnSync(
              process.execPath,
              [
                join(repositoryRoot, "scripts", "pnpmw.mjs"),
                "exec",
                "vitest",
                "run",
                "test/features/device",
                "--reporter=dot",
                "--reporter=json",
                `--outputFile.json=${report}`,
              ],
              {
                encoding: "utf8",
                cwd: join(repositoryRoot, "apps", "cli"),
                env: { ...inherited, TAVI_TEST_INSTALL_ROOT: installedApp(home) },
                maxBuffer: 64 * 2 ** 20,
              },
            );
            const output = `${result.stdout}${result.stderr}`;
            expect(result.status, output.slice(-20_000)).toBe(0);
            const counts = JSON.parse(readFileSync(report, "utf8")) as {
              numTotalTests: number;
              numPassedTests: number;
              testResults: { assertionResults: { fullName: string; status: string }[] }[];
            };
            // Everything passed but the one case that needs the home-sensors pack, which the core-only install leaves
            // out: that it was skipped shows the imports resolved from the install, since the workspace has the pack.
            const notPassed = counts.testResults
              .flatMap((file) => file.assertionResults)
              .filter((test) => test.status !== "passed")
              .map((test) => `${test.status}: ${test.fullName}`);
            expect(notPassed).toEqual([
              "skipped: a listed camera's snapshot is taken through the Home Assistant connection with its token, and labelled untrusted from its host",
            ]);
            expect(counts.numPassedTests).toBeGreaterThan(0);
            console.log(`device tests on the core-only install: ${counts.numPassedTests} of ${counts.numTotalTests} passed`);
          },
          900_000,
        );

        it.skipIf(!installGateEnabled)(
          "doctor lists the left-out packs' plugins as missing, and nothing has failed",
          () => {
            const { home } = coreOnlyInstall();
            const data = temporaryDirectory("tavi-release-core-doctor-", 0o700);
            const doctor = spawnSync("/bin/sh", [join(home, "bin", "tavi"), "doctor", "--data-dir", data], {
              encoding: "utf8",
              env: installedEnvironment(data),
            });
            expect(doctor.status, `${doctor.stdout}${doctor.stderr}`).toBe(0);
            const report = JSON.parse(doctor.stdout) as {
              readonly pluginPackages: {
                readonly installed: readonly string[];
                readonly missing: readonly { readonly pluginId: string; readonly package: string }[];
              };
              readonly pluginRegistry: readonly Phased[];
            };
            expect(report.pluginPackages.installed).toEqual([]);
            expect([...new Set(report.pluginPackages.missing.map((entry) => entry.package))].sort()).toEqual(leftOutPluginPackages());
            // What doctor lists as missing is what the registry has as not installed, but for a pack that cannot run
            // here (SER8 INST-8), and none of it is composed.
            const notHere = new Set(
              packsJson()
                .packs.filter((pack) => pack.platforms !== null && !pack.platforms.includes(process.platform))
                .flatMap((pack) => pack.plugins),
            );
            const notInstalled = report.pluginRegistry.filter((plugin) => plugin.installed === false);
            expect(
              notInstalled
                .map((plugin) => plugin.id)
                .filter((id) => !notHere.has(id))
                .sort(),
            ).toEqual(report.pluginPackages.missing.map((entry) => entry.pluginId).sort());
            for (const plugin of notInstalled) expect(plugin.phase, plugin.id).toBe("not_composed");
            expect(failedIn(report)).toEqual([]);
          },
          300_000,
        );

        it.skipIf(!installGateEnabled)(
          "serves --profile device with every composed plugin ready and the left-out ones not composed",
          async () => {
            const { home } = coreOnlyInstall();
            const data = temporaryDirectory("tavi-release-core-serve-", 0o700);
            const client = join(installedApp(home), "node_modules", "@tavi", "client", "dist", "node.mjs");
            const { connectToOwner } = (await import(pathToFileURL(client).href)) as {
              connectToOwner: (
                dataDirectory: string,
              ) => Promise<{ request(method: string, params: unknown): Promise<unknown>; close(): void }>;
            };
            const owner = spawn("/bin/sh", [join(home, "bin", "tavi"), "serve", "--data-dir", data, "--profile", "device"], {
              env: installedEnvironment(data),
              stdio: ["ignore", "ignore", "pipe"],
            });
            let stderr = "";
            owner.stderr.on("data", (chunk: Buffer) => {
              stderr += chunk.toString("utf8");
            });
            let report: { readonly plugins: readonly Phased[]; readonly pluginRegistry: readonly Phased[] };
            // Whether the owner had to be killed: recorded in `finally`, asserted after, so a failure before it stays the one reported.
            let killed = false;
            try {
              const { client: connection } = await waitForOwner(owner, data, connectToOwner, { timeoutMs: 120_000, stderr: () => stderr });
              try {
                const answer = (await connection.request("doctor", {})) as { ok: boolean; result?: typeof report };
                expect(answer.ok, JSON.stringify(answer).slice(0, 2_000)).toBe(true);
                report = answer.result as typeof report;
              } finally {
                connection.close();
              }
            } finally {
              // An owner's stop may take a 5 s drain and a 5 s disposal deadline.
              killed = await stopOwner(owner, 15_000);
            }
            expect(killed, `tavi serve did not stop on SIGTERM: ${stderr}`).toBe(false);
            expect(report.plugins.length, stderr).toBeGreaterThan(0);
            expect(
              report.plugins.filter((plugin) => plugin.phase !== "ready"),
              stderr,
            ).toEqual([]);
            expect(report.pluginRegistry.filter((plugin) => plugin.phase === "failed")).toEqual([]);
            const leftOut = report.pluginRegistry.filter((plugin) => plugin.installed === false);
            expect(leftOut.length).toBeGreaterThan(0);
            for (const plugin of leftOut) expect(plugin.phase, plugin.id).toBe("not_composed");
          },
          300_000,
        );
      });

      it.skipIf(!installGateEnabled)(
        "installs TAVI_PACKS=pdf with core, beside another install that stays its own",
        () => {
          const pdf = install(packDirectory, { ...offline(), TAVI_PACKS: "pdf" });
          const device = install(packDirectory, { ...offline(), TAVI_INSTALL_PROFILE: "device" });
          for (const { status, output } of [pdf, device]) expect(status, output).toBe(0);
          // pdf needs core alone.
          expect(markerOf(pdf.home)["packs"]).toEqual(["core", "pdf"]);
          expect(taviPackages(pdf.home)).toEqual(packageNames(["core", "pdf"]));
          expect(taviPackages(device.home)).toEqual(packageNames(["core"]));
          // Each `tavi` is its own install's: the link, the start script it is to and the command that runs.
          for (const { home } of [pdf, device]) {
            expect(realpathSync(join(home, "bin", "tavi")).startsWith(`${realpathSync(join(home, "tavi"))}/`)).toBe(true);
            const data = join(home, "data");
            mkdirSync(data, { recursive: true, mode: 0o700 });
            expect(
              run(join(home, "bin", "tavi"), ["--version"], { encoding: "utf8", env: { ...process.env, TAVI_DATA_DIR: data } }).trim(),
            ).toContain(packsJson().version);
          }
        },
        600_000,
      );
    });
  });
});

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import type { EmbeddedPackManifest, PackManifest } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { packsCommand, packsText } from "../../src/features/plugins/client.js";
import { parsePlugins } from "../../src/features/plugins/parse.js";
import {
  INSTALL_MARKER,
  PackError,
  changePacks,
  flushWithin,
  fsyncPath,
  fsyncTrees,
  interruptedCleanup,
  isServiceManaged,
  locateInstallation,
  mayStop,
  npmOf,
  ownersInListing,
  packListings,
  processAlive,
  pruneForeignBinaries,
  recoverSwap,
  releaseBaseFor,
  servingFrom,
  stopProcess,
  takeInstallLock,
  unmanagedAnswer,
  type Kill,
  type Installation,
  type InstallMarker,
  type OwnerProcess,
  type PackDeps,
  type PackRequest,
} from "../../src/features/plugins/packs-install.js";
import { EXIT, main } from "../../src/main.js";
import { capture } from "../support/attached-owner.js";

/**
 * Adding, removing and rolling back packs in an install the installer made, with npm, the network and the processes
 * faked: each step that can fail leaves the app as it was and no `app.new`; a run stopped between its renames is
 * finished or undone by the next; and the answers where packs cannot change (Windows, a checkout, a package manager).
 */

const dirs = temporaryDirectories({ prefix: "tavi-packs-" });
afterEach(() => dirs.cleanup());

const VERSION = "1.2.3";
/** This checkout's CLI package. */
const CLI_PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const sha256 = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");

interface StandIn {
  readonly id: string;
  readonly packages?: readonly string[];
  readonly external?: readonly { readonly name: string; readonly range: string }[];
  readonly needs?: readonly string[];
  readonly plugins?: readonly string[];
  readonly platforms?: readonly string[];
}

const PACKS: readonly StandIn[] = [
  { id: "core", packages: ["@tavi/cli"] },
  { id: "pdf", packages: ["@tavi/plugin-pdf"], needs: ["core"], plugins: ["tavi.pdf"] },
  { id: "ocr", packages: ["@tavi/pdf-ocr"], needs: ["pdf"] },
  { id: "mcp", external: [{ name: "ajv", range: "^8.0.0" }], needs: ["core"] },
  { id: "flights", packages: ["@tavi/plugin-flights"], needs: ["core", "mcp"], plugins: ["tavi.flights"] },
  { id: "telegram", packages: ["@tavi/plugin-telegram", "@tavi/channel-kit"], needs: ["core"] },
  { id: "gmail", packages: ["@tavi/plugin-gmail", "@tavi/channel-kit"], needs: ["core"] },
  { id: "elsewhere", packages: ["@tavi/plugin-elsewhere"], needs: ["core"], platforms: ["no-such-platform"] },
];

/** A release folder: a tarball per package, packs.json and SHA256SUMS as `packRelease` writes them. */
function release(options: { version?: string; edit?: (manifest: PackManifest) => void; tamper?: string } = {}): string {
  const folder = dirs.create("tavi-packs-release-");
  const file = (name: string) => `${name.replace("@", "").replace("/", "-")}-${VERSION}.tgz`;
  const manifest: PackManifest = {
    schema: 1,
    version: options.version ?? VERSION,
    node: ">=24.15.0",
    generatedAt: "2026-12-05T00:00:00.000Z",
    profiles: { device: ["core"], full: PACKS.map((pack) => pack.id) },
    packs: PACKS.map((pack) => ({
      id: pack.id,
      title: `The ${pack.id} pack`,
      kind: pack.id === "core" ? "core" : "plugin",
      plugins: [...(pack.plugins ?? [])],
      packages: (pack.packages ?? []).map((name) => {
        writeFileSync(join(folder, file(name)), `tarball of ${name}`);
        return { name, version: VERSION, file: file(name), sha256: sha256(`tarball of ${name}`), bytes: 10, unpackedBytes: 20 };
      }),
      external: (pack.external ?? []).map((entry) => ({ ...entry, installedBytes: 5 })),
      needs: [...(pack.needs ?? [])],
      uses: [],
      platforms: pack.platforms === undefined ? null : [...pack.platforms],
      installedBytes: 20,
      cost: [],
    })),
  };
  options.edit?.(manifest);
  writeFileSync(join(folder, "packs.json"), JSON.stringify(manifest));
  if (options.tamper !== undefined) writeFileSync(join(folder, options.tamper), "not what was packed");
  const sums = readdirSync(folder)
    .filter((name) => name !== "SHA256SUMS")
    .sort()
    .map((name) => `${sha256(readFileSync(join(folder, name)))}  ${name}\n`)
    .join("");
  writeFileSync(join(folder, "SHA256SUMS"), sums);
  return folder;
}

/** The embedded manifest: the release's, without files and digests. */
function embedded(folder: string): EmbeddedPackManifest {
  const manifest = JSON.parse(readFileSync(join(folder, "packs.json"), "utf8")) as PackManifest;
  return {
    ...manifest,
    packs: manifest.packs.map((pack) => ({ ...pack, packages: pack.packages.map(({ file: _file, sha256: _sha, ...rest }) => rest) })),
  };
}

/** A home with an installed app holding `packs`, as the installer leaves it. */
function home(
  packs: readonly string[] = ["core"],
  releaseBase = "",
): { home: string; installation: Extract<Installation, { kind: "managed" }> } {
  const root = dirs.create("tavi-packs-home-");
  const app = join(root, "app");
  mkdirSync(join(app, "node_modules", "@tavi", "cli"), { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "tavi-app", private: true, dependencies: {} }));
  writeFileSync(join(app, "node_modules", "@tavi", "cli", "package.json"), JSON.stringify({ name: "@tavi/cli", version: VERSION }));
  const marker: InstallMarker = { schema: 1, version: VERSION, releaseBase, packs: [...packs] };
  writeFileSync(join(app, INSTALL_MARKER), JSON.stringify(marker));
  return { home: root, installation: { kind: "managed", home: root, app, marker, cliPackage: join(app, "node_modules", "@tavi", "cli") } };
}

const markerOf = (tree: string): InstallMarker => JSON.parse(readFileSync(join(tree, INSTALL_MARKER), "utf8")) as InstallMarker;

/** Fakes for npm, node, the owners and the network, and what they were asked. */
function fakes(
  folder: string,
  options: {
    npmFails?: boolean;
    npmInstallsNothing?: boolean;
    checkFails?: boolean;
    /** The owners each look finds: a list for every look, or one list per look in turn. */
    owners?: readonly OwnerProcess[] | readonly (readonly OwnerProcess[])[];
    /** Owners run by another user, which may not be stopped from here. */
    denied?: readonly number[];
    skipChromium?: boolean;
    failRenameAt?: number;
    platform?: NodeJS.Platform;
    /** The flush in place of the recording one. */
    sync?: PackDeps["sync"];
  } = {},
) {
  const npmCalls: { args: readonly string[]; cwd: string; offline: boolean }[] = [];
  const stopped: number[] = [];
  const lines: string[] = [];
  const fetched: string[] = [];
  // Which package each cached tarball is, by its digest.
  const byDigest = new Map<string, string>();
  for (const pack of (JSON.parse(readFileSync(join(folder, "packs.json"), "utf8")) as PackManifest).packs)
    for (const entry of pack.packages) byDigest.set(entry.sha256, entry.name);
  let renames = 0;
  let looks = 0;
  // What happened, in order: each sync and each rename.
  const steps: string[] = [];
  // The trees each sync was asked to flush, and whether each held its marker then.
  const synced: { trees: readonly string[]; marked: readonly boolean[] }[] = [];
  const ownersAt = (look: number): readonly OwnerProcess[] => {
    const owners = options.owners ?? [];
    if (owners.length > 0 && Array.isArray(owners[0])) {
      const turns = owners as readonly (readonly OwnerProcess[])[];
      return turns[Math.min(look, turns.length - 1)] ?? [];
    }
    return owners as readonly OwnerProcess[];
  };
  const deps: PackDeps = {
    platform: options.platform ?? "linux",
    fetch: async (url) => {
      fetched.push(url);
      throw new Error("no network in this test");
    },
    npm: async (args, cwd, offline) => {
      npmCalls.push({ args, cwd, offline });
      if (options.npmFails) return { code: 1, output: "npm ERR! could not resolve" };
      if (options.npmInstallsNothing) return { code: 0, output: "" };
      // As npm does: each package into node_modules, and into package.json's dependencies (a tarball by its path).
      const manifestPath = join(cwd, "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { dependencies: Record<string, string> };
      const specs =
        args[0] === "install"
          ? args.slice(1).flatMap((arg): [string, string][] => {
              if (arg.endsWith(".tgz")) return [[byDigest.get(arg.slice(-68, -4)) ?? arg, `file:${relative(cwd, arg)}`]];
              if (arg.startsWith("-")) return [];
              return [[arg.slice(0, arg.lastIndexOf("@")), arg.slice(arg.lastIndexOf("@") + 1)]];
            })
          : [];
      for (const [name, spec] of specs) {
        mkdirSync(join(cwd, "node_modules", ...name.split("/")), { recursive: true });
        writeFileSync(join(cwd, "node_modules", ...name.split("/"), "package.json"), JSON.stringify({ name }));
        manifest.dependencies[name] = spec;
      }
      if (args[0] === "uninstall")
        for (const name of args.slice(1).filter((arg) => !arg.startsWith("-"))) {
          rmSync(join(cwd, "node_modules", ...name.split("/")), { recursive: true, force: true });
          delete manifest.dependencies[name];
        }
      writeFileSync(manifestPath, JSON.stringify(manifest));
      return { code: 0, output: "" };
    },
    node: async () => (options.checkFails ? { code: 1, output: "Error: Cannot find module" } : { code: 0, output: `tavi ${VERSION}` }),
    owners: async () => ownersAt(looks++),
    mayStop: (pid) => !(options.denied ?? []).includes(pid),
    sync: async (trees) => {
      steps.push("sync");
      synced.push({ trees, marked: trees.map((tree) => existsSync(join(tree, INSTALL_MARKER))) });
      await options.sync?.(trees);
    },
    stop: async (pid) => {
      stopped.push(pid);
      return true;
    },
    say: (line) => lines.push(line),
    rename: async (from, to) => {
      renames += 1;
      steps.push(`rename ${relative(join(from, ".."), from)}`);
      if (renames === options.failRenameAt) throw new Error("the computer lost power");
      await rename(from, to);
    },
    skipChromium: options.skipChromium ?? true,
  };
  return { deps, npmCalls, stopped, lines, fetched, steps, synced };
}

const install = (target: string, extra: Partial<Extract<PackRequest, { action: "install" }>> = {}): PackRequest => ({
  action: "install",
  target,
  offline: false,
  restart: false,
  ...extra,
});
const remove = (target: string, extra: Partial<Extract<PackRequest, { action: "remove" }>> = {}): PackRequest => ({
  action: "remove",
  target,
  offline: false,
  restart: false,
  ...extra,
});

/** Expects `promise` to fail with a PackError of `exit` whose message contains `text`. */
async function refused(promise: Promise<unknown>, exit: PackError["exit"], text: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(PackError);
  expect((error as PackError).exit).toBe(exit);
  expect((error as PackError).message).toContain(text);
}

/** The app is as it was before a failed change: its marker unchanged, and no `app.new` left. */
function untouched(root: string, packs: readonly string[] = ["core"]): void {
  expect(markerOf(join(root, "app")).packs).toEqual(packs);
  expect(existsSync(join(root, "app.new"))).toBe(false);
}

describe("installing a pack", () => {
  it("installs it with every pack it needs, from the cache, and keeps the install before", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const { deps, npmCalls } = fakes(folder);
    const context = { cliVersion: VERSION, embedded: embedded(folder) };
    const outcome = await changePacks(installation, install("ocr", { from: folder }), context, deps);
    expect(outcome).toEqual({ packs: ["core", "pdf", "ocr"], changed: true });
    expect(markerOf(join(root, "app"))).toEqual({ schema: 1, version: VERSION, releaseBase: folder, packs: ["core", "pdf", "ocr"] });
    // The install before is kept for --rollback; app.new is gone.
    expect(markerOf(join(root, "app.old")).packs).toEqual(["core"]);
    expect(existsSync(join(root, "app.new"))).toBe(false);
    for (const name of ["@tavi/plugin-pdf", "@tavi/pdf-ocr"])
      expect(existsSync(join(root, "app", "node_modules", ...name.split("/"), "package.json"))).toBe(true);
    // npm ran once, in app.new, with no install script, on the cached tarballs.
    expect(npmCalls).toHaveLength(1);
    const [call] = npmCalls;
    expect(call?.cwd).toBe(join(root, "app.new"));
    expect(call?.args.slice(0, 5)).toEqual(["install", "--no-audit", "--no-fund", "--loglevel=error", "--ignore-scripts"]);
    expect(call?.args.filter((arg) => arg.endsWith(".tgz")).every((arg) => arg.startsWith(join(root, "cache")))).toBe(true);
    expect(readdirSync(join(root, "cache")).filter((name) => name.endsWith(".tgz"))).toHaveLength(2);
    // Again: nothing to do, and no swap.
    const again = await changePacks(installation, install("pdf", { from: folder }), context, fakes(folder).deps);
    expect(again.changed).toBe(false);
  });

  it("takes a built-in plugin id for its pack, and a third-party package at its range", async () => {
    const folder = release();
    const { installation } = home();
    const { deps, npmCalls, lines } = fakes(folder);
    const outcome = await changePacks(
      installation,
      install("tavi.flights", { from: folder }),
      { cliVersion: VERSION, embedded: undefined },
      deps,
    );
    expect(outcome.packs).toEqual(["core", "mcp", "flights"]);
    expect(lines.join("\n")).toContain("tavi.flights comes with the flights pack.");
    expect(npmCalls[0]?.args).toContain("ajv@^8.0.0");
  });

  it("refuses an id that is no pack or built-in plugin, naming `tavi plugins available`", async () => {
    const folder = release();
    const { home: root, installation } = home();
    await refused(
      changePacks(installation, install("pdff", { from: folder }), { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps),
      "usage",
      "`tavi plugins available` lists the packs",
    );
    untouched(root);
  });

  it("refuses a release of another version", async () => {
    const folder = release({ version: "9.9.9" });
    const { home: root, installation } = home();
    await refused(
      changePacks(installation, install("pdf", { from: folder }), { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps),
      "usage",
      "is Tavi 9.9.9, and this Tavi is 1.2.3",
    );
    untouched(root);
  });

  it("refuses a pack that does not run here", async () => {
    const folder = release();
    const { installation } = home();
    await refused(
      changePacks(installation, install("elsewhere", { from: folder }), { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps),
      "unavailable",
      "runs only on no-such-platform",
    );
  });

  it("says how to repair an install whose marker cannot be read: the installer with the packs named (SER8 INST-5)", () => {
    const { installation } = home();
    writeFileSync(join(installation.app, INSTALL_MARKER), "{not json");
    let failure: unknown;
    try {
      locateInstallation(installation.cliPackage);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(PackError);
    expect((failure as PackError).exit).toBe("failed");
    expect((failure as PackError).message).toContain("could not be read. Repair the install by running Tavi's installer again");
    expect((failure as PackError).message).toContain("TAVI_PACKS=<pack,…>");
    expect((failure as PackError).message).toContain("TAVI_INSTALL_PROFILE=full");
  });

  it("installs again a pack the marker names whose package was deleted by hand (SER8 INST-10)", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const context = { cliVersion: VERSION, embedded: embedded(folder) };
    await changePacks(installation, install("pdf", { from: folder }), context, fakes(folder).deps);
    rmSync(join(root, "app", "node_modules", "@tavi", "plugin-pdf"), { recursive: true, force: true });
    const repair = fakes(folder);
    const outcome = await changePacks(installation, install("tavi.pdf", { from: folder }), context, repair.deps);
    expect(outcome).toEqual({ packs: ["core", "pdf"], changed: true });
    expect(repair.lines.join("\n")).toContain("Files of pdf are missing from the install; installing them again.");
    expect(repair.lines.join("\n")).not.toContain("Already installed");
    expect(existsSync(join(root, "app", "node_modules", "@tavi", "plugin-pdf", "package.json"))).toBe(true);
  });

  it("leaves out the binaries for other platforms before it writes the marker", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const modules = join(root, "app", "node_modules");
    mkdirSync(join(modules, "@microsoft", "mxc-sdk", "bin"), { recursive: true });
    for (const build of ["linux-x64", "darwin-arm64", "win32-x64"])
      mkdirSync(join(modules, "node-pty", "prebuilds", build), { recursive: true });
    await changePacks(installation, install("pdf", { from: folder }), { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps);
    expect(existsSync(join(modules, "@microsoft", "mxc-sdk", "bin"))).toBe(false);
    expect(existsSync(join(modules, "@microsoft", "mxc-sdk"))).toBe(true);
    expect(readdirSync(join(modules, "node-pty", "prebuilds"))).toEqual(["linux-x64"]);
  });

  it("refuses a tarball or a packs.json that does not match its digest, installing nothing", async () => {
    const { home: root, installation } = home();
    const tarball = release({ tamper: "tavi-plugin-pdf-1.2.3.tgz" });
    // SHA256SUMS lists the tampered file as it is, so it is packs.json's digest that tells.
    await refused(
      changePacks(installation, install("pdf", { from: tarball }), { cliVersion: VERSION, embedded: undefined }, fakes(tarball).deps),
      "failed",
      "disagree about tavi-plugin-pdf-1.2.3.tgz",
    );
    untouched(root);
    const manifest = release();
    writeFileSync(join(manifest, "packs.json"), readFileSync(join(manifest, "packs.json"), "utf8").replace("The pdf pack", "Another"));
    await refused(
      changePacks(installation, install("pdf", { from: manifest }), { cliVersion: VERSION, embedded: undefined }, fakes(manifest).deps),
      "failed",
      "packs.json does not match SHA256SUMS",
    );
    untouched(root);
    // A file that does not match the digest both agree on.
    const swapped = release();
    writeFileSync(join(swapped, "tavi-plugin-pdf-1.2.3.tgz"), "swapped after the sums were written");
    await refused(
      changePacks(installation, install("pdf", { from: swapped }), { cliVersion: VERSION, embedded: undefined }, fakes(swapped).deps),
      "failed",
      "does not match its SHA-256",
    );
    untouched(root);
  });

  it("refuses a packs.json that names a file outside the release or an odd range", async () => {
    const { home: root, installation } = home();
    const outside = release({
      edit: (manifest) => {
        const pdf = manifest.packs.find((pack) => pack.id === "pdf");
        if (pdf?.packages[0] !== undefined) pdf.packages[0] = { ...pdf.packages[0], file: "-rf.tgz" };
      },
    });
    await refused(
      changePacks(installation, install("pdf", { from: outside }), { cliVersion: VERSION, embedded: undefined }, fakes(outside).deps),
      "failed",
      "names an unexpected file: -rf.tgz",
    );
    const range = release({
      edit: (manifest) => {
        const mcp = manifest.packs.find((pack) => pack.id === "mcp");
        if (mcp !== undefined) mcp.external = [{ name: "ajv", range: "--registry=http://evil", installedBytes: 1 }];
      },
    });
    await refused(
      changePacks(installation, install("mcp", { from: range }), { cliVersion: VERSION, embedded: undefined }, fakes(range).deps),
      "failed",
      "unexpected range for ajv",
    );
    untouched(root);
  });

  it("leaves the app untouched and removes app.new when npm fails, with npm's words", async () => {
    const folder = release();
    const { home: root, installation } = home();
    await refused(
      changePacks(
        installation,
        install("pdf", { from: folder }),
        { cliVersion: VERSION, embedded: undefined },
        fakes(folder, { npmFails: true }).deps,
      ),
      "failed",
      "npm install failed; the Tavi installed before is unchanged.\nnpm ERR! could not resolve",
    );
    untouched(root);
    expect(existsSync(join(root, "app.old"))).toBe(false);
  });

  it("leaves the app untouched when the new install does not run, or lacks a package it should have", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const context = { cliVersion: VERSION, embedded: undefined };
    await refused(
      changePacks(installation, install("pdf", { from: folder }), context, fakes(folder, { checkFails: true }).deps),
      "failed",
      "The new install does not run (Error: Cannot find module)",
    );
    untouched(root);
    await refused(
      changePacks(installation, install("pdf", { from: folder }), context, fakes(folder, { npmInstallsNothing: true }).deps),
      "failed",
      "@tavi/plugin-pdf is not there after npm install",
    );
    untouched(root);
  });

  it("offline: reads the release folder and the cache only, never the network", async () => {
    const folder = release();
    const { home: root, installation } = home(["core"], "https://example.invalid/releases/download/v1.2.3");
    const context = { cliVersion: VERSION, embedded: undefined };
    // Nothing fetched before: the release's packs.json cannot be read offline.
    const first = fakes(folder);
    await refused(
      changePacks(installation, install("pdf", { offline: true }), context, first.deps),
      "unavailable",
      "--from with the release folder",
    );
    expect(first.fetched).toEqual([]);
    await refused(
      changePacks(installation, install("pdf", { offline: true, from: "https://example.invalid/r" }), context, first.deps),
      "usage",
      "--offline reads a release folder or the cache",
    );
    // From the folder, npm is told to stay offline too.
    const second = fakes(folder);
    await changePacks(installation, install("pdf", { offline: true, from: folder }), context, second.deps);
    expect(second.npmCalls[0]?.args).toContain("--offline");
    expect(second.npmCalls[0]?.offline).toBe(true);
    expect(markerOf(join(root, "app")).packs).toEqual(["core", "pdf"]);
    // A third-party package npm's cache does not have: named.
    await refused(
      changePacks(installation, install("mcp", { offline: true, from: folder }), context, fakes(folder, { npmFails: true }).deps),
      "failed",
      "npm could not install ajv@^8.0.0 offline",
    );
  });

  it("reads the marker's release, or this version's on GitHub when the marker's is `latest`", () => {
    const marker = (releaseBase: string): InstallMarker => ({ schema: 1, version: VERSION, releaseBase, packs: ["core"] });
    expect(releaseBaseFor(marker("/srv/release/"), VERSION, undefined)).toBe("/srv/release");
    expect(releaseBaseFor(marker("https://github.com/atanasster/tavi/releases/latest/download"), VERSION, undefined)).toBe(
      "https://github.com/atanasster/tavi/releases/download/v1.2.3",
    );
    expect(releaseBaseFor(marker(""), VERSION, "/given")).toBe("/given");
  });

  it("waits for no other install: one into the same home is refused", async () => {
    const folder = release();
    const { home: root, installation } = home();
    mkdirSync(join(root, ".install.lock"));
    await refused(
      changePacks(installation, install("pdf", { from: folder }), { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps),
      "unavailable",
      "Another install into",
    );
    untouched(root);
  });

  it("takes over a lock whose install stopped, and keeps to a live one or one that names no process", async () => {
    const root = dirs.create("tavi-packs-lock-");
    const lock = join(root, ".install.lock");
    const lines: string[] = [];
    // No pid: taken as live.
    mkdirSync(lock);
    await refused(
      takeInstallLock(
        root,
        (line) => lines.push(line),
        () => false,
      ),
      "unavailable",
      "Another install into",
    );
    // A pid that is gone: said, and taken.
    writeFileSync(join(lock, "pid"), "424242");
    await takeInstallLock(
      root,
      (line) => lines.push(line),
      () => false,
    );
    expect(lines).toEqual(["An install that stopped left its lock; taking it over."]);
    expect(readFileSync(join(lock, "pid"), "utf8")).toBe(String(process.pid));
    expect(readdirSync(root).filter((name) => name.includes(".stale-"))).toEqual([]);
    // Another run took the stale lock over between this one's look and its move: its lock is put back, not removed.
    writeFileSync(join(lock, "pid"), "424242");
    await refused(
      takeInstallLock(
        root,
        () => undefined,
        () => {
          writeFileSync(join(lock, "pid"), "515151");
          return false;
        },
      ),
      "unavailable",
      "Another install into",
    );
    expect(readFileSync(join(lock, "pid"), "utf8")).toBe("515151");
    expect(readdirSync(root).filter((name) => name.includes(".stale-"))).toEqual([]);
    // A pid that is running: refused.
    writeFileSync(join(lock, "pid"), "424242");
    await refused(
      takeInstallLock(
        root,
        () => undefined,
        () => true,
      ),
      "unavailable",
      "Another install into",
    );
    // Only ESRCH says a process is gone.
    const failing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    expect(processAlive(1, failing("ESRCH"))).toBe(false);
    expect(processAlive(1, failing("EPERM"))).toBe(true);
    expect(processAlive(1, () => true)).toBe(true);
  });
});

describe("leaving out other platforms' binaries", () => {
  it("removes mxc-sdk's bin off Windows and node-pty's prebuilds for other platforms, nothing else", async () => {
    const tree = dirs.create("tavi-packs-prune-");
    const modules = join(tree, "node_modules");
    const nested = join(modules, "@anthropic-ai", "sandbox-runtime", "node_modules");
    for (const base of [modules, nested]) {
      mkdirSync(join(base, "@microsoft", "mxc-sdk", "bin"), { recursive: true });
      writeFileSync(join(base, "@microsoft", "mxc-sdk", "package.json"), "{}");
    }
    for (const build of ["linux-x64", "linux-arm64", "darwin-arm64", "win32-x64"])
      mkdirSync(join(modules, "node-pty", "prebuilds", build), { recursive: true });
    mkdirSync(join(modules, "other", "bin"), { recursive: true });
    await pruneForeignBinaries(tree, "linux");
    for (const base of [modules, nested]) {
      expect(existsSync(join(base, "@microsoft", "mxc-sdk", "bin"))).toBe(false);
      expect(existsSync(join(base, "@microsoft", "mxc-sdk", "package.json"))).toBe(true);
    }
    expect(readdirSync(join(modules, "node-pty", "prebuilds")).sort()).toEqual(["linux-arm64", "linux-x64"]);
    expect(existsSync(join(modules, "other", "bin"))).toBe(true);

    const windows = dirs.create("tavi-packs-prune-");
    mkdirSync(join(windows, "node_modules", "@microsoft", "mxc-sdk", "bin"), { recursive: true });
    mkdirSync(join(windows, "node_modules", "node-pty", "prebuilds", "darwin-x64"), { recursive: true });
    await pruneForeignBinaries(windows, "win32");
    expect(existsSync(join(windows, "node_modules", "@microsoft", "mxc-sdk", "bin"))).toBe(true);
    expect(readdirSync(join(windows, "node_modules", "node-pty", "prebuilds"))).toEqual([]);
  });
});

describe("flushing a changed install to disk", () => {
  it("flushes app.new, its marker written, before the renames, and the two trees a rollback swaps", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const context = { cliVersion: VERSION, embedded: embedded(folder) };
    const added = fakes(folder);
    await changePacks(installation, install("pdf", { from: folder }), context, added.deps);
    expect(added.steps).toEqual(["sync", "rename app", "rename app.new"]);
    expect(added.synced).toEqual([{ trees: [join(root, "app.new")], marked: [true] }]);
    const rolled = fakes(folder);
    await changePacks(installation, { action: "rollback", restart: false }, context, rolled.deps);
    expect(rolled.steps[0]).toBe("sync");
    expect(rolled.synced).toEqual([{ trees: [join(root, "app"), join(root, "app.old")], marked: [true, true] }]);
  });

  it("flushes each file, then the folders deepest first, then the tree and the folder holding it", async () => {
    const parent = dirs.create("tavi-packs-flush-");
    const tree = join(parent, "app.new");
    mkdirSync(join(tree, "node_modules", "a"), { recursive: true });
    writeFileSync(join(tree, "package.json"), "{}");
    writeFileSync(join(tree, "node_modules", "a", "index.js"), "");
    const flushed: string[] = [];
    await fsyncTrees([tree], async (path, folder) => {
      flushed.push(`${folder ? "folder" : "file"} ${relative(parent, path) || "."}`);
    });
    expect(flushed.slice(0, 2).sort()).toEqual([
      `file ${join("app.new", "node_modules", "a", "index.js")}`,
      `file ${join("app.new", "package.json")}`,
    ]);
    expect(flushed.slice(2)).toEqual([
      `folder ${join("app.new", "node_modules", "a")}`,
      `folder ${join("app.new", "node_modules")}`,
      "folder app.new",
      "folder .",
    ]);
    // The real fsync, on this filesystem.
    await fsyncTrees([tree]);
  });

  it("on Windows skips folders and passes over a file it may not open for writing, silently (SER8 INST-13)", async () => {
    const parent = dirs.create("tavi-packs-flush-");
    const file = join(parent, "read-only.js");
    writeFileSync(file, "");
    // A folder is never opened there: one that does not exist is no error.
    await fsyncPath(join(parent, "no-such-folder"), true, "win32");
    await fsyncPath(file, false, "win32");
    chmodSync(file, 0o444);
    try {
      if (process.getuid?.() !== 0) {
        await fsyncPath(file, false, "win32");
        // Elsewhere a file is opened read-only, which it may be.
        await fsyncPath(file, false, "linux");
      }
      const warnings: string[] = [];
      await flushWithin([parent], { warn: (line) => warnings.push(line), fsync: (path, folder) => fsyncPath(path, folder, "win32") });
      expect(warnings).toEqual([]);
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it("goes on with a warning when the flush outlasts its deadline or fails, and the change completes", async () => {
    const warnings: string[] = [];
    const parent = dirs.create("tavi-packs-flush-");
    await flushWithin([parent], { warn: (line) => warnings.push(line), deadlineMs: 20, fsync: () => new Promise(() => {}) });
    expect(warnings).toEqual(["Writing the changed install to disk has taken over 1 s; going on without waiting for it."]);
    await flushWithin([parent], {
      warn: (line) => warnings.push(line),
      fsync: async () => {
        throw new Error("EIO: i/o error");
      },
    });
    expect(warnings[1]).toBe("The changed install could not be flushed to disk (EIO: i/o error); going on.");

    // A flush that never finishes does not hold the swap.
    const folder = release();
    const { home: root, installation } = home();
    const lines: string[] = [];
    const hanging = fakes(folder, {
      sync: (trees) => flushWithin(trees, { warn: (line) => lines.push(line), deadlineMs: 20, fsync: () => new Promise(() => {}) }),
    });
    const outcome = await changePacks(
      installation,
      install("pdf", { from: folder }),
      { cliVersion: VERSION, embedded: undefined },
      hanging.deps,
    );
    expect(outcome.changed).toBe(true);
    expect(lines.join("\n")).toContain("going on without waiting for it");
    expect(markerOf(join(root, "app")).packs).toEqual(["core", "pdf"]);
    expect(existsSync(join(root, "app.new"))).toBe(false);
  });
});

describe("a run stopped between its renames", () => {
  it("is finished by the next when the new tree was complete, and the tree before is back otherwise", async () => {
    const folder = release();
    const { home: root, installation } = home();
    // The second rename (app.new → app) never happens: no app.
    await expect(
      changePacks(
        installation,
        install("pdf", { from: folder }),
        { cliVersion: VERSION, embedded: undefined },
        fakes(folder, { failRenameAt: 2 }).deps,
      ),
    ).rejects.toThrow("the computer lost power");
    expect(existsSync(join(root, "app"))).toBe(false);
    const { deps, lines } = fakes(folder);
    await recoverSwap(root, deps);
    expect(lines).toEqual(["Finishing an install that stopped while swapping in the new one."]);
    expect(markerOf(join(root, "app")).packs).toEqual(["core", "pdf"]);

    // A new tree with no marker was not complete: the one before comes back.
    const second = home();
    await rename(join(second.home, "app"), join(second.home, "app.old"));
    mkdirSync(join(second.home, "app.new"));
    const undo = fakes(folder);
    await recoverSwap(second.home, undo.deps);
    expect(undo.lines).toEqual(["An install stopped while swapping in the new one: the one before it is back."]);
    untouched(second.home);
  });
});

describe("removing a pack", () => {
  it("refuses core and a pack another installed pack needs, naming it", async () => {
    const folder = release();
    const { home: root, installation } = home(["core", "pdf", "ocr"]);
    const context = { cliVersion: VERSION, embedded: embedded(folder) };
    await refused(changePacks(installation, remove("core"), context, fakes(folder).deps), "usage", "The core pack is Tavi itself");
    await refused(
      changePacks(installation, remove("tavi.pdf"), context, fakes(folder).deps),
      "usage",
      "The pdf pack cannot be removed: ocr needs it",
    );
    await refused(
      changePacks(installation, remove("nothing"), context, fakes(folder).deps),
      "usage",
      "No pack or built-in plugin is called nothing",
    );
    untouched(root, ["core", "pdf", "ocr"]);
  });

  it("uninstalls its packages, keeping one another installed pack shares, and rolls back once", async () => {
    const folder = release();
    const { home: root, installation } = home(["core", "telegram", "gmail"]);
    const context = { cliVersion: VERSION, embedded: embedded(folder) };
    const { deps, npmCalls } = fakes(folder);
    const outcome = await changePacks(installation, remove("telegram"), context, deps);
    expect(outcome.packs).toEqual(["core", "gmail"]);
    expect(npmCalls[0]?.args).toEqual([
      "uninstall",
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      "--ignore-scripts",
      "@tavi/plugin-telegram",
    ]);
    expect(markerOf(join(root, "app")).packs).toEqual(["core", "gmail"]);
    expect(markerOf(join(root, "app.old")).packs).toEqual(["core", "telegram", "gmail"]);

    const rolled = fakes(folder);
    expect((await changePacks(installation, { action: "rollback", restart: false }, context, rolled.deps)).packs).toEqual([
      "core",
      "telegram",
      "gmail",
    ]);
    expect(markerOf(join(root, "app")).packs).toEqual(["core", "telegram", "gmail"]);
    expect(markerOf(join(root, "app.old")).packs).toEqual(["core", "gmail"]);
    expect(existsSync(join(root, "app.new"))).toBe(false);
    // Not installed: nothing to do.
    expect((await changePacks(installation, remove("pdf"), context, fakes(folder).deps)).changed).toBe(false);
  });

  it("goes back to an install from before packs, which wrote no marker", async () => {
    const folder = release();
    const { home: root, installation } = home(["core", "pdf"]);
    // 0.5.0's tree: its CLI, no marker.
    const old = join(root, "app.old");
    mkdirSync(join(old, "node_modules", "@tavi", "cli"), { recursive: true });
    writeFileSync(join(old, "node_modules", "@tavi", "cli", "package.json"), JSON.stringify({ name: "@tavi/cli", version: "0.5.0" }));
    const rolled = fakes(folder);
    const said: string[] = [];
    const outcome = await changePacks(
      installation,
      { action: "rollback", restart: false },
      { cliVersion: VERSION, embedded: undefined },
      { ...rolled.deps, say: (line: string) => void said.push(line) },
    );
    expect(outcome).toEqual({ packs: [], changed: true, beforePacks: true });
    expect(existsSync(join(root, "app", INSTALL_MARKER))).toBe(false);
    expect(markerOf(join(root, "app.old")).packs).toEqual(["core", "pdf"]);
    expect(said.join("\n")).toContain("from before packs");
  });

  it("says app.old is there but incomplete, rather than missing", async () => {
    const folder = release();
    const { home: root, installation } = home();
    mkdirSync(join(root, "app.old"));
    await refused(
      changePacks(installation, { action: "rollback", restart: false }, { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps),
      "usage",
      "holds no complete install",
    );
  });

  it("has nothing to roll back to without app.old", async () => {
    const folder = release();
    const { installation } = home();
    await refused(
      changePacks(installation, { action: "rollback", restart: false }, { cliVersion: VERSION, embedded: undefined }, fakes(folder).deps),
      "usage",
      "There is no install to go back to",
    );
  });
});

describe("an owner running from the install", () => {
  it("refuses, and with --restart stops a service-managed one after the swap but refuses one in a terminal", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const context = { cliVersion: VERSION, embedded: undefined };
    const managed = { pid: 4242, serviceManaged: true };
    await refused(
      changePacks(installation, install("pdf", { from: folder }), context, fakes(folder, { owners: [managed] }).deps),
      "owned",
      "`tavi serve` is running from this install (pid 4242)",
    );
    untouched(root);
    await refused(
      changePacks(
        installation,
        install("pdf", { from: folder, restart: true }),
        context,
        fakes(folder, { owners: [{ pid: 7, serviceManaged: false }] }).deps,
      ),
      "owned",
      "`tavi serve` (pid 7) is not run by a service manager",
    );
    untouched(root);
    const restart = fakes(folder, { owners: [managed] });
    await changePacks(installation, install("pdf", { from: folder, restart: true }), context, restart.deps);
    expect(restart.stopped).toEqual([4242]);
    expect(restart.lines.at(-1)).toContain("its service manager starts it again from the new install");
    expect(markerOf(join(root, "app")).packs).toEqual(["core", "pdf"]);
  });
});

describe("finding the owners and stopping them", () => {
  const ROOT = "/home/pi/my tavi/app";
  const files = new Map([
    [`${ROOT}/node_modules/@tavi/cli/dist/bin.js`, `${ROOT}/node_modules/@tavi/cli/dist/bin.js`],
    ["/home/pi/.local/bin/tavi", `${ROOT}/node_modules/@tavi/cli/dist/bin.js`],
    ["/srv/other/bin.js", "/srv/other/bin.js"],
  ]);
  const lookup = { realpath: (path: string) => files.get(path), cwdOf: (pid: number) => (pid === 30 ? ROOT : undefined), self: 1 };

  it("matches a path with spaces, a link into the app, and a relative path from the process's directory", () => {
    const listing = [
      `   10 node ${ROOT}/node_modules/@tavi/cli/dist/bin.js serve --port 8080`,
      "   20 node /home/pi/.local/bin/tavi serve",
      "   30 node node_modules/@tavi/cli/dist/bin.js serve",
      "   40 node /srv/other/bin.js serve",
      `   50 node ${ROOT}/node_modules/@tavi/cli/dist/bin.js status`,
      `   60 serve node ${ROOT}/node_modules/@tavi/cli/dist/bin.js`,
      `    1 node ${ROOT}/node_modules/@tavi/cli/dist/bin.js serve`,
      "garbage",
    ].join("\n");
    expect(ownersInListing(listing, ROOT, lookup)).toEqual([10, 20, 30]);
  });

  it("refuses when ps cannot list the processes, rather than see no owner", async () => {
    await refused(
      servingFrom(dirs.create("tavi-packs-app-"), async () => ({ code: 1, output: "ps: unknown option -- x" })),
      "owned",
      "ps: unknown option",
    );
    expect(await servingFrom(dirs.create("tavi-packs-app-"), async () => ({ code: 0, output: "" }))).toEqual([]);
  });

  it("counts as service-managed only a process with TAVI_SERVICE=1, not an orphan pid 1 adopted", () => {
    expect(isServiceManaged("PATH=/usr/bin\0TAVI_SERVICE=1\0HOME=/home/pi\0")).toBe(true);
    expect(isServiceManaged("node /x/bin.js serve PATH=/usr/bin TAVI_SERVICE=1 HOME=/Users/pi")).toBe(true);
    // A `nohup tavi serve &` whose terminal closed: its parent is pid 1, and nothing starts it again.
    expect(isServiceManaged("node /x/bin.js serve PATH=/usr/bin HOME=/Users/pi")).toBe(false);
    expect(isServiceManaged("TAVI_SERVICE=10\0")).toBe(false);
    expect(isServiceManaged("")).toBe(false);
  });

  const failing = (code: string) => Object.assign(new Error(code), { code });

  it("calls a process gone only on ESRCH: EPERM is a stop that did not happen", async () => {
    const pause = async () => undefined;
    const gone: Kill = () => {
      throw failing("ESRCH");
    };
    const denied: Kill = () => {
      throw failing("EPERM");
    };
    expect(await stopProcess(1, gone, pause)).toBe(true);
    expect(await stopProcess(1, denied, pause)).toBe(false);
    let probes = 0;
    const exits: Kill = (_pid, signal) => {
      if (signal === 0 && ++probes === 2) throw failing("ESRCH");
    };
    expect(await stopProcess(1, exits, pause)).toBe(true);
    const stays: Kill = (_pid, signal) => {
      if (signal === 0) throw failing("EPERM");
    };
    expect(await stopProcess(1, stays, pause, 1000)).toBe(false);
    expect(mayStop(1, denied)).toBe(false);
    expect(mayStop(1, gone)).toBe(true);
    expect(mayStop(1, () => undefined)).toBe(true);
  });

  it("refuses --restart for an owner another user runs, before anything changes", async () => {
    const folder = release();
    const { home: root, installation } = home();
    await refused(
      changePacks(
        installation,
        install("pdf", { from: folder, restart: true }),
        { cliVersion: VERSION, embedded: undefined },
        fakes(folder, { owners: [{ pid: 9, serviceManaged: true }], denied: [9] }).deps,
      ),
      "owned",
      "`tavi serve` (pid 9) runs as another user",
    );
    untouched(root);
  });

  it("looks again just before the swap: an owner started while npm ran is refused, or restarted", async () => {
    const folder = release();
    const { home: root, installation } = home();
    const context = { cliVersion: VERSION, embedded: undefined };
    const late = { pid: 77, serviceManaged: true };
    await refused(
      changePacks(installation, install("pdf", { from: folder }), context, fakes(folder, { owners: [[], [late]] }).deps),
      "owned",
      "(pid 77)",
    );
    untouched(root);
    const restart = fakes(folder, { owners: [[], [late]] });
    await changePacks(installation, install("pdf", { from: folder, restart: true }), context, restart.deps);
    expect(restart.stopped).toEqual([77]);
    // Everything is on disk before the renames.
    expect(restart.steps).toEqual(["sync", "rename app", "rename app.new"]);
  });

  it("an interrupted run leaves no lock, and no app.new unless it was complete", () => {
    const root = dirs.create("tavi-packs-home-");
    mkdirSync(join(root, ".install.lock"));
    mkdirSync(join(root, "app.new"));
    interruptedCleanup(root);
    expect(existsSync(join(root, ".install.lock"))).toBe(false);
    expect(existsSync(join(root, "app.new"))).toBe(false);
    mkdirSync(join(root, "app.new"));
    writeFileSync(join(root, "app.new", INSTALL_MARKER), "{}");
    interruptedCleanup(root);
    expect(existsSync(join(root, "app.new", INSTALL_MARKER))).toBe(true);
  });
});

describe("the browser pack with TAVI_SKIP_CHROMIUM", () => {
  it("skips Playwright as well as Chromium, as the installer does, and says how to add them later", async () => {
    const folder = release({
      edit: (manifest) => {
        const pdf = manifest.packs.find((pack) => pack.id === "pdf");
        if (pdf !== undefined) pdf.external = [{ name: "playwright", range: "1.50.0", installedBytes: 5 }];
      },
    });
    const { installation } = home();
    const run = fakes(folder, { skipChromium: true });
    await changePacks(installation, install("pdf", { from: folder }), { cliVersion: VERSION, embedded: undefined }, run.deps);
    expect(run.npmCalls.flatMap((call) => call.args).some((arg) => arg.startsWith("playwright"))).toBe(false);
    expect(run.lines.join("\n")).toContain("Browser tools skipped (TAVI_SKIP_CHROMIUM)");
  });
});

describe("an install the installer made before its marker", () => {
  it("is told to run the installer again, not npm -g", () => {
    const root = dirs.create("tavi-packs-home-");
    const cli = join(root, "app", "node_modules", "@tavi", "cli");
    mkdirSync(cli, { recursive: true });
    const installation = locateInstallation(cli);
    expect(installation.kind).toBe("unmarked");
    const answer = unmanagedAnswer(installation, "linux", "install", undefined);
    expect(answer?.exit).toBe("usage");
    expect(answer?.message).toContain("Run Tavi's installer again");
    expect(answer?.message).not.toContain("npm install -g");
  });
});

describe("tavi plugins install|remove of a pack, where packs cannot change", () => {
  const run = async (request: PackRequest, installation: Installation, platform: NodeJS.Platform = "linux") => {
    const out = capture();
    const folder = release();
    const code = await packsCommand(request, "text", out.io, {
      installation,
      embedded: embedded(folder),
      deps: fakes(folder, { platform }).deps,
      cliVersion: VERSION,
    });
    return { code, stdout: out.stdout(), stderr: out.stderr() };
  };

  it("allows managed installs on Windows and treats source checkouts the same as POSIX", async () => {
    const { installation } = home();
    expect(unmanagedAnswer(installation, "win32", "install", undefined)).toBeUndefined();
    const source = await run(install("pdf"), { kind: "source", cliPackage: "/x" }, "win32");
    expect(source.code).toBe(EXIT.ok);
    expect(source.stdout).toContain("This is a source checkout: every pack is present.");

    // On win32, the post-install smoke check executes executable.mjs directly via node, not node_modules/.bin/tavi.
    const folder = release();
    const winFakes = fakes(folder, { platform: "win32" });
    const nodeArgs: (readonly string[])[] = [];
    const baseNode = winFakes.deps.node;
    const winDeps = {
      ...winFakes.deps,
      node: async (args: readonly string[], cwd: string) => {
        nodeArgs.push(args);
        return baseNode(args, cwd);
      },
    };
    await changePacks(installation, install("pdf", { from: folder }), { cliVersion: VERSION, embedded: undefined }, winDeps);
    expect(nodeArgs.some((args) => args[0]?.endsWith("executable.mjs") === true)).toBe(true);

    // Windows Win32_Process.CommandLine quotes paths with spaces (from tavi.cmd); ownersInListing strips them.
    const winApp = "/fake-win/Programs/tavi/app";
    const winExe = `${winApp}/node_modules/@tavi/cli/dist/executable.mjs`;
    const listing = `4242 node "${winExe}" serve --port 4312\n`;
    expect(
      ownersInListing(listing, winApp, {
        realpath: (p) => (p === winExe ? winExe : undefined),
        cwdOf: () => undefined,
        self: 1,
      }),
    ).toEqual([4242]);
  });

  it("answers in a checkout that every pack is present, and under a package manager which command to use", async () => {
    const source = await run(install("pdf"), { kind: "source", cliPackage: "/x" });
    expect(source.code).toBe(EXIT.ok);
    expect(source.stdout).toContain("This is a source checkout: every pack is present.");
    expect((await run(remove("pdf"), { kind: "source", cliPackage: "/x" })).code).toBe(EXIT.usage);
    const npm = await run(install("tavi.pdf"), { kind: "package-manager", cliPackage: "/x" });
    expect(npm.code).toBe(EXIT.usage);
    expect(npm.stderr).toContain("npm install -g @tavi/plugin-pdf");
    expect(npm.stderr).toContain("TAVI_PACKS=pdf");
  });

  it("answers JSON with ok on success as on a refusal", async () => {
    const folder = release();
    const { installation } = home();
    const out = capture();
    const code = await packsCommand(install("pdf", { from: folder }), "json", out.io, {
      installation,
      embedded: embedded(folder),
      deps: fakes(folder).deps,
      cliVersion: VERSION,
    });
    expect(code).toBe(EXIT.ok);
    expect(JSON.parse(out.stdout())).toEqual({ ok: true, packs: ["core", "pdf"], changed: true });
  });

  it("refuses an unknown id as a usage error naming `available`", async () => {
    const answer = await run(install("pdff"), { kind: "source", cliPackage: "/x" });
    expect(answer.code).toBe(EXIT.usage);
    expect(answer.stderr).toContain("`tavi plugins available` lists the packs");
  });

  it("answers from this checkout through the command line, and keeps a plugin folder's install", async () => {
    const data = dirs.create("tavi-packs-data-");
    const out = capture();
    expect(await main(["plugins", "install", "pdf", "--data-dir", data], { io: out.io })).toBe(EXIT.ok);
    expect(out.stdout()).toContain("This is a source checkout: every pack is present.");
    const flag = capture();
    expect(await main(["plugins", "install", "./no-such-folder", "--offline", "--data-dir", data], { io: flag.io })).toBe(EXIT.usage);
    expect(flag.stderr()).toContain("--offline applies to a pack");
    // A typo is refused, not answered "every pack is present".
    const typo = capture();
    expect(await main(["plugins", "install", "pdff", "--data-dir", data], { io: typo.io })).toBe(EXIT.usage);
    expect(typo.stderr()).toContain("No pack or built-in plugin is called pdff");
    // `available` lists the packed release's packs, and before one is packed says so, exiting 0 either way.
    const available = capture();
    expect(await main(["plugins", "available", "--data-dir", data], { io: available.io })).toBe(EXIT.ok);
    const packed = existsSync(join(CLI_PACKAGE, "dist", "packs.json"));
    expect(available.stdout()).toContain(packed ? "Add a pack with" : "there is no release to list packs from");
  });

  it("in a checkout not yet packed, takes the ids scripts/packs.config.json names and refuses any other", async () => {
    const answer = async (target: string) => {
      const out = capture();
      const folder = release();
      const code = await packsCommand(install(target), "text", out.io, {
        installation: { kind: "source", cliPackage: CLI_PACKAGE },
        embedded: undefined,
        deps: fakes(folder).deps,
      });
      return { code, said: `${out.stdout()}${out.stderr()}` };
    };
    expect((await answer("pdf")).code).toBe(EXIT.ok);
    expect((await answer("tavi.pdf")).code).toBe(EXIT.ok);
    const typo = await answer("pdff");
    expect(typo.code).toBe(EXIT.usage);
    expect(typo.said).toContain("No pack or built-in plugin is called pdff");
  });

  it("installs a plugin folder named like a pack as that folder", async () => {
    const data = dirs.create("tavi-packs-data-");
    const parent = dirs.create("tavi-packs-cwd-");
    mkdirSync(join(parent, "myplugin"));
    const previous = process.cwd();
    process.chdir(parent);
    try {
      const out = capture();
      await main(["plugins", "install", "myplugin", "--data-dir", data], { io: out.io });
      const said = `${out.stdout()}${out.stderr()}`;
      expect(said).not.toContain("source checkout");
      expect(said).not.toContain("No pack or built-in plugin");
    } finally {
      process.chdir(previous);
    }
  });
});

describe("tavi plugins available", () => {
  it("parses available, --from, and install --rollback", () => {
    expect(parsePlugins(["available", "--from", "/r", "--format", "json"])).toMatchObject({
      plugins: { action: "available", from: "/r", format: "json" },
    });
    expect(parsePlugins(["install", "--rollback"])).toMatchObject({ plugins: { action: "install", rollback: true } });
    expect(() => parsePlugins(["install", "--rollback", "pdf"])).toThrow("plugins install --rollback takes no positional arguments");
    expect(() => parsePlugins(["install", "--rollback", "--offline"])).toThrow("takes neither --from nor --offline");
    expect(parsePlugins(["add", "pdf", "--offline", "--restart"])).toMatchObject({
      plugins: { action: "install", path: "pdf", offline: true, restart: true },
    });
    // Two packs at once: one change at a time, said as such (SER8 INST-26).
    expect(() => parsePlugins(["install", "guard", "telegram"])).toThrow(
      "plugins install takes one pack or plugin at a time: run it once for each of guard, telegram",
    );
    expect(() => parsePlugins(["remove", "guard", "telegram"])).toThrow("plugins remove takes one pack or plugin at a time");
  });

  it("lists a pack for this platform that core brings with it as installed with core (SER8 INST-14)", () => {
    const folder = release({
      edit: (manifest) => {
        const elsewhere = manifest.packs.find((pack) => pack.id === "elsewhere");
        if (elsewhere !== undefined) elsewhere.platforms = ["win32"];
      },
    });
    const { installation } = home(["core"]);
    const present = (name: string) => name === "@tavi/cli" || name === "@tavi/plugin-elsewhere";
    const on = (platform: string, resolves = present) =>
      packListings(embedded(folder), installation, resolves, undefined, platform).find((pack) => pack.id === "elsewhere")?.installed;
    expect(on("win32")).toBe(true);
    // Not on another platform, nor when its package is not there.
    expect(on("linux")).toBe(false);
    expect(on("win32", (name) => name === "@tavi/cli")).toBe(false);
    // A pack every platform has is installed only as the marker names it.
    expect(packListings(embedded(folder), installation, () => true, undefined, "win32").find((pack) => pack.id === "pdf")?.installed).toBe(
      false,
    );
  });

  it("says a pack that downloads Chromium counts it out of its size", () => {
    const folder = release({
      edit: (manifest) => {
        const mcp = manifest.packs.find((pack) => pack.id === "mcp");
        if (mcp !== undefined) mcp.external = [{ name: "playwright", range: "1.0.0", installedBytes: 5 }];
      },
    });
    const listed = packListings(embedded(folder), home().installation, () => true, undefined, "linux");
    expect(listed.find((pack) => pack.id === "mcp")?.downloadsChromium).toBe(true);
    expect(listed.find((pack) => pack.id === "pdf")?.downloadsChromium).toBe(false);
    expect(packsText(listed)).toContain("0.0 MB on disk, plus the Chromium download (several hundred MB)");
  });

  it("lists every pack, installed by the marker, and says a cost not measured, never zero", () => {
    const folder = release({
      edit: (manifest) => {
        const pdf = manifest.packs.find((pack) => pack.id === "pdf");
        if (pdf !== undefined)
          pdf.cost = [
            {
              platform: "linux-arm64",
              machine: "docker-arm64",
              node: "24.15.0",
              measuredAt: "2026-12-01",
              method: "tier0-v1",
              heapMb: 3.5,
              rssMb: null,
              coldStartMs: 40,
              toolSchemaTokens: { full: 1200, compact: 10, voice: 0 },
            },
            // From before the machine was recorded, on a busy machine: the platform names it, marked noisy.
            {
              platform: "darwin-arm64",
              node: "24.22.3",
              measuredAt: "2026-12-02",
              method: "tier0-v2",
              noisy: true,
              heapMb: 0.1,
              rssMb: -2,
              coldStartMs: null,
              toolSchemaTokens: null,
            },
          ];
      },
    });
    const { installation } = home(["core", "pdf"]);
    const listed = packListings(
      embedded(folder),
      installation,
      (name) => name === "@tavi/cli" || name === "@tavi/plugin-pdf",
      (id) => id === "tavi.pdf",
      "linux",
    );
    expect(listed.map((pack) => [pack.id, pack.installed])).toEqual(PACKS.map((pack) => [pack.id, ["core", "pdf"].includes(pack.id)]));
    expect(listed.find((pack) => pack.id === "pdf")?.enabled).toBe(true);
    expect(listed.find((pack) => pack.id === "ocr")?.enabled).toBeNull();
    expect(listed.find((pack) => pack.id === "elsewhere")?.runsHere).toBe(false);
    const text = packsText(listed);
    expect(text).toContain("pdf: The pdf pack\n  plugin · installed · enabled · 0.0 MB on disk");
    expect(text).toContain(
      "cost on docker-arm64 (linux-arm64), measured 2026-12-01: heap +3.5 MB, memory not measured, start +40 ms, tool schemas 1200 tokens",
    );
    // A delta below zero is noise, said so, never negative memory.
    expect(text).toContain(
      "cost on darwin-arm64, measured 2026-12-02 (noisy): heap +0.1 MB, memory ≈0 (within the noise), start not measured",
    );
    // Core is always on; a pack's plugins whose settings could not be read are unknown, not "no plugins".
    expect(text).toContain("core: The core pack\n  core · installed · always on");
    expect(packsText(packListings(embedded(folder), installation, () => true, undefined, "linux"))).toContain(
      "pdf: The pdf pack\n  plugin · installed · enabled or not: unknown",
    );
    // The marker names it, but its package was deleted by hand: not installed (SER8 INST-10).
    expect(
      packListings(embedded(folder), installation, (name) => name === "@tavi/cli", undefined, "linux").find((pack) => pack.id === "pdf")
        ?.installed,
    ).toBe(false);
    expect(text).toContain("ocr: The ocr pack\n  plugin · not installed · no plugins · 0.0 MB on disk\n  needs: pdf\n  cost: not measured");
    expect(text).toContain("runs on: no-such-platform (not this computer)");
    // Not installed, a pack's plugins run nothing: their setting is what applies once it is.
    expect(text).toContain("flights: The flights pack\n  plugin · not installed · off once installed");
  });

  it("runs the npm that came with its Node.js, and has none to name where that Node.js brought none", () => {
    const root = dirs.create("tavi-packs-node-");
    const node = { darwin: join(root, "unix", "bin", "node"), win32: join(root, "windows", "node.exe") };
    expect(npmOf(node.darwin, "darwin")).toBeUndefined();
    const scripts = { darwin: join(root, "unix", "lib"), win32: join(root, "windows") };
    for (const platform of ["darwin", "win32"] as const) {
      const bin = join(scripts[platform], "node_modules", "npm", "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "npm-cli.js"), "");
      expect(npmOf(node[platform], platform)).toBe(join(bin, "npm-cli.js"));
    }
  });
});

#!/usr/bin/env node
/**
 * The capability ledger: what each optional capability of the owner costs, measured, never estimated. For each
 * non-core built-in plugin that ships in a package of its own, each add-on and each third-party extra it records
 *
 * 1. installed bytes: its tarball and unpacked size (first-party, from `npm pack --dry-run`; third-party, the
 *    installed folder), and the installed packages only it brings, from the dependency closure the release gate walks;
 * 2. the modules and bytes it adds to `tavi serve`'s load (`scripts/serve-loads.mjs` with its plugins on and off), and
 *    whether its code still loads while it is off;
 * 3. the tool-schema bytes and estimated tokens it adds to a first turn under the `full`, `compact` and `voice` tool
 *    profiles, and (6) the first-turn prompt bytes it adds beyond them (a skill list, a prompt fragment), from the
 *    profiler's stub with its plugins on and off;
 * 4. heap after two collections and RSS, and (5) the start-up delta as the median of the warm-cache runs, with it
 *    installed and not: its "off" side runs the owner with its packages marked missing
 *    (`scripts/profile/missing-packages.mjs`), as an install without its pack has them, so a capability no plugin
 *    turns off is measured too;
 * 7. per plugin worker, the cost of the worker's own copy of the worker bootstrap, since each worker is an isolate.
 *
 * Usage:
 *   node scripts/capability-ledger.mjs [--machine <label>] [--out reports/tier0/ledger-<machine>.json] [--only <id,id>]
 *     [--iterations <n>] [--skip-memory]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadState, PROFILE_METHOD } from "./profile-serve.mjs";
import { recordServeLoads, summarizeLoads } from "./serve-loads.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliDirectory = join(root, "apps", "cli");
const executable = join(cliDirectory, "dist", "executable.mjs");
const client = join(root, "packages", "client", "dist", "node.mjs");
const TOOL_PROFILES = ["full", "compact", "voice"];
const missingPackagesHook = join(root, "scripts", "profile", "missing-packages.mjs");

/**
 * The capabilities measured: the plugins that turn each on, the first-party packages it ships in, and the third-party
 * packages only it needs; `offByDefault` when its plugins are off until enabled, so its "on" runs enable them;
 * `offWith` plugins that are off on both sides of its memory runs (flight search, which needs the MCP client, beside
 * MCP's). `scripts/pack-manifest.mjs` sums them into the packs of `scripts/packs.config.json`.
 */
export const CAPABILITIES = [
  { id: "browser", plugins: ["tavi.browser"], packages: ["@tavi/plugin-browser"], external: [] },
  { id: "browser-view", plugins: ["tavi.browserview"], packages: ["@tavi/plugin-browser-view"], external: [] },
  { id: "site-skills", plugins: ["tavi.siteskills"], packages: ["@tavi/plugin-site-skills"], external: [] },
  { id: "pdf", plugins: ["tavi.pdf"], packages: ["@tavi/plugin-pdf"], external: [] },
  { id: "pdf-ocr", plugins: [], packages: ["@tavi/pdf-ocr"], external: [] },
  { id: "video", plugins: ["tavi.video"], packages: ["@tavi/plugin-video"], external: [] },
  { id: "video-transcribe", plugins: [], packages: ["@tavi/video-transcribe"], external: [] },
  { id: "video-pose", plugins: [], packages: ["@tavi/video-pose"], external: [] },
  { id: "speech", plugins: [], packages: ["@tavi/speech"], external: ["sherpa-onnx-node"] },
  { id: "matter", plugins: [], packages: ["@tavi/matter"], external: ["matter-server"] },
  { id: "desktop", plugins: ["tavi.desktop"], packages: ["@tavi/plugin-desktop"], external: [], offByDefault: true },
  { id: "collectors", plugins: ["tavi.collectors"], packages: ["@tavi/plugin-collectors"], external: [] },
  { id: "flights", plugins: ["tavi.flights"], packages: ["@tavi/plugin-flights"], external: [] },
  { id: "router", plugins: ["tavi.router"], packages: ["@tavi/plugin-router"], external: [] },
  { id: "guard", plugins: ["tavi.guard"], packages: ["@tavi/plugin-guard"], external: [], offByDefault: true },
  { id: "telegram", plugins: ["tavi.telegram"], packages: ["@tavi/plugin-telegram"], external: [] },
  { id: "gmail", plugins: ["tavi.gmail"], packages: ["@tavi/plugin-gmail"], external: [] },
  { id: "mailgun", plugins: ["tavi.mailgun"], packages: ["@tavi/plugin-mailgun"], external: [] },
  { id: "home-sensors", plugins: ["tavi.sensors"], packages: ["@tavi/plugin-sensors"], external: [] },
  { id: "mcp", plugins: [], packages: [], external: ["@modelcontextprotocol/client", "ajv", "undici"], offWith: ["tavi.flights"] },
  { id: "web-ui", plugins: [], packages: ["@tavi/canvas"], external: [] },
  { id: "terminal-ui", plugins: [], packages: [], external: ["ink", "react"] },
  { id: "authoring", plugins: [], packages: [], external: ["rolldown"] },
];

function parseArgs(argv) {
  const options = {
    out: undefined,
    only: undefined,
    iterations: 6,
    skipMemory: false,
    machine: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") options.out = resolve(argv[++i] ?? "");
    else if (arg === "--only") {
      options.only = new Set((argv[++i] ?? "").split(",").filter(Boolean));
      const unknown = [...options.only].filter((id) => !CAPABILITIES.some((capability) => capability.id === id));
      if (unknown.length > 0 || options.only.size === 0)
        throw new Error(
          `--only takes capability ids (${CAPABILITIES.map((capability) => capability.id).join(", ")}); unknown: ${unknown.join(", ")}`,
        );
    } else if (arg === "--iterations") options.iterations = Math.max(2, Number.parseInt(argv[++i] ?? "", 10) || 6);
    else if (arg === "--skip-memory") options.skipMemory = true;
    else if (arg === "--machine") options.machine = argv[++i];
    else throw new Error(`unknown option ${arg}`);
  }
  options.machine ??= `${process.platform}-${process.arch}`;
  options.out ??= join(root, "reports", "tier0", `ledger-${options.machine}.json`);
  return options;
}

/** `value` rounded to `digits` decimals. */
export const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** The bytes of the files under `directory`, not counting nested `node_modules`. */
export function folderBytes(directory) {
  let total = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) total += folderBytes(path);
    else if (entry.isFile()) total += statSync(path).size;
  }
  return total;
}

/** A first-party package's folder in the workspace, by its name. */
function workspaceFolders() {
  const folders = new Map();
  for (const parent of ["packages", join("packages", "builtin"), "apps"]) {
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const manifest = join(root, parent, entry.name, "package.json");
      if (entry.isDirectory() && existsSync(manifest))
        folders.set(JSON.parse(readFileSync(manifest, "utf8")).name, join(root, parent, entry.name));
    }
  }
  return folders;
}

/** `npm pack --dry-run` of a workspace package: its tarball size and unpacked size, in bytes. */
function packedSize(folder) {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: folder,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) return { tarballBytes: null, unpackedBytes: null };
  const [packed] = JSON.parse(result.stdout);
  return { tarballBytes: packed.size, unpackedBytes: packed.unpackedSize };
}

/** The sum of `values`, or null when any is null: a figure that could not be read is not zero. */
export function sumOrNull(values) {
  return values.some((value) => value === null || value === undefined) ? null : values.reduce((sum, value) => sum + value, 0);
}

/**
 * The installed folder of the third-party package `name` as the first of `directories` (relative to `root`; then the
 * workspace root) that has it resolves it, or `undefined` when none does.
 */
export function installedFolder(root, name, directories = ["apps/cli"]) {
  for (const base of [...directories.map((directory) => join(root, directory)), root]) {
    const candidate = join(base, "node_modules", ...name.split("/"));
    if (existsSync(candidate) && statSync(candidate).isDirectory()) return realpathSync(candidate);
  }
  return undefined;
}

/**
 * The installed packages only `start` (installed folders) brings: its dependency closure less the closure of
 * `others`. Sizes are the installed folders' for third-party packages and `packedOf(folder).unpackedBytes` for the
 * workspace's (`folders`, name to folder).
 */
export function closureOnly(root, start, others, installedClosure, folders = new Map(), packedOf) {
  const relativeTo = (folder) => relative(root, folder);
  // As a packed install has them: a package's bundled code ships inside its own build.
  const packedInstall = { bundled: "skip" };
  const mine = installedClosure(root, start.map(relativeTo), packedInstall);
  const theirs = new Set(installedClosure(root, others.map(relativeTo), packedInstall).map((entry) => entry.directory));
  const only = mine.filter((entry) => !theirs.has(entry.directory));
  const bytes = sumOrNull(
    only.map((entry) =>
      folders.get(entry.manifest.name) === entry.directory ? packedOf(entry.directory).unpackedBytes : folderBytes(entry.directory),
    ),
  );
  return { packages: only.map((entry) => entry.manifest.name).sort(), bytes };
}

/**
 * The profiler's arguments that run the owner under the missing-packages hook with `packages` not installed: none for
 * the "on" side, so both sides pay the hook alike. `log`, when given, is where the hook writes each name it refused.
 */
function missingArgs(packages, log) {
  return [
    "--env",
    `NODE_OPTIONS=--import=${pathToFileURL(missingPackagesHook).href}`,
    "--env",
    `TAVI_PROFILE_MISSING_PACKAGES=${packages.join(",")}`,
    ...(log === undefined ? [] : ["--env", `TAVI_PROFILE_MISSING_LOG=${log}`]),
  ];
}

/** The names the hook refused into `log`, each once; none when it wrote nothing. */
function refusedNames(log) {
  return existsSync(log) ? [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))].sort() : [];
}

/** Runs the profiler once and returns its report. */
function profile(args, work) {
  const label = `ledger-${Math.random().toString(36).slice(2, 10)}`;
  const result = spawnSync(process.execPath, [join(root, "scripts", "profile-serve.mjs"), "--label", label, "--out-dir", work, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off" },
  });
  if (result.status !== 0) throw new Error(`profile-serve ${args.join(" ")} failed: ${result.stderr}`);
  return JSON.parse(readFileSync(join(work, `${label}.json`), "utf8"));
}

/** `on` less `off`, rounded; null when either side is missing. */
export function delta(on, off, digits = 2) {
  return typeof on === "number" && typeof off === "number" ? round(on - off, digits) : null;
}

/** The first turn's tool-schema and prompt figures a capability adds under one tool profile. */
export function firstTurnCost(on, off) {
  const toolBytes = delta(on.firstTurnToolSchemaBytes, off.firstTurnToolSchemaBytes, 0);
  const promptBytes = delta(on.firstTurnPromptBytes, off.firstTurnPromptBytes, 0);
  return {
    toolSchemaBytes: toolBytes,
    toolSchemaTokens: toolBytes === null ? null : Math.round(toolBytes / 4),
    promptBeyondToolsBytes: toolBytes === null || promptBytes === null ? null : promptBytes - toolBytes,
  };
}

/** The serve-path figures a capability adds: listing `base` (everything on) against `off` (its plugins off). */
export function servePathCost(base, off, packages) {
  const owned = new Set(packages);
  const stillLoaded = off.packages.filter((entry) => owned.has(entry.package)).reduce((sum, entry) => sum + entry.modules, 0);
  return {
    modules: base.totals.modules - off.totals.modules,
    bytes: base.totals.bytes - off.totals.bytes,
    codeLoadsWhenOff: stillLoaded > 0,
  };
}

/** The serve-path figures of packages that cannot be turned off: their modules in the listing of everything on. */
function loadedOf(listing, packages) {
  const owned = new Set(packages);
  const entries = listing.packages.filter((entry) => owned.has(entry.package));
  return {
    modules: entries.reduce((sum, entry) => sum + entry.modules, 0),
    bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    codeLoadsWhenOff: null,
  };
}

/** What the worker bootstrap costs each plugin worker: its characters, and its heap if stored two bytes a character. */
function perWorkerCost(folders) {
  const path = join(folders.get("@tavi/plugin-worker") ?? "", "dist", "worker.mjs");
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  // V8 stores a script one byte a character only when every character is Latin-1.
  const twoByte = [...text].some((character) => (character.codePointAt(0) ?? 0) > 255);
  return {
    file: relative(root, path).replaceAll("\\", "/"),
    characters: text.length,
    twoByte,
    sourceHeapBytes: text.length * (twoByte ? 2 : 1),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(executable) || !existsSync(client)) throw new Error("Build outputs missing. Run `pnpm run build` first.");
  const { installedClosure } = await import(pathToFileURL(join(root, "tests", "support", "dependency-rules.ts")).href);
  const folders = workspaceFolders();
  const folderOf = (name) => folders.get(name) ?? installedFolder(root, name);
  const packed = new Map();
  const packedOf = (folder) => {
    if (!packed.has(folder)) packed.set(folder, packedSize(folder));
    return packed.get(folder);
  };
  const cliManifest = JSON.parse(readFileSync(join(cliDirectory, "package.json"), "utf8"));
  const cliDependencies = Object.keys(cliManifest.dependencies ?? {});
  const capabilities = CAPABILITIES.filter((capability) => options.only === undefined || options.only.has(capability.id));
  const work = mkdtempSync(join(tmpdir(), "tavi-ledger-"));
  const load = loadState();
  if (load.noisy) process.stderr.write(`[ledger] warning: the 1-minute load is ${load.loadAvg1m} on ${load.cores} cores (noisy: true)\n`);
  const log = (line) => process.stderr.write(`[ledger] ${line}\n`);
  try {
    log("listing what the owner loads with everything on");
    const baseListing = summarizeLoads(...listingArgs(await recordServeLoads({ executable, client })));
    const baseProfiles = Object.fromEntries(
      TOOL_PROFILES.map((toolProfile) => [
        toolProfile,
        profile(["--iterations", "1", "--turns", "1", "--tool-profile", toolProfile], work).median,
      ]),
    );
    let baseMemory;
    // Every memory run is under the missing-packages hook, refusing nothing on the "on" side.
    const memoryArgs = ["--iterations", String(options.iterations), "--turns", "1", "--gc", "--unit-flags"];
    const onMemoryArgs = [...memoryArgs, ...missingArgs([])];
    const entries = [];
    for (const capability of capabilities) {
      log(capability.id);
      const own = [...capability.packages, ...capability.external];
      const missing = own.filter((name) => folderOf(name) === undefined);
      const start = own.map((name) => folderOf(name)).filter((folder) => folder !== undefined);
      const others = cliDependencies
        .filter((name) => !own.includes(name))
        .map((name) => folderOf(name))
        .filter((folder) => folder !== undefined);
      const firstParty = capability.packages.map((name) => folders.get(name)).filter((folder) => folder !== undefined);
      const sizes = firstParty.map((folder) => packedOf(folder));
      const closure =
        missing.length === 0 ? closureOnly(root, start, others, installedClosure, folders, packedOf) : { packages: [], bytes: null };
      const installed = {
        missing,
        tarballBytes: firstParty.length === 0 || missing.length > 0 ? null : sumOrNull(sizes.map((size) => size.tarballBytes)),
        unpackedBytes:
          missing.length > 0
            ? null
            : firstParty.length > 0
              ? sumOrNull(sizes.map((size) => size.unpackedBytes))
              : start.reduce((sum, folder) => sum + folderBytes(folder), 0),
        closureOnly: closure,
      };
      const entry = {
        id: capability.id,
        plugins: capability.plugins,
        packages: capability.packages,
        external: capability.external,
        installed,
        servePath: null,
        firstTurn: null,
        memory: null,
        memoryReason: null,
        error: null,
        // Judged as this capability's runs begin, not once for the machine: one busy minute does not mark every figure
        // of the run. Not after them, when the load average still holds what they made themselves (SER8 INST-25).
        noisy: loadState().noisy,
      };
      entries.push(entry);
      // Its "on" side: the default owner, or one with its plugins enabled when they are off by default.
      const onArgs = [
        ...(capability.offByDefault === true ? ["--plugins-on", capability.plugins.join(",")] : []),
        ...(capability.offWith === undefined ? [] : ["--plugins-off", capability.offWith.join(",")]),
      ];
      const offArgs = ["--plugins-off", capability.plugins.join(",")];
      try {
        if (capability.plugins.length === 0) entry.servePath = loadedOf(baseListing, [...own, ...closure.packages]);
        else {
          const onListing =
            capability.offByDefault === true
              ? summarizeLoads(...listingArgs(await recordServeLoads({ executable, client, pluginsOn: capability.plugins })))
              : baseListing;
          const offListing = summarizeLoads(...listingArgs(await recordServeLoads({ executable, client, pluginsOff: capability.plugins })));
          entry.servePath = servePathCost(onListing, offListing, capability.packages);
          entry.firstTurn = Object.fromEntries(
            TOOL_PROFILES.map((toolProfile) => {
              const turnArgs = ["--iterations", "1", "--turns", "1", "--tool-profile", toolProfile];
              const on = onArgs.length === 0 ? baseProfiles[toolProfile] : profile([...turnArgs, ...onArgs], work).median;
              return [toolProfile, firstTurnCost(on, profile([...turnArgs, ...offArgs], work).median)];
            }),
          );
        }
        if (options.skipMemory) entry.memoryReason = "not measured (--skip-memory)";
        else if (missing.length > 0) entry.memoryReason = "not measured: not installed here";
        else {
          let on;
          if (onArgs.length === 0) {
            baseMemory ??= profile(onMemoryArgs, work).median;
            on = baseMemory;
          } else on = profile([...onMemoryArgs, ...onArgs], work).median;
          // Its "off" side: an install without it, its packages and its own third-party packages not there.
          const offWith = capability.offWith === undefined ? [] : ["--plugins-off", capability.offWith.join(",")];
          const log = join(work, `refused-${capability.id}.log`);
          const off = profile([...memoryArgs, ...offWith, ...missingArgs(own, log)], work).median;
          entry.memory = {
            heapAfterGcMb: delta(on.collectedHeapUsedMb, off.collectedHeapUsedMb),
            rssAfterGcMb: delta(on.collectedRssMb, off.collectedRssMb),
            coldStartWarmMs: delta(on.coldStartWarmMs, off.coldStartWarmMs, 0),
          };
          // Nothing refused: nothing asked for its packages, so its figures say it costs nothing at idle, not that
          // the hook took it away.
          if (refusedNames(log).length === 0) entry.memoryReason = "its packages were not resolved at idle";
        }
      } catch (error) {
        // A plugin this platform cannot run (desktop control off macOS): its figures stay null, with why.
        entry.error = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "failed";
        entry.memoryReason ??= "not measured: a run failed";
      }
    }
    const ledger = {
      schema: 1,
      method: PROFILE_METHOD,
      recordedAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      machine: options.machine ?? `${process.platform}-${process.arch}`,
      node: process.versions.node,
      load,
      // The machine was busy while any capability was measured; each capability says whether its own runs were.
      noisy: load.noisy || entries.some((entry) => entry.noisy),
      memoryIterations: options.iterations,
      perWorker: perWorkerCost(folders),
      capabilities: entries,
    };
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, `${JSON.stringify(ledger, null, 2)}\n`);
    log(`saved ${relative(root, options.out)}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** `recordServeLoads`' answer as `summarizeLoads`' arguments. */
function listingArgs(recorded) {
  return [recorded.records, recorded];
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

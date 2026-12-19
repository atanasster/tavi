// The pack manifest (`packs.json`, `PackManifestSchema` in @tavi/contracts): each capability pack of
// `scripts/packs.config.json` with its packed tarballs, the third-party packages it alone brings, and the run-time
// cost the committed capability ledgers (`reports/tier0/ledger-<machine>.json`, one per machine) measured. Nothing is
// measured here: a pack the ledgers have no figures for gets `cost: []`. `scripts/pack-release.mjs` writes it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { closureOnly, installedFolder, round, sumOrNull } from "./capability-ledger.mjs";
import { installedClosure, readManifest, workspacePackageDirectories } from "../tests/support/dependency-rules.ts";

/** `scripts/packs.config.json`. */
function readPacksConfig(root) {
  return JSON.parse(readFileSync(join(root, "scripts", "packs.config.json"), "utf8"));
}

/**
 * Each entry of an uncompressed tar, in order: its path (a GNU long name or a pax `path` record before it wins over its
 * header's), type, data, and `blocks`, the whole of it as stored, extended headers included.
 */
export function* tarEntries(tar) {
  let extended = [];
  let longName;
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) =>
      header
        .subarray(start, start + length)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    const prefix = field(345, 155);
    const end = offset + 512 + Math.ceil(size / 512) * 512;
    const data = tar.subarray(offset + 512, offset + 512 + size);
    const stored = tar.subarray(offset, end);
    offset = end;
    // A long name: GNU's `L` entry, or a pax extended header's `path` record (`<length> path=<name>\n`), for the entry after it.
    if (type === "L" || type === "x") {
      extended.push(stored);
      longName =
        type === "L"
          ? data.toString("utf8").replace(/\0.*$/s, "")
          : (/(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString("utf8"))?.[1] ?? longName);
      continue;
    }
    yield { name: longName ?? (prefix === "" ? field(0, 100) : `${prefix}/${field(0, 100)}`), type, data, blocks: [...extended, stored] };
    extended = [];
    longName = undefined;
  }
}

/**
 * A packed tarball's facts: its package's name and version, its size and SHA-256, and the size of the files it
 * unpacks to (what `npm pack` reports as `unpackedSize`), read from the tar itself.
 */
export function tarballFacts(path) {
  const packed = readFileSync(path);
  let unpackedBytes = 0;
  let manifest;
  for (const { name, type, data } of tarEntries(gunzipSync(packed))) {
    if (type !== "0" && type !== "") continue;
    unpackedBytes += data.length;
    if (name === "package/package.json") manifest = JSON.parse(data.toString("utf8"));
  }
  if (manifest === undefined) throw new Error(`${path} has no package/package.json`);
  return {
    name: manifest.name,
    version: manifest.version,
    bytes: packed.length,
    unpackedBytes,
    sha256: createHash("sha256").update(packed).digest("hex"),
  };
}

/** The workspace's `catalog:` pin of `name`, from `pnpm-workspace.yaml`. */
function catalogPin(root, name) {
  const lines = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").split(/\r?\n/);
  const start = lines.indexOf("catalog:");
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    if (!line.startsWith("  ")) break;
    const match = /^\s+("?)([^":]+)\1:\s*"?([^"#\s]+)"?/.exec(line);
    if (match?.[2] === name) return match[3];
  }
  throw new Error(`pnpm-workspace.yaml's catalog has no ${name}`);
}

/** The range a third-party package is installed at: the CLI's declaration first, then one of the pack's own packages'. */
function externalRange(root, name, declaringDirectories) {
  for (const directory of declaringDirectories) {
    const manifest = readManifest(root, directory);
    const range = manifest.peerDependencies?.[name] ?? manifest.dependencies?.[name];
    if (range !== undefined) return range === "catalog:" ? catalogPin(root, name) : range;
  }
  throw new Error(`no manifest of ${declaringDirectories.join(", ")} declares ${name}`);
}

/** Every `reports/tier0/ledger-<machine>.json`: the capability ledger, one per machine measured. */
export function readLedgers(root) {
  const folder = join(root, "reports", "tier0");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => /^ledger-[\w.-]+\.json$/.test(name))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")));
}

/**
 * What `ledger` measured of `pack`: its capabilities are those made only of the pack's plugins and packages (the
 * browser pack's are the browser, its view and site skills), each figure summed over them, `null` when any of them
 * lacks it. `undefined` when the ledger measured nothing of it, or its machine is a platform the pack does not run on.
 */
export function packCost(pack, ledger) {
  // A pack limited to other platforms (desktop control on Linux) has no cost there, whatever a run there read.
  if (pack.platforms !== null && !pack.platforms.includes(ledger.platform.split("-")[0])) return undefined;
  const roundOrNull = (value) => (value === null ? null : round(value));
  const own = new Set([...pack.plugins, ...pack.packages, ...pack.external]);
  const capabilities = ledger.capabilities.filter((capability) => {
    const parts = [...capability.plugins, ...capability.packages, ...capability.external];
    return parts.length > 0 && parts.every((part) => own.has(part));
  });
  if (capabilities.length === 0) return undefined;
  const figure = (read) => roundOrNull(sumOrNull(capabilities.map((capability) => (capability.error === null ? read(capability) : null))));
  const tokens = Object.fromEntries(
    ["full", "compact", "voice"].map((profile) => [
      profile,
      figure((capability) => capability.firstTurn?.[profile]?.toolSchemaTokens ?? null),
    ]),
  );
  const cost = {
    platform: ledger.platform,
    machine: ledger.machine,
    // Its own capabilities' runs when the ledger judged each; a ledger from before that, as a whole.
    noisy: capabilities.every((capability) => typeof capability.noisy === "boolean")
      ? capabilities.some((capability) => capability.noisy)
      : ledger.noisy,
    node: ledger.node,
    measuredAt: ledger.recordedAt.slice(0, 10),
    method: ledger.method,
    heapMb: figure((capability) => capability.memory?.heapAfterGcMb ?? null),
    rssMb: figure((capability) => capability.memory?.rssAfterGcMb ?? null),
    coldStartMs: figure((capability) => capability.memory?.coldStartWarmMs ?? null),
    toolSchemaTokens: Object.values(tokens).every((value) => value === null) ? null : tokens,
  };
  const measured = [cost.heapMb, cost.rssMb, cost.coldStartMs, cost.toolSchemaTokens].some((value) => value !== null);
  return measured ? cost : undefined;
}

/**
 * A pack's tool schemas are its tools' definitions, the same on every machine: a ledger taken where its tools were not
 * all composed (the browser's without Chromium, video's without FFmpeg) counted fewer. Each profile's figure is the
 * largest any machine counted, on every machine (SER8 INST-25).
 */
export function sameSchemaTokens(costs) {
  const counted = costs.map((cost) => cost.toolSchemaTokens).filter((tokens) => tokens !== null);
  if (counted.length === 0) return costs;
  const largest = Object.fromEntries(
    ["full", "compact", "voice"].map((profile) => {
      const values = counted.map((tokens) => tokens[profile]).filter((value) => value !== null);
      return [profile, values.length === 0 ? null : Math.max(...values)];
    }),
  );
  return costs.map((cost) => ({ ...cost, toolSchemaTokens: largest }));
}

/**
 * The manifest for the release whose packed tarballs are `packed` (package name → `tarballFacts` and `file`).
 * `embedded: true` writes the CLI's own copy: no `file` or `sha256`, and a size not in `packed` (the CLI's own, until
 * `packRelease` has packed it once aside) `null`.
 * Throws when a pack's package is not packed (but for the embedded copy's CLI) or a packed package is in no pack.
 */
export function packManifest(root, packed, { generatedAt, embedded = false }) {
  const config = readPacksConfig(root);
  const directoryOf = new Map(workspacePackageDirectories(root).map((directory) => [readManifest(root, directory).name, directory]));
  const cli = readManifest(root, "apps/cli");
  const held = new Set(config.packs.flatMap((pack) => pack.packages));
  const loose = [...packed.keys()].filter((name) => !held.has(name));
  if (loose.length > 0) throw new Error(`packed but in no pack of scripts/packs.config.json: ${loose.join(", ")}`);
  const ledgers = readLedgers(root);
  const packs = config.packs.map((pack) => {
    const packages = pack.packages.map((name) => {
      const facts = packed.get(name);
      if (facts === undefined && !(embedded && name === cli.name)) throw new Error(`${name} (pack ${pack.id}) was not packed`);
      const version = facts?.version ?? readManifest(root, directoryOf.get(name)).version;
      if (embedded) return { name, version, bytes: facts?.bytes ?? null, unpackedBytes: facts?.unpackedBytes ?? null };
      return { name, version, file: facts.file, sha256: facts.sha256, bytes: facts.bytes, unpackedBytes: facts.unpackedBytes };
    });
    const declaring = ["apps/cli", ...pack.packages.filter((name) => name !== cli.name).map((name) => directoryOf.get(name))];
    const folders = new Map(
      pack.external.map((name) => {
        const folder = installedFolder(root, name, declaring);
        if (folder === undefined) throw new Error(`${name} (pack ${pack.id}) is not installed in the workspace: run pnpm install`);
        return [name, folder];
      }),
    );
    // What installing it adds: the dependency closure only it brings, beside everything the CLI depends on.
    const others = Object.keys(cli.dependencies ?? {})
      .filter((name) => !folders.has(name))
      .map((name) => (directoryOf.has(name) ? join(root, directoryOf.get(name)) : installedFolder(root, name)))
      .filter((folder) => folder !== undefined);
    const brings = (start) => {
      const { bytes } = closureOnly(root, start, others, installedClosure);
      if (bytes === null) throw new Error(`the installed size of ${pack.id}'s third-party packages could not be read`);
      return bytes;
    };
    const external = pack.external.map((name) => ({
      name,
      range: externalRange(root, name, declaring),
      installedBytes: brings([folders.get(name)]),
    }));
    // Each counted once: two of a pack's third-party packages may share a dependency.
    const externalBytes = folders.size === 0 ? 0 : brings([...folders.values()]);
    return {
      id: pack.id,
      title: pack.title,
      kind: pack.kind,
      plugins: pack.plugins,
      packages,
      external,
      needs: pack.needs,
      uses: pack.uses,
      platforms: pack.platforms,
      installedBytes: sumOrNull([...packages.map((entry) => entry.unpackedBytes), externalBytes]),
      cost: sameSchemaTokens(ledgers.map((ledger) => packCost(pack, ledger)).filter((cost) => cost !== undefined)),
    };
  });
  return {
    schema: 1,
    version: cli.version,
    node: cli.engines.node,
    generatedAt,
    profiles: { device: config.profiles.device, full: config.profiles.full },
    packs,
  };
}

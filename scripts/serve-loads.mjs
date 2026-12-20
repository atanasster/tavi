#!/usr/bin/env node
/**
 * What `tavi serve` loads, by package. Starts the built owner on a fresh data directory with no model, under the
 * module hook in `scripts/profile/load-hook.mjs`, waits for its first `doctor` reply (ready), lets it settle, stops it,
 * and writes every module it loaded with the package it belongs to, its format, its size, when it loaded, and whether
 * that was before or after ready.
 *
 * Usage:
 *   node scripts/serve-loads.mjs [--profile device] [--plugins-off <id,id>] [--settle-ms <ms>] [--out <file.json>]
 *     [--executable <tavi executable.mjs> --client <@tavi/client node.mjs>]
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { packageOfScript, pathOfFileUrl, stopOwner, waitForOwner } from "./profile-serve.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const loadHook = join(root, "scripts", "profile", "load-hook.mjs");

function parseArgs(argv) {
  const options = {
    profile: undefined,
    pluginsOff: [],
    settleMs: 2000,
    out: undefined,
    executable: join(root, "apps", "cli", "dist", "executable.mjs"),
    client: join(root, "packages", "client", "dist", "node.mjs"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--profile") options.profile = argv[++i];
    else if (arg === "--plugins-off")
      options.pluginsOff.push(
        ...(argv[++i] ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      );
    else if (arg === "--settle-ms") options.settleMs = Math.max(0, Number.parseInt(argv[++i] ?? "", 10) || 0);
    else if (arg === "--out") options.out = resolve(argv[++i] ?? "");
    else if (arg === "--executable") options.executable = resolve(argv[++i] ?? "");
    else if (arg === "--client") options.client = resolve(argv[++i] ?? "");
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

/** A module's path for a listing: from its package folder down, so a listing does not name this machine's folders. */
function displayPath(url) {
  if (!url.startsWith("file:")) return url;
  const path = pathOfFileUrl(url).replaceAll("\\", "/");
  const modules = path.lastIndexOf("/node_modules/");
  if (modules >= 0) return path.slice(modules + "/node_modules/".length);
  const base = root.replaceAll("\\", "/");
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

/**
 * The hook's records as a listing: totals, before and after `readyAt` (epoch ms; undefined counts everything as
 * before), and each package's modules, bytes, formats and first load (ms after `startedAt`), largest first. Node's
 * built-ins count as one package, `node (built-in)`, with no bytes.
 */
export function summarizeLoads(records, { startedAt, readyAt, packageOf = packageOfScript }) {
  const packages = new Map();
  const totals = { modules: 0, bytes: 0, beforeReady: { modules: 0, bytes: 0 }, afterReady: { modules: 0, bytes: 0 } };
  const files = [];
  for (const record of records) {
    const pkg = packageOf(record.url);
    const before = readyAt === undefined || record.at <= readyAt;
    const ms = Math.max(0, record.at - startedAt);
    const entry = packages.get(pkg) ?? { package: pkg, modules: 0, bytes: 0, formats: {}, firstLoadMs: ms, beforeReady: 0, afterReady: 0 };
    entry.modules += 1;
    entry.bytes += record.bytes;
    const format = record.format ?? "unknown";
    entry.formats[format] = (entry.formats[format] ?? 0) + 1;
    entry.firstLoadMs = Math.min(entry.firstLoadMs, ms);
    if (before) entry.beforeReady += 1;
    else entry.afterReady += 1;
    packages.set(pkg, entry);
    totals.modules += 1;
    totals.bytes += record.bytes;
    const side = before ? totals.beforeReady : totals.afterReady;
    side.modules += 1;
    side.bytes += record.bytes;
    files.push({ path: displayPath(record.url), package: pkg, format, bytes: record.bytes, ms, beforeReady: before });
  }
  files.sort((a, b) => a.ms - b.ms || a.path.localeCompare(b.path));
  return { totals, packages: [...packages.values()].sort((a, b) => b.bytes - a.bytes || a.package.localeCompare(b.package)), files };
}

/** The npm packages in a listing: neither a workspace package (`@tavi/*`) nor Node's own. */
export function thirdPartyPackages(summary) {
  return summary.packages
    .map((entry) => entry.package)
    .filter((name) => !name.startsWith("@tavi/") && name !== "node (built-in)" && name !== "(other)")
    .sort();
}

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

/**
 * Starts the owner under the hook and returns its records with when it started and was ready. `serveArgs` follow
 * `serve --data-dir <dir>`; `pluginsOn` are enabled and `pluginsOff` disabled first. The data directory is deleted afterwards.
 */
export async function recordServeLoads({ executable, client, serveArgs = [], pluginsOn = [], pluginsOff = [], settleMs = 2000, env = {} }) {
  const work = mkdtempSync(join(tmpdir(), "tavi-loads-"));
  const dataDir = join(work, "data");
  const loadsDir = join(work, "loads");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(loadsDir);
  const baseEnv = { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off", ...env };
  try {
    for (const [verb, ids] of [
      ["enable", pluginsOn],
      ["disable", pluginsOff],
    ]) {
      for (const id of ids) {
        const result = spawnSync(process.execPath, [executable, "plugins", verb, id, "--data-dir", dataDir], {
          env: baseEnv,
          encoding: "utf8",
        });
        if (result.status !== 0) throw new Error(`tavi plugins ${verb} ${id} failed: ${result.stderr || result.stdout}`);
      }
    }
    const { connectToOwner } = await import(pathToFileURL(client).href);
    const startedAt = Date.now();
    const owner = spawn(
      process.execPath,
      ["--import", pathToFileURL(loadHook).href, executable, "serve", "--data-dir", dataDir, ...serveArgs],
      {
        env: { ...baseEnv, TAVI_LOADS_DIR: loadsDir },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    owner.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    let readyAt;
    let killed = false;
    try {
      const { client: connection } = await waitForOwner(owner, dataDir, connectToOwner, { timeoutMs: 60_000, stderr: () => stderr });
      try {
        await connection.request("doctor", {});
      } finally {
        connection.close();
      }
      readyAt = Date.now();
      await sleep(settleMs);
    } finally {
      killed = await stopOwner(owner);
    }
    if (killed) throw new Error(`tavi serve did not stop within 3 s of SIGTERM, so it wrote no listing: ${stderr}`);
    const file = join(loadsDir, `${owner.pid}.json`);
    if (!existsSync(file)) throw new Error(`the load hook wrote nothing for the owner: ${stderr}`);
    return { records: JSON.parse(readFileSync(file, "utf8")), startedAt, readyAt };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.executable) || !existsSync(options.client)) {
    throw new Error(`Build outputs missing (${options.executable}, ${options.client}). Run \`pnpm run build\` first.`);
  }
  const serveArgs = options.profile === undefined ? [] : ["--profile", options.profile];
  const recorded = await recordServeLoads({ ...options, serveArgs });
  const summary = summarizeLoads(recorded.records, recorded);
  const report = {
    recordedAt: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    node: process.versions.node,
    profile: options.profile ?? null,
    pluginsOff: options.pluginsOff,
    readyMs: recorded.readyAt - recorded.startedAt,
    settleMs: options.settleMs,
    ...summary,
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (options.out === undefined) process.stdout.write(text);
  else {
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, text);
  }
  const rows = summary.packages
    .slice(0, 20)
    .map(
      (entry) => `| ${entry.package} | ${entry.modules} | ${Math.round(entry.bytes / 1024)} | ${entry.beforeReady} / ${entry.afterReady} |`,
    );
  process.stderr.write(
    [
      `\n### Serve loads (${report.platform}${options.profile === undefined ? "" : `, --profile ${options.profile}`})`,
      `${summary.totals.modules} modules, ${Math.round(summary.totals.bytes / 1024)} KB; before ready ${summary.totals.beforeReady.modules}, ${Math.round(summary.totals.beforeReady.bytes / 1024)} KB; ready in ${report.readyMs} ms`,
      "| Package | Modules | KB | Before / after ready |",
      "| :--- | ---: | ---: | :--- |",
      ...rows,
      "",
    ].join("\n"),
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

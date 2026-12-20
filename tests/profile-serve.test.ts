import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { needsPosix, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  loadState,
  ownerEnvironment,
  packageOfScript,
  parseSmaps,
  parseSmapsRollup,
  pathOfFileUrl,
  rssByMapping,
  smapsRollupSummary,
  stringAttribution,
  summarize,
  UNIT_FLAGS,
} from "../scripts/profile-serve.mjs";
import { LOW_MEMORY_NODE_OPTIONS } from "../apps/cli/src/features/service/unit.js";

const root = join(import.meta.dirname, "..");
const directories = temporaryDirectories({ prefix: "tavi-profile-" });
afterEach(() => directories.cleanup());

describe("profile-serve's comparable runs", () => {
  it("takes the start-up target from the warm-cache runs and keeps the cold one apart", () => {
    const run = (compileCache: string, coldStartMs: number, extra: Record<string, unknown> = {}) => ({
      compileCache,
      coldStartMs,
      collectedRssMb: null,
      ...extra,
    });
    const median = summarize([
      run("cold", 2400),
      run("warm", 900, { collectedRssMb: 140 }),
      run("warm", 1000, { collectedRssMb: 150 }),
      run("warm", 1100, { collectedRssMb: 160 }),
    ]);
    expect(median.coldStartColdMs).toBe(2400);
    expect(median.coldStartWarmMs).toBe(1000);
    expect(median.collectedRssMb).toBe(150);
    // A figure no run measured stays null, not zero.
    expect(median.collectedPssMb).toBeNull();
  });

  it("calls a machine noisy when its load exceeds half its cores, and has no cache figures with the cache off", () => {
    expect(
      summarize([
        { compileCache: "off", coldStartMs: 1 },
        { compileCache: "off", coldStartMs: 2 },
      ]),
    ).toMatchObject({
      coldStartWarmMs: null,
      coldStartColdMs: null,
    });
    expect(loadState(2.5, 4)).toEqual({ loadAvg1m: 2.5, cores: 4, noisy: true });
    expect(loadState(1.99, 4).noisy).toBe(false);
  });

  it("reads smaps_rollup into RSS, PSS split by kind, and swap", () => {
    const text = [
      "55d0c0000000-7ffd00000000 ---p 00000000 00:00 0                          [rollup]",
      "Rss:              204800 kB",
      "Pss:              153600 kB",
      "Pss_Anon:         122880 kB",
      "Pss_File:          30720 kB",
      "Pss_Shmem:             0 kB",
      "Anonymous:        122880 kB",
      "Private_Dirty:    125000 kB",
      "Swap:                  0 kB",
    ].join("\n");
    const fields = parseSmapsRollup(text);
    expect(fields["Rss"]).toBe(204800);
    expect(smapsRollupSummary(fields)).toEqual({
      rssMb: 200,
      pssMb: 150,
      pssAnonMb: 120,
      pssFileMb: 30,
      anonymousMb: 120,
      privateDirtyMb: 122.07,
      swapMb: 0,
    });
    expect(smapsRollupSummary({})).toBeNull();
  });

  it("gives the owner a fresh compile cache, the unit's flags and the preload only when asked", () => {
    const base = { PATH: "/bin", NODE_OPTIONS: "--trace-warnings", NODE_DISABLE_COMPILE_CACHE: "1" };
    const plain = ownerEnvironment({ unitFlags: false, compileCache: "on" }, base, {
      cacheDirectory: "/cache",
      control: "/control",
      preload: false,
    });
    expect(plain).toMatchObject({ NODE_COMPILE_CACHE: "/cache", NODE_OPTIONS: "--trace-warnings" });
    expect(plain["NODE_DISABLE_COMPILE_CACHE"]).toBeUndefined();
    expect(plain["TAVI_PROFILE_CONTROL"]).toBeUndefined();

    const unit = ownerEnvironment(
      { unitFlags: true, compileCache: "off" },
      {},
      { cacheDirectory: "/cache", control: "/control", preload: true },
    );
    expect(unit["NODE_DISABLE_COMPILE_CACHE"]).toBe("1");
    expect(unit["NODE_COMPILE_CACHE"]).toBeUndefined();
    expect(unit["UV_THREADPOOL_SIZE"]).toBe("2");
    expect(unit["NODE_OPTIONS"]).toContain("--max-old-space-size=192");
    expect(unit["NODE_OPTIONS"]).toContain("--max-semi-space-size=2");
    expect(unit["NODE_OPTIONS"]).toMatch(/--import=file:.*gc-preload\.mjs/);
    expect(unit["TAVI_PROFILE_CONTROL"]).toBe("/control");
  });

  it("runs the owner with the flags the low-memory service unit writes", () => {
    expect(UNIT_FLAGS.nodeOptions).toEqual([...LOW_MEMORY_NODE_OPTIONS]);
    const unit = readFileSync(join(root, "apps", "cli", "src", "features", "service", "unit.ts"), "utf8");
    for (const [name, value] of Object.entries(UNIT_FLAGS.env)) expect(unit).toContain(`${name}=${value}`);
  });
});

describe.skipIf(needsPosix(import.meta.url))("profile-serve's preload", () => {
  it("collects on SIGUSR2 and writes the memory figures where the request says", async () => {
    const control = directories.create();
    const out = join(control, "gc.json");
    const preload = pathToFileURL(join(root, "scripts", "profile", "gc-preload.mjs")).href;
    // One worker thread that stays and one that has exited: only the running one has heap figures.
    const script = [
      "const { Worker } = require('node:worker_threads');",
      "new Worker('setInterval(() => {}, 1000)', { eval: true }).once('online', () => {",
      "  new Worker('', { eval: true }).once('exit', () => process.stdout.write('ready\\n'));",
      "});",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const child = spawn(process.execPath, ["--import", preload, "-e", script], {
      env: { ...process.env, TAVI_PROFILE_CONTROL: control },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      await new Promise<void>((ready) => child.stdout.once("data", () => ready()));
      writeFileSync(join(control, "request.json"), JSON.stringify({ action: "gc", out }));
      child.kill("SIGUSR2");
      await waitFor(() => existsSync(out), 10_000, { intervalMs: 50, what: "the collected figures" });
      const written = JSON.parse(readFileSync(out, "utf8"));
      expect(written.memoryUsage.heapUsed).toBeGreaterThan(0);
      expect(written.heapStatistics.heap_size_limit).toBeGreaterThan(0);
      expect(written.heapSpaces.some((space: { space_name: string }) => space.space_name === "old_space")).toBe(true);
      expect(written.workerThreads.started).toBe(2);
      expect(written.workerThreads.running).toHaveLength(1);
      expect(written.workerThreads.running[0].heapStatistics.total_physical_size).toBeGreaterThan(0);
      expect(existsSync(`${out}.partial`)).toBe(false);
    } finally {
      child.kill("SIGTERM");
    }
  }, 20_000);
});

describe("profile-serve's heap attribution", () => {
  /** A heap snapshot of two module scripts, one stored two bytes a character, and two other strings. */
  const snapshot = {
    snapshot: {
      meta: {
        node_fields: ["type", "name", "id", "self_size", "edge_count"],
        node_types: [["hidden", "string", "code", "closure"]],
        edge_fields: ["type", "name_or_index", "to_node"],
        edge_types: [["context", "element", "property", "internal"]],
      },
    },
    strings: ["", "file:///w/a.mjs", "a source", "source", "/w/b.cjs", "b source", "x".repeat(80), "a long string"],
    // type, name, id, self_size, edge_count; a node's offset is its index times five.
    nodes: [2, 1, 1, 40, 1, 1, 2, 2, 200, 0, 2, 4, 3, 40, 1, 1, 5, 4, 120, 0, 1, 6, 5, 2000, 0, 1, 7, 6, 20_000, 0],
    // type (internal), name ("source"), to_node
    edges: [3, 3, 5, 3, 3, 15],
  };

  it("attributes source strings by package with their two-byte excess, and sizes the rest", () => {
    const characters = new Map([
      ["file:///w/a.mjs", 100],
      ["/w/b.cjs", 100],
    ]);
    const attribution = stringAttribution(snapshot, {
      charactersOf: (name) => characters.get(name),
      packageOf: (name) => (name.includes("a.mjs") ? "esm-package" : "cjs-package"),
    });
    expect(attribution.source.scripts).toBe(2);
    expect(attribution.source.twoByteScripts).toBe(1);
    expect(attribution.source.byPackage.map((entry) => [entry.package, entry.twoByteScripts])).toEqual([
      ["esm-package", 1],
      ["cjs-package", 0],
    ]);
    // A CommonJS script is named by its path and still counted.
    expect(attribution.source.byPackage[1]?.unreadScripts).toBe(0);
    expect(attribution.other.count).toBe(2);
    expect(attribution.other.bySize.map((entry) => entry.count)).toEqual([0, 1, 1]);
    expect(attribution.other.largest[0]).toMatchObject({ type: "string", kb: 19.53, preview: "a long string" });
  });

  it("counts a module it cannot read as unread, not as one-byte or two-byte", () => {
    const attribution = stringAttribution(snapshot, { charactersOf: () => undefined, packageOf: () => "p" });
    expect(attribution.source.byPackage[0]).toMatchObject({ scripts: 2, unreadScripts: 2, twoByteScripts: 0, twoByteExcessMb: 0 });
  });
});

describe("profile-serve's package attribution", () => {
  it("names the package of a URL, a POSIX path and a Windows path alike", () => {
    expect(packageOfScript("node:fs")).toBe("node (built-in)");
    expect(packageOfScript("file:///opt/app/node_modules/.pnpm/zod@4/node_modules/zod/v4/index.js")).toBe("zod");
    expect(packageOfScript("/opt/app/node_modules/@langchain/core/dist/index.cjs")).toBe("@langchain/core");
    expect(packageOfScript("C:\\app\\node_modules\\undici\\lib\\fetch.js")).toBe("undici");
    expect(packageOfScript("file:///C:/app/node_modules/undici/lib/fetch.js")).toBe("undici");
    expect(packageOfScript(pathToFileURL(join(root, "scripts", "profile-serve.mjs")).href)).toBe("tavi-monorepo");
  });

  it("reads a file URL as the system that named it, not as this machine", () => {
    expect(pathOfFileUrl("file:///opt/app/x.js")).toBe("/opt/app/x.js");
    expect(pathOfFileUrl("file:///C:/app/x.js")).toBe("C:\\app\\x.js");
    expect(pathOfFileUrl("file://server/share/x.js")).toBe("\\\\server\\share\\x.js");
  });

  it("keeps this machine's folders out of the largest strings' previews", () => {
    const long = `${root}/${"x".repeat(80)}`;
    const snapshot = {
      snapshot: {
        meta: {
          node_fields: ["type", "name", "id", "self_size", "edge_count"],
          node_types: [["hidden", "string"]],
          edge_fields: ["type", "name_or_index", "to_node"],
          edge_types: [["internal"]],
        },
      },
      strings: ["", long],
      nodes: [1, 1, 1, 4096, 0],
      edges: [],
    };
    const [largest] = stringAttribution(snapshot).other.largest;
    expect(largest?.preview.startsWith("<repo>/")).toBe(true);
    expect(largest?.preview).not.toContain(root.slice(0, 12));
  });
});

describe("profile-serve's memory by mapping", () => {
  /** A recorded smaps, cut down: one mapping of each kind an owner on Linux arm64 has, with their sizes. */
  const mapping = (range: string, perms: string, path: string, rssKb: number, sizeKb = rssKb): string =>
    `${range} ${perms} 00000000 00:00 0 ${path}\nSize: ${sizeKb} kB\nRss: ${rssKb} kB\nPss: ${Math.round(rssKb / 2)} kB\nAnonymous: 0 kB`;
  const smaps = [
    mapping("00400000-06680000", "r-xp", "/usr/local/bin/node", 32448, 100864),
    mapping("2c3c2000-2c59b000", "rw-p", "[heap]", 1892),
    mapping("abfa00000-abfa40000", "rw-p", "", 256),
    mapping("10006cc0000-10006cd9000", "rw-p", "", 100),
    mapping("ffff70003000-ffff7003f000", "rwxp", "", 240),
    mapping("ffff80000000-ffff80021000", "rw-p", "", 132),
    mapping("ffff80021000-ffff84000000", "---p", "", 0),
    mapping("ffff85d30000-ffff85d40000", "---p", "", 0),
    mapping("ffff85d40000-ffff86540000", "rw-p", "", 48, 8192),
    mapping("ffff90000000-ffff90200000", "r-xp", "/app/node_modules/better-sqlite3/build/Release/better_sqlite3.node", 900),
    mapping("ffff91000000-ffff91100000", "r-xp", "/usr/lib/aarch64-linux-gnu/libc.so.6", 700),
    mapping("fffff0000000-fffff0021000", "rw-p", "[stack]", 132),
  ].join("\n");

  it("parses each mapping and groups them by what they are", () => {
    const mappings = parseSmaps(smaps);
    expect(mappings).toHaveLength(12);
    expect(mappings[0]).toMatchObject({ perms: "r-xp", path: "/usr/local/bin/node", sizeKb: 100864, rssKb: 32448, pssKb: 16224 });
    const groups = Object.fromEntries(rssByMapping(mappings, "node").map((group) => [group.kind, group]));
    expect(groups["node binary"]?.rssMb).toBe(31.69);
    expect(groups["malloc main arena ([heap])"]?.mappings).toBe(1);
    expect(groups["V8 heap pages (anonymous, 256 KiB)"]?.mappings).toBe(1);
    expect(groups["anonymous, other"]?.mappings).toBe(1);
    expect(groups["V8 code (anonymous, executable)"]?.mappings).toBe(1);
    expect(groups["malloc arenas"]?.mappings).toBe(1);
    expect(groups["thread stacks"]?.mappings).toBe(1);
    expect(groups["add-on better_sqlite3.node"]?.mappings).toBe(1);
    expect(groups["shared libraries"]?.mappings).toBe(1);
    expect(groups["main thread stack"]?.mappings).toBe(1);
    // Memory after a large no-access reservation is not a thread's stack, whatever its size.
    const afterReservation = parseSmaps(
      [mapping("7f0000000000-7f0004000000", "---p", "", 0), mapping("7f0004000000-7f0004400000", "rw-p", "", 4096)].join("\n"),
    );
    expect(rssByMapping(afterReservation).map((group) => group.kind)).toEqual(["V8 heap pages (anonymous, 256 KiB)"]);
    // Mappings with nothing resident (the guards, the arena's reservation) are not listed.
    expect(Object.values(groups).every((group) => group.rssMb > 0)).toBe(true);
  });
});

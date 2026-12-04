import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { loadState, ownerEnvironment, parseSmapsRollup, smapsRollupSummary, summarize, UNIT_FLAGS } from "../scripts/profile-serve.mjs";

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
    expect(unit["NODE_OPTIONS"]).toMatch(/--import=file:.*gc-preload\.mjs/);
    expect(unit["TAVI_PROFILE_CONTROL"]).toBe("/control");
  });

  it("runs the owner with the flags the low-memory service unit writes", () => {
    const unit = readFileSync(join(root, "apps", "cli", "src", "features", "service", "unit.ts"), "utf8");
    for (const flag of UNIT_FLAGS.nodeOptions) expect(unit).toContain(`NODE_OPTIONS=${flag}`);
    for (const [name, value] of Object.entries(UNIT_FLAGS.env)) expect(unit).toContain(`${name}=${value}`);
  });
});

describe.skipIf(process.platform === "win32")("profile-serve's preload", () => {
  it("collects on SIGUSR2 and writes the memory figures where the request says", async () => {
    const control = directories.create();
    const out = join(control, "gc.json");
    const preload = pathToFileURL(join(root, "scripts", "profile", "gc-preload.mjs")).href;
    const child = spawn(process.execPath, ["--import", preload, "-e", "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"], {
      env: { ...process.env, TAVI_PROFILE_CONTROL: control },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      await new Promise<void>((ready) => child.stdout.once("data", () => ready()));
      writeFileSync(join(control, "request.json"), JSON.stringify({ action: "gc", out }));
      child.kill("SIGUSR2");
      const deadline = Date.now() + 10_000;
      while (!existsSync(out) && Date.now() < deadline) await new Promise((wait) => setTimeout(wait, 50));
      const written = JSON.parse(readFileSync(out, "utf8"));
      expect(written.memoryUsage.heapUsed).toBeGreaterThan(0);
      expect(written.heapStatistics.heap_size_limit).toBeGreaterThan(0);
      expect(existsSync(`${out}.partial`)).toBe(false);
    } finally {
      child.kill("SIGTERM");
    }
  }, 20_000);
});

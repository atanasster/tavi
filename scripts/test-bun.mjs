#!/usr/bin/env node
/**
 * End-to-end smoke test verifying `tavi serve --low-memory` running under Bun
 * with the `bun:sqlite` adapter, IPC client, tool calls, and live backup.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bunCheck = spawnSync("bun", ["--version"], { encoding: "utf8" });
if (bunCheck.status !== 0) {
  process.stderr.write("test-bun: bun is not installed on PATH; skipping.\n");
  process.exit(0);
}

const outDir = join(tmpdir(), `tavi-bun-smoke-${Date.now()}`);
try {
  const res = spawnSync(
    process.execPath,
    [
      join(root, "scripts", "profile-serve.mjs"),
      "--runtime",
      "bun",
      "--label",
      "smoke",
      "--iterations",
      "1",
      "--serve-arg=--low-memory",
      "--tool-profile",
      "compact",
      "--prompt-preset",
      "compact",
      "--out-dir",
      outDir,
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (res.status !== 0) {
    process.exitCode = res.status ?? 1;
  } else {
    const reportPath = join(outDir, "smoke.json");
    if (!existsSync(reportPath)) {
      throw new Error("Bun smoke test did not produce smoke.json");
    }
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const runtime = report.runs?.[0]?.doctorRuntime;
    if (runtime?.engine !== "bun") {
      throw new Error(`Expected doctor.runtime.engine === "bun", got ${JSON.stringify(runtime)}`);
    }
    if (runtime?.persistenceMode !== "in-process") {
      throw new Error(`Expected persistenceMode === "in-process", got ${JSON.stringify(runtime)}`);
    }
    process.stdout.write(
      `test-bun: passed (bun ${runtime.version}, ${report.median.idleRssMb} MB idle RSS, ${report.median.firstTurnTools} tools)\n`,
    );
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

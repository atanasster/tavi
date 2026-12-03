import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

const directories = temporaryDirectories({ prefix: "tavi-slice-" });
afterEach(() => directories.cleanup());

describe("profile-serve --slice", () => {
  it("sums a device slice log up as each stage's p50 and p95, past a torn line, with no owner started", () => {
    const log = join(directories.create(), "slice.jsonl");
    const turns = [
      { transcriptMs: 100, admittedMs: 120, firstDeltaMs: 900, doneMs: 3000 },
      { transcriptMs: 200, admittedMs: 220, firstDeltaMs: 800, firstSpeechMs: 1500, doneMs: 2500 },
    ];
    writeFileSync(log, `${turns.map((turn) => JSON.stringify(turn)).join("\n")}\n{"transcriptMs": 3`);
    const out = execFileSync(process.execPath, [join(import.meta.dirname, "..", "scripts", "profile-serve.mjs"), "--slice", log], {
      encoding: "utf8",
    });
    expect(out).toContain("(2 turns)");
    for (const row of [
      "| transcriptMs | 100 | 200 | 2 |",
      "| admittedMs | 120 | 220 | 2 |",
      "| firstDeltaMs | 800 | 900 | 2 |",
      "| firstSpeechMs | 1500 | 1500 | 1 |",
      "| doneMs | 2500 | 3000 | 2 |",
    ])
      expect(out).toContain(row);
  });
});

describe("profile-serve's options", () => {
  const script = join(import.meta.dirname, "..", "scripts", "profile-serve.mjs");
  const refusal = (args: readonly string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("refuses a watched process that is no process id, and a slowed stub beside a real model server", () => {
    const notPid = refusal(["--watch-pid", "llama"]);
    expect(notPid.status).not.toBe(0);
    expect(notPid.stderr).toContain("--watch-pid takes a process id");
    const slowed = refusal(["--model-url", "http://127.0.0.1:9/v1", "--decode-ms-per-token", "40"]);
    expect(slowed.status).not.toBe(0);
    expect(slowed.stderr).toContain("with --model-url the server sets the pace");
  });
});

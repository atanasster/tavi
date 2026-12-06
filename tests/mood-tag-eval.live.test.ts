import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { VOICE_MAX_OUTPUT_TOKENS } from "@tavi/contracts";
import { delay } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import {
  replayed,
  llamaServerStream,
  type MoodTagRun,
  type MoodTagUnderTest,
  parseCases,
  runCase,
  summarize,
} from "../evals/display/mood-tag.js";
import { VOICE_SYSTEM_PROMPT } from "../packages/agent-host/src/prompts/system-prompt.js";
import { MOOD_TAG_INSTRUCTION, MoodTagReader, SpeechChunker } from "../packages/builtin/device/src/speech.js";

/**
 * The mood-tag eval on real models (evals/display/README.md): each GGUF in `MOOD_TAG_MODELS` (comma-separated paths)
 * served by its own `llama-server`, or the one server at `MOOD_TAG_SERVER` (its `/v1` URL); every case sampled
 * `MOOD_TAG_SAMPLES` times (3 unless set), or the replies saved in the results files `MOOD_TAG_RESCORE` names, scored
 * again against the reader as it is now; the model is asked not to think, as a voice turn asks it, unless `MOOD_TAG_THINKING=on`. It fails if any tag reaches speech, and writes each model's runs to
 * `evals/display/results/`. Needs `TAVI_REAL_TESTS=1`.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const models = (process.env["MOOD_TAG_MODELS"] ?? "").split(",").filter((path) => path.trim() !== "");
const server = process.env["MOOD_TAG_SERVER"];
const samples = Number(process.env["MOOD_TAG_SAMPLES"] ?? "3");
const rescore = (process.env["MOOD_TAG_RESCORE"] ?? "").split(",").filter((path) => path.trim() !== "");
const thinking = process.env["MOOD_TAG_THINKING"] === "on";
const llamaServer = process.env["LLAMA_SERVER"] ?? "llama-server";
const cases = parseCases(JSON.parse(readFileSync(join(root, "evals", "display", "mood-tag-cases.json"), "utf8")));
const under: MoodTagUnderTest = {
  reader: () => new MoodTagReader(),
  chunker: (language) => new SpeechChunker(language, { detect: true }),
  systemPrompt: `${VOICE_SYSTEM_PROMPT}\n\n${MOOD_TAG_INSTRUCTION}`,
};
const children = new Set<ChildProcess>();

afterAll(() => {
  for (const child of children) child.kill();
});

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address !== null ? done(address.port) : fail(new Error("no port"))));
    });
  });
}

/** A `llama-server` serving `model`, once it answers healthy: its `/v1` URL, and how to stop it. */
async function serve(model: string): Promise<{ readonly url: string; readonly stop: () => void }> {
  const port = await freePort();
  const child = spawn(llamaServer, ["-m", model, "--host", "127.0.0.1", "--port", String(port), "-c", "8192"], { stdio: "ignore" });
  children.add(child);
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`llama-server exited ${child.exitCode} for ${model}`);
    const healthy = await fetch(`http://127.0.0.1:${port}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) {
      return {
        url: `http://127.0.0.1:${port}/v1`,
        stop: () => {
          child.kill();
          children.delete(child);
        },
      };
    }
    await delay(500);
  }
  throw new Error(`llama-server did not come up for ${model}`);
}

/** Fails with what reached speech, if anything did. */
function expectNoLeaks(label: string, runs: readonly MoodTagRun[]): void {
  expect(
    runs.filter((run) => run.leaks.length > 0).map((run) => ({ id: run.id, leaks: run.leaks })),
    `${label}: tags reached speech`,
  ).toEqual([]);
}

/** A results file's replies through the reader and chunker as they are now. */
async function rescored(path: string): Promise<void> {
  const saved = JSON.parse(readFileSync(path, "utf8")) as { model: string; runs: { id: string; sample: number; raw: string }[] };
  const runs: MoodTagRun[] = [];
  for (const run of saved.runs) {
    const entry = cases.find((candidate) => candidate.id === run.id);
    if (entry !== undefined) runs.push(await runCase(entry, run.sample, under, replayed(run.raw)));
  }
  process.stdout.write(`${saved.model} (rescored): ${JSON.stringify(summarize(runs))}\n`);
  expectNoLeaks(saved.model, runs);
}

async function evaluate(label: string, baseUrl: string): Promise<void> {
  const stream = llamaServerStream(baseUrl, VOICE_MAX_OUTPUT_TOKENS, { thinking });
  const runs: MoodTagRun[] = [];
  for (const entry of cases) for (let sample = 0; sample < samples; sample += 1) runs.push(await runCase(entry, sample, under, stream));
  const summary = summarize(runs);
  const startedAt = new Date().toISOString();
  const outDir = join(root, "evals", "display", "results");
  mkdirSync(outDir, { recursive: true });
  const path = join(
    outDir,
    `mood-tag-${label.replace(/[^\w.-]/g, "_")}${thinking ? "" : "-nothink"}-${startedAt.replaceAll(":", "-")}.json`,
  );
  writeFileSync(path, `${JSON.stringify({ model: label, startedAt, samples, thinking, summary, runs }, null, 2)}\n`);
  process.stdout.write(`${label}: ${JSON.stringify(summary)}\n  ${path}\n`);
  expectNoLeaks(label, runs);
}

describe.runIf(rescore.length > 0)("mood-tag eval (rescored)", () => {
  for (const path of rescore) it(basename(path), async () => rescored(path));
});

describe.runIf(models.length > 0 || server !== undefined)("mood-tag eval (live)", () => {
  if (server !== undefined) it(`at ${server}`, async () => evaluate(basename(server), server), 3_600_000);
  for (const model of models) {
    it(basename(model), async () => {
      // One model in memory at a time: its server stops before the next one starts.
      const served = await serve(model);
      try {
        await evaluate(basename(model), served.url);
      } finally {
        served.stop();
      }
    }, 3_600_000);
  }
});

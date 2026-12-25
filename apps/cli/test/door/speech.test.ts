import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ConfinedLaunch } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { openDoorSpeech, readSpeechSetup, speechDirectory, type DoorSpeechOptions } from "../../src/features/door/speech.js";
import { directories, running, serving } from "../support/door-home.js";

const FILES = {
  recogniser: { encoder: "encoder.onnx", decoder: "decoder.onnx", joiner: "joiner.onnx", tokens: "tokens.txt" },
  detector: "vad.onnx",
  voices: { bg: { model: "bg.onnx", tokens: "bg.txt", lengthScale: 1.1 } },
};
/** Any file will do for an engine that is never started. */
const engine = fileURLToPath(import.meta.url);

/** A data directory whose speech folder holds this `speech.json`, and the files `FILES` names. */
function withSpeech(content: unknown = FILES): string {
  const directory = realpathSync(directories.create());
  const folder = speechDirectory(directory);
  mkdirSync(folder, { recursive: true });
  for (const name of ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt", "vad.onnx", "bg.onnx", "bg.txt"])
    writeFileSync(join(folder, name), "");
  writeFileSync(join(folder, "speech.json"), typeof content === "string" ? content : JSON.stringify(content));
  return directory;
}

async function open(dataDirectory: string, options: Partial<DoorSpeechOptions> = {}) {
  const log: string[] = [];
  const launches: ConfinedLaunch[] = [];
  const speech = await openDoorSpeech({
    dataDirectory,
    log: (line) => log.push(line),
    platform: "linux",
    checkSandbox: async () => ({ tier: "full" }),
    // Never starts one: what the child would be held to is what is looked at.
    confinement: {
      wrap: (launch) => {
        launches.push(launch);
        throw new Error("not in this test");
      },
    },
    engine,
    ...options,
  });
  if (speech !== undefined) running.push(speech.close);
  return { speech, log, launches };
}

describe("speech at the door", () => {
  it("is set up by a file that names the models beside it, and is nobody's business until then", async () => {
    expect(await open(directories.create())).toMatchObject({ speech: undefined, log: [] });
    const folder = speechDirectory(withSpeech());
    expect(readSpeechSetup(folder)).toEqual({
      recogniser: {
        encoder: join(folder, "encoder.onnx"),
        decoder: join(folder, "decoder.onnx"),
        joiner: join(folder, "joiner.onnx"),
        tokens: join(folder, "tokens.txt"),
      },
      detector: join(folder, "vad.onnx"),
      voices: { bg: { model: join(folder, "bg.onnx"), tokens: join(folder, "bg.txt"), lengthScale: 1.1 } },
      threads: 2,
    });
  });

  it("says why there is none, and starts nothing", async () => {
    const refused: readonly (readonly [unknown, Partial<DoorSpeechOptions>, RegExp])[] = [
      ["{", {}, /speech\.json cannot be read/],
      [{ ...FILES, detector: "../../credentials/key" }, {}, /speech\.json cannot be read: [\s\S]*plain file name/],
      [FILES, { platform: "win32" }, /macOS and Linux only/],
      [FILES, { checkSandbox: async () => ({ tier: "nested" }) }, /the sandbox does not run here: it did not work/],
      [
        FILES,
        { checkSandbox: async () => ({ tier: "unavailable", cause: "no bwrap", fix: "install it" }) },
        /no bwrap \(fix: install it\)/,
      ],
    ];
    for (const [content, options, why] of refused) {
      const { speech, log, launches } = await open(withSpeech(content), options);
      expect(speech).toBeUndefined();
      expect(log).toHaveLength(1);
      expect(log[0]).toMatch(why);
      expect(launches).toEqual([]);
    }
  });

  it("holds its child to the models and the engine: nothing else of the data directory, no writes, no network", async () => {
    const directory = withSpeech();
    const { speech, log, launches } = await open(directory);
    expect(log).toEqual(["door: speech: not in this test"]);
    const [launch] = launches;
    if (launch === undefined) return expect.fail("not asked for");
    expect(launch.policy).toMatchObject({ denyRead: [directory], allowWrite: [], domains: [], nested: false });
    const inside = launch.policy.allowRead.filter((path) => path.startsWith(directory));
    expect(inside.length).toBeGreaterThan(0);
    for (const path of inside) expect(path.startsWith(speechDirectory(directory)), path).toBe(true);
    // What the sandbox is told is kept outside the data directory, which the door may not write, and goes with it.
    expect(launch.policyFile.startsWith(directory)).toBe(false);
    expect(existsSync(dirname(launch.policyFile))).toBe(true);
    await speech?.close();
    expect(existsSync(dirname(launch.policyFile))).toBe(false);
  });

  it("starts nothing once the door stops, however long the sandbox is looked at", async () => {
    const stopping = new AbortController();
    const opening = open(withSpeech(), { stopped: stopping.signal, checkSandbox: async () => await new Promise(() => undefined) });
    stopping.abort();
    expect(await opening).toMatchObject({ speech: undefined, log: [], launches: [] });
  });

  it("outlives a clean of the temporary folder", async () => {
    const { launches } = await open(withSpeech(), {
      timing: { startMs: 1_000, answerMs: 1_000, backoffMs: 20, backoffMostMs: 20, stableMs: 1_000 },
    });
    const folder = dirname(launches[0]?.policyFile ?? expect.fail("not asked for"));
    rmSync(folder, { recursive: true });
    await waitFor(() => launches.length > 2);
    expect(existsSync(folder)).toBe(true);
  });

  it("is never what keeps the door from its boards", async () => {
    const directory = withSpeech("{");
    const { said, stop, exit } = serving(directory);
    await waitFor(() => said().includes("door: no speech:"));
    stop();
    expect(await exit).toBe(0);
  });
});

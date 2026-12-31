import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeLinkFrame, type ConfinedLaunch } from "@tavi/contracts";
import { delay, needsPosix, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { describe, expect, it } from "vitest";

import type { Espeak } from "../../src/features/door/espeak.js";
import { speechDirectory } from "../../src/features/door/speech-files.js";
import { keepDoorSpeech, openDoorSpeech, readSpeechSetup, type DoorSpeechOptions } from "../../src/features/door/speech.js";
import { directories, greenhouse, joined, running, serving } from "../support/door-home.js";

const FILES = {
  recogniser: { encoder: "encoder.onnx", decoder: "decoder.onnx", joiner: "joiner.onnx", tokens: "tokens.txt" },
  detector: "vad.onnx",
  voices: { bg: { model: "bg.onnx", tokens: "bg.txt", lengthScale: 1.1 } },
};
/** Any file will do for an engine that is never started. */
const engine = fileURLToPath(import.meta.url);

/** A data directory whose speech folder holds this `speech.json`, and the files `FILES` names. */
function withSpeech(content: unknown = FILES, directory = realpathSync(directories.create())): string {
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
    espeak: () => ({ program: "/bin/sh" }),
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
      moreVoices: {},
      threads: 2,
    });
  });

  it("reads of a model what it is made of: weights beside the encoder, and the phonemes a voice was trained on", async () => {
    const directory = withSpeech({
      ...FILES,
      recogniser: { ...FILES.recogniser, weights: "encoder.weights" },
      voices: { en: { ...FILES.voices.bg, phonemes: "en-gb" } },
      moreVoices: { ivan: { ...FILES.voices.bg, lang: "bg" } },
    });
    const folder = speechDirectory(directory);
    writeFileSync(join(folder, "encoder.weights"), "");
    expect(readSpeechSetup(folder)).toMatchObject({
      recogniser: { weights: join(folder, "encoder.weights") },
      voices: { en: { phonemes: "en-gb" } },
      moreVoices: { ivan: { lang: "bg", model: join(folder, "bg.onnx"), tokens: join(folder, "bg.txt") } },
    });
    const { launches } = await open(directory);
    expect(launches[0]?.policy.allowRead).toContain(join(folder, "encoder.weights"));
    withSpeech({ ...FILES, voices: { en: { ...FILES.voices.bg, phonemes: "--path=/" } } }, directory);
    expect(() => readSpeechSetup(folder)).toThrow(/a voice of espeak-ng/);
  });

  it("speaks with the espeak-ng it finds, and only hears without one or without a voice", async () => {
    const found = await open(withSpeech());
    expect([found.speech?.say !== undefined, found.launches[0]?.policy.allowRead.includes(realpathSync("/bin/sh"))]).toEqual([true, true]);
    const without = await open(withSpeech(), { espeak: () => undefined });
    expect([without.speech !== undefined, without.speech?.say]).toEqual([true, undefined]);
    expect(without.log[0]).toBe("door: boards are heard and not answered aloud: espeak-ng is not installed (`sudo apt install espeak-ng`)");
    expect((await open(withSpeech({ ...FILES, voices: {} }))).speech?.say).toBeUndefined();
    const named = withSpeech({ ...FILES, phonemiser: { program: "/bin/ls" } });
    expect((await open(named, { espeak: () => expect.fail("not looked for") })).speech?.say).toBeDefined();
    // One it names that has gone costs the voice at most, and never the hearing.
    const gone = withSpeech({ ...FILES, phonemiser: { program: "/nowhere/espeak-ng" } });
    expect((await open(gone)).speech?.say).toBeDefined();
    const deaf = await open(gone, { espeak: () => undefined });
    expect([deaf.speech !== undefined, deaf.speech?.say]).toEqual([true, undefined]);
    expect(deaf.log[0]).toBe("door: /nowhere/espeak-ng, which speech.json names for espeak-ng, is not there");
  });

  it("says why there is none, and starts nothing", async () => {
    const refused: readonly (readonly [unknown, Partial<DoorSpeechOptions>, RegExp])[] = [
      ["{", {}, /speech\.json cannot be read/],
      [{ ...FILES, detector: "../../credentials/key" }, {}, /speech\.json cannot be read: [\s\S]*plain file name/],
      [FILES, { platform: "win32" }, /macOS and Linux only/],
      [{ voices: FILES.voices }, {}, /only voices were set up, so no board can be heard \(`tavi setup speech`, without --voices, lists/],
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

  it("is taken up as it is set up, changed and taken away, with nothing started again", async () => {
    const directory = realpathSync(directories.create());
    const log: string[] = [];
    const changes: boolean[] = [];
    let espeak: Espeak | undefined;
    const kept = keepDoorSpeech({
      dataDirectory: directory,
      log: (line) => log.push(line),
      platform: "linux",
      checkSandbox: async () => ({ tier: "full" }),
      confinement: {
        wrap: () => {
          throw new Error("not in this test");
        },
      },
      engine,
      espeak: () => espeak,
      lookMs: 10,
      onChange: () => changes.push(kept.now()?.say !== undefined),
    });
    running.push(kept.close);
    await delay(50);
    expect([kept.now(), log, changes]).toEqual([undefined, [], []]);
    withSpeech("{", directory);
    await waitFor(() => log.length === 1);
    await delay(50);
    expect(log).toHaveLength(1);
    withSpeech(FILES, directory);
    await waitFor(() => changes.length === 1);
    const first = kept.now();
    // espeak-ng is installed: it speaks from then on.
    espeak = { program: "/bin/sh" };
    await waitFor(() => changes.length === 3);
    expect(changes).toEqual([false, false, true]);
    expect(kept.now()).not.toBe(first);
    await expect(first?.hear(new Int16Array(1))).rejects.toThrow("speech is closed");
    rmSync(join(speechDirectory(directory), "speech.json"));
    await waitFor(() => kept.now() === undefined);
    await kept.close();
    withSpeech(FILES, directory);
    await delay(50);
    expect(kept.now()).toBeUndefined();
  });

  it("goes on looking when speech.json is nothing it can read", async () => {
    const directory = withSpeech();
    const path = join(speechDirectory(directory), "speech.json");
    rmSync(path);
    mkdirSync(path);
    const log: string[] = [];
    const kept = keepDoorSpeech({
      dataDirectory: directory,
      log: (line) => log.push(line),
      platform: "linux",
      espeak: () => ({ program: "/bin/sh" }),
      checkSandbox: async () => ({ tier: "nested" }),
      lookMs: 10,
      onChange: () => {},
    });
    running.push(kept.close);
    await waitFor(() => log.length === 1);
    await delay(50);
    expect(log).toEqual([expect.stringMatching(/speech\.json cannot be read: E/)]);
    rmSync(path, { recursive: true });
    withSpeech(FILES, directory);
    await waitFor(() => log.length > 1);
    expect(log[1]).toContain("the sandbox does not run here");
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

describe.skipIf(needsPosix(import.meta.url))("a sentence said to a board", () => {
  it("is what the person said in the chat of its device, and is answered on its screen and aloud", async () => {
    const home = await greenhouse(createFixtureModel({ turns: [{ text: "And to you." }] }), undefined, (directory) => {
      const voice = { model: "bg.onnx", tokens: "bg.txt", noiseScale: 0.5 };
      const program = fileURLToPath(new URL("../../../../packages/speech/test/fixtures/phonemes.sh", import.meta.url));
      withSpeech({ ...FILES, voices: { bg: voice, en: voice }, phonemiser: { program } }, directory);
      return {
        speech: {
          platform: "linux",
          checkSandbox: async () => ({ tier: "full" }),
          // A stand-in, unconfined: loud enough, it hears "Good morning."
          engine: fileURLToPath(new URL("../../../../packages/speech/test/fixtures/fake-engine.mjs", import.meta.url)),
          confinement: { wrap: ({ argv: [command = "", ...args] }) => ({ command, args, env: { PATH: "/usr/bin:/bin" } }) },
        },
      };
    });
    const board = await joined(home, "desk", [
      { cap: "audio.in", id: "mic", rate: 16_000, echo: "none" },
      { cap: "text" },
      { cap: "input", id: "talk", control: "talk" },
      { cap: "audio.out", id: "speaker", rate: 16_000 },
    ]);
    const { frames } = board;
    const listens = () => board.messages.flatMap((message) => (message.type === "listen" ? [message["on"]] : []));
    const sound = new Uint8Array(new Int16Array(320).fill(3_200).buffer);
    // The door may still be opening its speech: a press before then is not listened to.
    await waitFor(async () => {
      board.send({ type: "input", id: "talk", event: "release", ageMs: 0, heldMs: 0 });
      board.send({ type: "input", id: "talk", event: "press", ageMs: 0 });
      await delay(100);
      return listens().at(-1) === true;
    });
    for (let tick = 0; tick < 25; tick += 1)
      board.socket.send(
        encodeLinkFrame({ channel: "sound-in", slot: board.slotOf("audio.in"), last: false, tick, ageMs: 0, ref: 0 }, sound),
      );
    board.send({ type: "input", id: "talk", event: "release", ageMs: 0, heldMs: 600 });
    const words = () => board.messages.flatMap((message) => (message.type === "reply" ? [message["text"]] : [])).join("");
    await waitFor(() => words().includes("And to you."), 20_000);
    expect(listens().at(-1)).toBe(false);
    const { tasks, transcripts } = home.runtime.store.asPort().repositories;
    const { entries } = await transcripts.page((await tasks.list(10))[0]?.taskId ?? "", { limit: 10 });
    expect(JSON.stringify(entries)).toContain("Good morning.");
    await waitFor(() => frames.at(-1)?.header.last === true, 20_000);
    // The stand-in's voice is one loud note; what says that no more follows is silence.
    const loud = frames.map(({ payload }) => payload.some((byte) => byte !== 0));
    expect([
      loud[0],
      loud.at(-1),
      frames.every(({ header }) => header.channel === "sound-out" && header.slot === board.slotOf("audio.out")),
    ]).toEqual([true, false, true]);
  });
});

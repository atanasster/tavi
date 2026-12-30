import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { delay, needsPosix, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { speechDirectory } from "../../src/features/door/speech-files.js";
import { createOwnerVoice, type OwnerVoice, type OwnerVoiceOptions } from "../../src/features/speech/owner-voice.js";
import { directories } from "../support/door-home.js";

const fixture = (name: string): string => fileURLToPath(new URL(`../../../../packages/speech/test/fixtures/${name}`, import.meta.url));
const VOICE = { model: "bg.onnx", tokens: "bg.txt", noiseScale: 0.5 };
/** What `tavi setup speech --yes` leaves: what hears, and a voice for each language and one by name. */
const FILES = {
  recogniser: { encoder: "encoder.onnx", decoder: "decoder.onnx", joiner: "joiner.onnx", tokens: "tokens.txt" },
  detector: "vad.onnx",
  voices: { bg: VOICE, en: VOICE },
  moreVoices: { ivan: { ...VOICE, lang: "bg" } },
};

const running: OwnerVoice[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map(async ({ close }) => await close()));
});

/** A data directory with this `speech.json` (none for null), and a voice on the stand-in engine, started unconfined. */
function voice(content: unknown = FILES, over: Partial<OwnerVoiceOptions> = {}) {
  const dataDirectory = realpathSync(directories.create());
  const folder = speechDirectory(dataDirectory);
  mkdirSync(folder, { recursive: true });
  for (const name of ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt", "vad.onnx", "bg.onnx", "bg.txt"])
    writeFileSync(join(folder, name), "");
  if (content !== null) writeFileSync(join(folder, "speech.json"), typeof content === "string" ? content : JSON.stringify(content));
  const log: string[] = [];
  const started: Record<string, unknown>[] = [];
  const speaks = createOwnerVoice({
    dataDirectory,
    log: (line) => log.push(line),
    platform: "linux",
    checkSandbox: async () => ({ tier: "full" }),
    confinement: () => ({
      wrap: ({ argv: [command = "", ...args] }) => {
        started.push(JSON.parse(args[1] ?? "{}") as Record<string, unknown>);
        return { command, args, env: { PATH: "/usr/bin:/bin" } };
      },
    }),
    espeak: () => ({ program: fixture("phonemes.sh") }),
    installed: () => true,
    engine: fixture("fake-engine.mjs"),
    ...over,
  });
  running.push(speaks);
  /** Whether a child that was given this folder's models still runs. */
  const alive = (): boolean => spawnSync("pgrep", ["-f", folder]).status === 0;
  return { speaks, log, started, alive, folder };
}

describe.skipIf(needsPosix(import.meta.url))("the owner's voice", () => {
  it("starts nothing until something is to be said, then speaks with no recogniser at the voice's own rate", async () => {
    const { speaks, started, alive } = voice();
    expect(speaks.voices()).toEqual([{ lang: "bg" }, { lang: "en" }, { lang: "bg", name: "ivan" }]);
    expect(await speaks.missing("bg", "ivan")).toEqual([]);
    expect(await speaks.mostAtOnce()).toBe(2_000);
    await delay(50);
    expect([started.length, alive()]).toEqual([0, false]);
    const said = await speaks.say("one, two", "en");
    // The stand-in's voice is 200 samples a phoneme at its own 32 kHz: none were taken out for a board.
    expect([said.rate, said.clauses.map(({ length }) => length)]).toEqual([32_000, [200 * "en-us:ONE,".length, 200 * "en-us:TWO".length]]);
    expect(started).toHaveLength(1);
    expect([started[0]?.["recogniser"], started[0]?.["detector"]]).toEqual([undefined, undefined]);
    expect(alive()).toBe(true);
    // By name, when that voice speaks the language.
    expect((await speaks.say("да.", "bg", { voice: "ivan" })).clauses).toHaveLength(1);
    expect(started).toHaveLength(1);
  });

  it("says one text at a time, and the next after one that could not be said", async () => {
    const { speaks, started } = voice();
    const all = await Promise.allSettled([speaks.say("one", "en"), speaks.say("stuck", "en"), speaks.say("two, three", "en")]);
    expect(all.map(({ status }) => status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(all[2]).toMatchObject({ value: { clauses: [{ length: 200 * "en-us:TWO,".length }, { length: 200 * "en-us:THREE".length }] } });
    expect(started).toHaveLength(1);
  });

  it("ends its child after a quiet while, and starts one again when asked", async () => {
    const { speaks, started, alive } = voice(FILES, { quietMs: 150 });
    await speaks.say("one", "en");
    await waitFor(() => !alive());
    await speaks.say("two", "en");
    expect(started).toHaveLength(2);
  });

  it("drops at once what a stopped turn was saying or waiting to say, and leaves no child behind when it closes", async () => {
    const { speaks, alive } = voice();
    const long = Array.from({ length: 150 }, () => "word").join(", ");
    const begun = Date.now();
    expect((await speaks.say(long, "en")).clauses).toHaveLength(150);
    const whole = Date.now() - begun;
    // Stopped while it is being said: the rest is not waited for.
    const stopped = new AbortController();
    const from = Date.now();
    const saying = speaks.say(long, "en", { signal: stopped.signal });
    // One behind it, stopped while it waits its turn.
    const behind = new AbortController();
    const waiting = speaks.say(long, "en", { signal: behind.signal });
    behind.abort(new Error("the one behind was stopped"));
    await expect(waiting).rejects.toThrow("the one behind was stopped");
    setTimeout(() => stopped.abort(new Error("the turn was stopped")), whole / 10);
    await expect(saying).rejects.toThrow("the turn was stopped");
    // The next is said once the dropped one is out of the way, well before it would have ended.
    expect((await speaks.say("two", "en")).clauses).toHaveLength(1);
    expect(Date.now() - from).toBeLessThan(whole * 0.8);
    await speaks.close();
    expect(alive()).toBe(false);
    await expect(speaks.say("three", "en")).rejects.toThrow("closed");
  });

  it("starts anew on voices set up since, ends a quiet child even after a text it could not take, and none outlives a close", async () => {
    const { speaks, started, alive, folder } = voice(FILES, { quietMs: 150 });
    await speaks.say("one", "en");
    writeFileSync(join(folder, "speech.json"), JSON.stringify({ voices: { en: VOICE } }));
    await speaks.say("two", "en");
    expect(started.map((setup) => Object.keys(setup["voices"] as object))).toEqual([["bg", "en"], ["en"]]);
    // What was set up cannot be read any more: the child that runs still ends when quiet.
    writeFileSync(join(folder, "speech.json"), "{");
    await expect(speaks.say("three", "en")).rejects.toThrow("cannot be read");
    await waitFor(() => !alive());
    // Closed while its engine is being opened: the text is refused, and the child does not stay.
    writeFileSync(join(folder, "speech.json"), JSON.stringify(FILES));
    const opening = speaks.say("four", "en");
    await speaks.close();
    await expect(opening).rejects.toThrow("closed");
    await waitFor(() => !alive());
  });

  it("says everything that is missing at once, each with what mends it", async () => {
    const bare = voice(null, {
      installed: () => false,
      espeak: () => undefined,
      checkSandbox: async () => ({ tier: "unavailable", cause: "no bwrap", fix: "install it" }),
    });
    expect(await bare.speaks.missing("bg")).toEqual([
      "the speech add-on is not installed: `tavi plugins install speech`",
      "no Bulgarian voice is set up: `tavi setup speech --voices --yes` fetches the voices (127 MB)",
      "espeak-ng, which the voices need, is not installed: `sudo apt install espeak-ng`",
      "the sandbox does not run here: no bwrap (fix: install it)",
    ]);
    expect(bare.speaks.voices()).toEqual([]);
    await expect(bare.speaks.say("one", "en")).rejects.toThrow("no voice is set up");
    expect(bare.started).toEqual([]);
    const english = voice({ voices: { en: VOICE }, moreVoices: { anna: { ...VOICE, lang: "en" } } });
    expect(await english.speaks.missing("en", "anna")).toEqual([]);
    expect(await english.speaks.missing("bg")).toHaveLength(1);
    // A voice with a name is no language's own: it speaks when asked for by it.
    const named = voice({ voices: { en: VOICE }, moreVoices: { ivan: { ...VOICE, lang: "bg" } } });
    expect(await named.speaks.missing("bg")).toEqual([
      "Bulgarian has no voice of its own here, only ones with a name: pass `voice` as one of ivan",
    ]);
    expect(await named.speaks.missing("bg", "ivan")).toEqual([]);
    expect(await english.speaks.missing("en", "ivan")).toEqual([
      'there is no English voice called "ivan": the English ones are anna, or leave `voice` out for the language\'s own',
    ]);
    expect((await voice("{").speaks.missing("en"))[0]).toMatch(/speech\.json cannot be read/);
    expect(await voice(FILES, { platform: "win32" }).speaks.missing("en")).toEqual([
      "speech runs on macOS and Linux only, not on this computer",
    ]);
    // A sandbox that does not run keeps the child from starting, and is the reason given.
    const unconfined = voice(FILES, { checkSandbox: async () => ({ tier: "nested" }) });
    await expect(unconfined.speaks.say("one", "en")).rejects.toThrow("the sandbox does not run here");
    expect(unconfined.started).toEqual([]);
  });
});

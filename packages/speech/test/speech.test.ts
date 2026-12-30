import { realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { delay, needsPosix, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { openSpeech, speechLaunch, type SaidSound, type Speech, type SpeechOptions, type SpeechSetup } from "../src/index.js";

const temp = temporaryDirectories({ prefix: "tavi-speech-" });
const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const opened: Speech[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map(async ({ close }) => await close()));
  temp.cleanup();
});

/** Speech on a stand-in engine, started as it is asked to be and unconfined. */
function speech({ encoder = "encoder", ...over }: Partial<SpeechOptions> & { readonly encoder?: string } = {}) {
  const directory = temp.create();
  const at = (name: string): string => {
    writeFileSync(join(directory, name), "");
    return join(directory, name);
  };
  const setup: SpeechSetup = {
    recogniser: { encoder: at(encoder), decoder: at("decoder"), joiner: at("joiner"), tokens: at("tokens") },
    detector: at("vad"),
    voices: {
      bg: { model: at("bg"), tokens: at("bg.txt"), phonemes: "bg-old", noiseScale: 0.5 },
      en: { model: at("en"), tokens: at("en.txt"), noiseScale: 0.5 },
    },
    moreVoices: { ivan: { lang: "bg", model: at("ivan"), tokens: at("ivan.txt"), phonemes: "bg-ivan", noiseScale: 0.5 } },
    phonemiser: { program: fixture("phonemes.sh") },
    threads: 1,
  };
  const log: string[] = [];
  const states: boolean[] = [];
  let starts = 0;
  const speaks = openSpeech({
    setup,
    engine: fixture("fake-engine.mjs"),
    confine: ({ argv: [command = "", ...args] }) => {
      starts += 1;
      return { command, args, env: { PATH: "/usr/bin:/bin", TAVI_TEST_LENGTHS: "1" } };
    },
    log: (line) => log.push(line),
    onState: (ready) => states.push(ready),
    ...over,
    timing: { backoffMs: 20, backoffMostMs: 40, ...over.timing },
  });
  opened.push(speaks);
  return { setup, log, states, speaks, starts: () => starts };
}

/** A turn: a tone this loud, between two silences. */
const sound = (loud: number): Int16Array =>
  Int16Array.from({ length: 4_096 }, (_, at) => (at >= 512 && at < 1_536 ? Math.round(loud * 32_000) : 0));

describe.skipIf(needsPosix(import.meta.url))("speech for the home's boards", () => {
  it("hears the words of a turn and their language, from a little before the voice to where it ends, and nothing in silence", async () => {
    const { speaks, states } = speech();
    // Asked while its models load.
    expect(speaks.ready()).toBe(false);
    // Up to the last window with a voice in it, a quarter of a second before it and half a second after.
    const samples = String(1_536 + 4_000 + 8_000);
    expect(await speaks.hear(sound(0.5))).toEqual({ text: `Добро утро. ${samples}`, lang: "bg", voicedMs: 96 });
    expect(await speaks.hear(sound(0.1))).toEqual({ text: `Good morning.${samples}`, lang: "en", voicedMs: 96 });
    // Of what came before the voice, no more than 600 ms.
    const late = new Int16Array(16_384 + 1_024).fill(3_200, 16_384);
    const held = String(4_000 + 9_600 + 1_024 + 8_000);
    expect(await speaks.hear(late)).toEqual({ text: `Good morning.${held}`, lang: "en", voicedMs: 1_088 });
    expect(await speaks.hear(sound(0))).toEqual({ text: "", lang: undefined });
    expect(states).toEqual([true]);
  });

  it("says a text clause by clause, with how much of it was said, what is wanted now before what is made ahead", async () => {
    const { speaks, log } = speech();
    const said: [string, SaidSound][] = [];
    const say = (name: string, text: string, lang: "bg" | "en", ahead = false) =>
      speaks.say(text, lang, (one) => said.push([name, one]), { ahead });
    const all = [say("first", "one, two", "en"), say("later", "four", "en", true), say("now", "да.", "bg")];
    await Promise.all(all.map(async ({ done }) => await done));
    expect(said.map(([name, { chars, last, samples }]) => [name, chars, last, samples.length])).toEqual([
      ["first", 4, false, 100 * "en-us:ONE,".length],
      ["first", 8, true, 100 * "en-us:TWO".length],
      ["now", 3, true, 100 * "bg-old:да.".length],
      ["later", 4, true, 100 * "en-us:FOUR".length],
    ]);
    expect(said[0]?.[1].samples[50]).toBe(16_384);
    // The engine wrote each to its error output, which may go nowhere.
    expect(log.join("\n")).not.toMatch(/ONE/);
    // One that cannot be said is told so, and the next is said.
    await expect(say("bad", "stuck", "en").done).rejects.toThrow("espeak-ng ended with 3");
    await expect(say("bad", "…", "en").done).rejects.toThrow("nothing to say");
    await expect(say("bad", "x".repeat(2_001), "en").done).rejects.toThrow("too long");
    await say("good", "five", "en").done;
    expect(said.at(-1)?.[0]).toBe("good");
  });

  it("says it in the voice that was asked for when that one speaks the language, and else in the language's own", async () => {
    const { speaks } = speech();
    const lengths: number[] = [];
    for (const [text, lang, voice] of [
      ["да.", "bg", "ivan"],
      ["да.", "bg", "maria"],
      ["да.", "bg", "constructor"],
      ["one", "en", "ivan"],
    ] as const)
      await speaks.say(text, lang, ({ samples }) => lengths.push(samples.length), { voice }).done;
    expect(lengths).toEqual(["bg-ivan:да.", "bg-old:да.", "bg-old:да.", "en-us:ONE"].map((said) => 100 * said.length));
  });

  it("says nothing of the marks the phonemiser leaves where a text changes language", async () => {
    const { speaks } = speech();
    const lengths: number[] = [];
    await speaks.say("mixed", "bg", ({ samples }) => lengths.push(samples.length)).done;
    expect(lengths).toEqual([100 * "bg-old:ONETWO THREE".length]);
  });

  it("speaks with no recogniser, at the voice's own rate when asked, and refuses to hear", async () => {
    const full = speech();
    const { recogniser: _recogniser, detector: _detector, ...voicesOnly } = full.setup;
    const { speaks, states } = speech({ setup: voicesOnly });
    const said: SaidSound[] = [];
    await speaks.say("one, two", "en", (one) => said.push(one), { ownRate: true }).done;
    // A tone of 200 samples for each phoneme at the voice's 32 kHz, none taken out.
    expect(said.map(({ samples, rate, last }) => [samples.length, rate, last])).toEqual([
      [200 * "en-us:ONE,".length, 32_000, false],
      [200 * "en-us:TWO".length, 32_000, true],
    ]);
    expect(said[0]?.samples[1]).toBe(16_384);
    // Asked as a board asks, it answers as to a board.
    await speaks.say("one", "en", (one) => said.push(one)).done;
    expect([said.at(-1)?.samples.length, said.at(-1)?.rate]).toEqual([100 * "en-us:ONE".length, undefined]);
    await expect(speaks.hear(sound(0.5))).rejects.toThrow("given no recogniser");
    expect([speaks.ready(), states]).toEqual([true, [true]]);
    // One named without the other is said, and nothing is started.
    expect(speechLaunch({ ...voicesOnly, detector: full.setup.detector ?? "" }, fixture("fake-engine.mjs"))).toEqual({
      missing: "a recogniser and a voice detector go together: one was named without the other",
    });
  });

  it("is sent nothing more of what it dropped", async () => {
    const { speaks } = speech();
    const said: string[] = [];
    const dropped = speaks.say("one, two, three", "en", () => said.push("dropped"));
    const begun = speaks.say("one, two, three", "en", () => {
      said.push("begun");
      begun.drop();
    });
    dropped.drop();
    await Promise.all([dropped.done, begun.done]);
    await speaks.say("four", "en", () => said.push("next")).done;
    expect(said).toEqual(["begun", "next"]);
  });

  it("loses the turn its child ends in, and hears the next", async () => {
    const { speaks, states, log, starts } = speech();
    const [crashed, waited] = [speaks.hear(sound(1)), speaks.hear(sound(0.5))];
    await expect(crashed).rejects.toThrow("SIGKILL");
    await expect(waited).rejects.toThrow("SIGKILL");
    expect(await speaks.hear(sound(0.5))).toMatchObject({ lang: "bg" });
    expect([starts(), states]).toEqual([2, [true, false, true]]);
    expect(log).toContain("speech: the speech engine stopped (SIGKILL); it is started again");
    // One that fails without ending loses its own turn alone.
    await expect(speaks.hear(sound(0.8))).rejects.toThrow("no memory left");
    expect(await speaks.hear(sound(0.1))).toMatchObject({ lang: "en" });
    expect(starts()).toBe(2);
  });

  it("hears no sound longer than a frame, whether it is ready or not, and goes on", async () => {
    const { speaks, starts } = speech({ timing: { answerMs: 200 } });
    const long = new Int16Array(4 * 1_024 * 1_024 + 1);
    await expect(speaks.hear(long)).rejects.toThrow("too long");
    await speaks.hear(sound(0.5));
    await expect(speaks.hear(long)).rejects.toThrow("too long");
    await speaks.hear(sound(0.5));
    await delay(300);
    expect([speaks.ready(), starts()]).toEqual([true, 1]);
  });

  it("asks what comes as a child is ended of the next one", async () => {
    const { speaks, starts } = speech({ timing: { answerMs: 100 } });
    await expect(speaks.hear(sound(0.9))).rejects.toThrow("did not answer in time");
    expect(speaks.ready()).toBe(false);
    expect(await speaks.hear(sound(0.1))).toMatchObject({ lang: "en" });
    expect(starts()).toBe(2);
  });

  it("is ended and started again when it hangs", async () => {
    const { speaks, starts } = speech({ timing: { answerMs: 100 } });
    await expect(speaks.hear(sound(0.9))).rejects.toThrow("did not answer in time");
    expect(await speaks.hear(sound(0.5))).toMatchObject({ lang: "bg" });
    expect(starts()).toBe(2);
  });

  it("says why it does not start once, however often it is tried, and never waits for it then", async () => {
    const broken = speech({ encoder: "broken" });
    await expect(broken.speaks.hear(sound(0.5))).rejects.toThrow("the encoder cannot be read");
    await waitFor(() => broken.starts() > 3);
    expect(broken.log).toEqual(["speech: the speech engine could not start: the encoder cannot be read"]);
    await expect(broken.speaks.hear(sound(0.5))).rejects.toThrow("the encoder cannot be read");
    const slow = speech({ encoder: "slow", timing: { startMs: 100 } });
    await expect(slow.speaks.hear(sound(0.5))).rejects.toThrow("did not load");
    // Whatever ends it before it can say why is said once too, and is no reason of the next one's.
    const silent = speech({ confine: () => ({ command: process.execPath, args: ["-e", "process.exit(7)"], env: {} }) });
    await waitFor(() => silent.log.length > 0);
    await delay(300);
    expect(silent.log).toEqual(["speech: the speech engine could not start: exit 7"]);
    const refused = speech({ confine: () => ({ refused: "no sandbox" }) });
    await waitFor(() => refused.log.length === 1);
    expect(refused.log).toEqual(["speech: no sandbox"]);
  });

  it("waits longer each time one does not load in time, however long that took", async () => {
    const at: number[] = [];
    speech({
      confine: () => {
        at.push(Date.now());
        return { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: {} };
      },
      timing: { startMs: 50, stableMs: 50, backoffMs: 50, backoffMostMs: 10_000 },
    });
    await waitFor(() => at.length === 5);
    const gaps = at.slice(1).map((time, index) => time - (at[index] ?? 0));
    expect(gaps[3]).toBeGreaterThan((gaps[0] ?? 0) + 200);
  });

  it("goes on when one cannot even be started", async () => {
    let tries = 0;
    const { speaks, log } = speech({
      confine: ({ argv: [command = "", ...args] }) => {
        tries += 1;
        if (tries === 2) throw new Error("no space left");
        return { command, args, env: { PATH: "/usr/bin:/bin" } };
      },
    });
    await expect(speaks.hear(sound(1))).rejects.toThrow("SIGKILL");
    await waitFor(() => log.includes("speech: no space left"));
    await waitFor(() => speaks.ready());
    expect(tries).toBe(3);
  });

  it("answers what waits as it closes, and starts nothing more", async () => {
    const { speaks, starts } = speech();
    const waiting = speaks.hear(sound(0.5));
    const [answer] = await Promise.allSettled([waiting, speaks.close()]);
    expect(answer).toMatchObject({ status: "rejected", reason: { message: "speech is closed" } });
    await expect(speaks.hear(sound(0.5))).rejects.toThrow("closed");
    expect(starts()).toBe(1);
  });

  it("names what its child reads, each file where it really is, and what is missing", () => {
    const { setup } = speech();
    const elsewhere = realpathSync(temp.create());
    writeFileSync(join(elsewhere, "real"), "");
    const detector = setup.detector ?? "";
    symlinkSync(join(elsewhere, "real"), `${detector}-link`);
    const linked = speechLaunch({ ...setup, detector: `${detector}-link` }, fixture("fake-engine.mjs"));
    if ("missing" in linked) return expect.fail(linked.missing);
    expect(JSON.parse(linked.argv[2] ?? "")).toMatchObject({ detector: join(elsewhere, "real") });
    expect(linked.readRoots).toContain(join(elsewhere, "real"));
    expect(linked.readRoots).not.toContain(elsewhere);
    const launch = speechLaunch(setup, fixture("fake-engine.mjs"));
    if ("missing" in launch) return expect.fail(launch.missing);
    expect(launch.readRoots).toEqual(expect.arrayContaining([fixture("").replace(/\/$/, "")]));
    expect(launch.readRoots.filter((root) => !root.startsWith("/"))).toEqual([]);
    // Node's own folder is the sandbox's to open: it may be one in the person's home.
    expect(launch.readRoots).not.toContain(dirname(dirname(realpathSync(process.execPath))));
    expect(speechLaunch({ ...setup, detector: "/nowhere/vad" }, fixture("fake-engine.mjs"))).toEqual({
      missing: "/nowhere/vad is not there",
    });
    // The engine itself is installed with the pack, for this computer.
    expect("missing" in speechLaunch(setup)).toBe(false);
  });
});

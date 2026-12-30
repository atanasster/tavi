import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import { parseArgs } from "../../src/cli/parse.js";
import { doorCliCommand } from "../../src/features/door/client.js";
import { type Espeak, espeakOf, findEspeak } from "../../src/features/door/espeak.js";
import { readSpeechFiles, speechDirectory } from "../../src/features/door/speech-files.js";
import { readSpeechList, SPEECH_LIST, type SpeechList } from "../../src/features/door/speech-list.js";
import { speechSetupCommand, type SpeechSetupHost } from "../../src/features/door/speech-setup.js";
import { directories } from "../support/door-home.js";

const published = new Map<string, string>();
/** A file as somebody publishes it. */
function publish(name: string, content: string) {
  const url = `https://models.example/${name}`;
  published.set(url, content);
  return { url, sha256: createHash("sha256").update(content).digest("hex"), bytes: Buffer.byteLength(content) };
}
const PIPER = JSON.stringify({
  audio: { sample_rate: 22_050 },
  espeak: { voice: "bg" },
  inference: { noise_scale: 0.5, length_scale: 1, noise_w: 0.333 },
  num_symbols: 3,
  num_speakers: 1,
  phoneme_type: "espeak",
  phoneme_id_map: { _: [0], "^": [1], $: [2] },
});
const credit = { licence: "MIT", credit: "somebody" };
const list = (version = "1"): SpeechList => ({
  recogniser: {
    name: "Ears",
    ...credit,
    encoder: publish(`encoder-${version}`, `encoder ${version}`),
    decoder: publish("decoder", "decoder"),
    joiner: publish("joiner", "joiner"),
    tokens: publish("tokens", "tokens"),
  },
  detector: { name: "Detector", ...credit, model: publish("detector", "detector") },
  voices: { bg: { name: "Voice", ...credit, model: publish("voice", "voice"), config: publish("config", PIPER) } },
});

function setup(first: SpeechList = list()) {
  const root = realpathSync(directories.create());
  const listFile = join(root, "list.json");
  writeFileSync(listFile, JSON.stringify(first));
  const fetched: string[] = [];
  const host = {
    platform: "linux" as NodeJS.Platform,
    espeak: (): Espeak | undefined => ({ program: "/usr/bin/espeak-ng" }),
    packInstalled: () => true,
    fetch: async (url: string) => {
      fetched.push(url.replace("https://models.example/", ""));
      const content = published.get(url);
      return content === undefined ? new Response("", { status: 404 }) : new Response(content);
    },
  } satisfies SpeechSetupHost;
  const directory = speechDirectory(root);
  const run = async (
    options: { readonly yes?: boolean; readonly voices?: boolean; readonly format?: "json"; readonly shipped?: true } = {},
    on: Partial<SpeechSetupHost> = {},
  ) => {
    let [out, err] = ["", ""];
    const io = { stdout: (chunk: string) => void (out += chunk), stderr: (chunk: string) => void (err += chunk), isTty: false };
    const { yes, voices, format = "text", shipped } = options;
    const exit = await speechSetupCommand(
      {
        dataDirectory: root,
        format,
        ...(yes === undefined ? {} : { yes }),
        ...(voices === undefined ? {} : { voices }),
        ...(shipped ? {} : { list: listFile }),
      },
      io,
      { ...host, ...on },
    );
    return { exit, out, err };
  };
  return { run, fetched, directory, root, listFile, relist: (next: SpeechList) => writeFileSync(listFile, JSON.stringify(next)) };
}

describe("tavi setup speech", () => {
  it("says what each model is, whose and how large, and fetches nothing until it is told to", async () => {
    const { run, fetched, directory, root } = setup();
    const { exit, out } = await run({ shipped: true });
    expect(exit).toBe(0);
    for (const { name, licence, credit: by } of [
      SPEECH_LIST.recogniser,
      SPEECH_LIST.detector,
      SPEECH_LIST.voices.bg,
      SPEECH_LIST.voices.en,
    ].flatMap((one) => one ?? []))
      expect(out).toMatch(new RegExp(`${name.replaceAll(".", "\\.")}: \\d+ MB, to fetch\\. ${licence}, by ${by.slice(0, 10)}`));
    expect(out).toContain(`Nothing was fetched. \`tavi setup speech --yes --data-dir '${root}'\` fetches 800 MB into ${directory}.`);
    expect([fetched, existsSync(directory)]).toEqual([[], false]);
  });

  it("fetches them once, and leaves what the door reads", async () => {
    const { run, fetched, directory } = setup();
    const { exit, out } = await run({ yes: true });
    expect([exit, fetched.length]).toEqual([0, 7]);
    expect(out).toContain("Speech is set up.");
    const files = readSpeechFiles(directory);
    expect(files?.voices.bg).toMatchObject({ phonemes: "bg", noiseScale: 0.5, noiseScaleW: 0.333, lengthScale: 1 });
    const { bg } = files?.voices ?? {};
    // The engine reads the voice's settings from the model itself.
    expect(readFileSync(join(directory, bg?.model ?? ""), "latin1")).toMatch(/^voice[\s\S]*sample_rate/);
    expect(readFileSync(join(directory, bg?.tokens ?? ""), "utf8")).toBe("_ 0\n^ 1\n$ 2\n");
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(directory, files?.recogniser?.encoder ?? ""), "utf8")).toBe("encoder 1");
    expect((await run()).out).toContain("Speech is set up.");
    await run({ yes: true });
    expect(fetched).toHaveLength(7);
    // One that was damaged since is fetched again.
    writeFileSync(join(directory, bg?.model ?? ""), "voicf");
    await run({ yes: true });
    expect(fetched.slice(7)).toEqual(["voice"]);
  });

  it("fetches the voices alone when asked, and what hears beside them later, in either order", async () => {
    const first = setup();
    const listed = await first.run({ voices: true, shipped: true });
    expect(listed.out).toContain("Voices that read text into sound");
    expect(listed.out).not.toContain(SPEECH_LIST.recogniser.name);
    expect(listed.out).toContain(`\`tavi setup speech --voices --yes --data-dir '${first.root}'\` fetches 127 MB into`);
    const { out } = await first.run({ voices: true, yes: true });
    expect(first.fetched).toEqual(["config", "voice"]);
    // What adds the rest is this list's and this folder's too, or it would replace the voices or fetch elsewhere.
    expect(out).toContain(
      `The voices are set up. No board is heard with them alone: \`tavi setup speech --yes --list '${first.listFile}' --data-dir '${first.root}'\` adds that later`,
    );
    expect(JSON.parse((await first.run({ voices: true, format: "json" })).out)).toMatchObject({
      ready: true,
      hears: false,
      inUse: true,
      bytesToFetch: 0,
      models: [{ name: "Voice", inPlace: true }],
    });
    const alone = readSpeechFiles(first.directory);
    expect([alone?.recogniser, alone?.detector, alone?.voices.bg?.phonemes]).toEqual([undefined, undefined, "bg"]);
    expect((await first.run({ voices: true })).out).toContain("The voices are set up.");
    // The whole of it is not in use yet, and says how it comes to be; then it is, with the same voice.
    expect((await first.run()).out).toContain("Nothing was fetched. `tavi setup speech --yes");
    expect((await first.run({ yes: true })).out).toContain("Speech is set up.");
    expect(first.fetched.slice(2)).toEqual(["encoder-1", "decoder", "joiner", "tokens", "detector"]);
    expect(readSpeechFiles(first.directory)).toMatchObject({ voices: alone?.voices, detector: expect.any(String) });

    // The other way round: what hears is neither fetched again nor taken away, whatever list the voices come from.
    const second = setup();
    await second.run({ yes: true });
    const whole = readSpeechFiles(second.directory);
    second.relist({
      ...list("2"),
      voices: { bg: { name: "Voice", ...credit, model: publish("voice-2", "voice 2"), config: publish("config", PIPER) } },
    });
    const again = await second.run({ voices: true, yes: true });
    expect(second.fetched.slice(7)).toEqual(["voice-2"]);
    expect(again.out).toContain("The voices are set up, beside what hears the boards at your door.");
    const both = readSpeechFiles(second.directory);
    expect([both?.recogniser, both?.detector]).toEqual([whole?.recogniser, whole?.detector]);
    expect(readFileSync(join(second.directory, both?.recogniser?.encoder ?? ""), "utf8")).toBe("encoder 1");
    expect(readFileSync(join(second.directory, both?.voices.bg?.model ?? ""), "latin1")).toMatch(/^voice 2/);
    // The voice that nothing names any more is cleared away, and nothing else.
    expect(
      readdirSync(second.directory)
        .filter((name) => name.startsWith("voice-"))
        .sort(),
    ).toEqual([both?.voices.bg?.model, both?.voices.bg?.tokens, both?.voices.bg?.tokens.replace(".tokens.txt", ".json")].sort());
  });

  it("leaves an encoder's weights where they are with the voices alone, and fetches none", async () => {
    const { run, fetched, directory, relist } = setup();
    const weighed = (): SpeechList => ({
      ...list(),
      recogniser: { ...list().recogniser, weights: { ...publish("weights", "weights"), name: "encoder.weights" } },
    });
    // With none set up yet, the weights are not asked for.
    relist(weighed());
    await run({ voices: true, yes: true });
    expect(fetched).toEqual(["config", "voice"]);
    await run({ yes: true });
    const whole = readSpeechFiles(directory);
    expect(whole?.recogniser?.weights).toBe("encoder.weights");
    // With them set up, and a file of their name in the way of another list's, they stay as they are.
    relist({
      ...weighed(),
      recogniser: { ...weighed().recogniser, weights: { ...publish("weights-2", "weights 2"), name: "encoder.weights" } },
    });
    const before = fetched.length;
    await run({ voices: true, yes: true });
    expect(fetched.slice(before)).toEqual([]);
    expect(readSpeechFiles(directory)?.recogniser).toEqual(whole?.recogniser);
    expect(readFileSync(join(directory, "encoder.weights"), "utf8")).toBe("weights");
  });

  it("clears nothing that hears away with the voices alone, even under a speech.json it cannot read", async () => {
    const { run, directory } = setup();
    await run({ yes: true });
    const before = readdirSync(directory).filter((name) => !name.startsWith("voice-") && name !== "speech.json");
    writeFileSync(join(directory, "speech.json"), "{");
    const { out } = await run({ voices: true, yes: true });
    expect(out).toContain("it is kept as speech.json.unreadable");
    expect(readdirSync(directory)).toEqual(expect.arrayContaining(before));
    expect(readSpeechFiles(directory)?.recogniser).toBeUndefined();
    // One named without the other is not a setup.
    writeFileSync(join(directory, "speech.json"), JSON.stringify({ detector: "vad.onnx", voices: {} }));
    expect(() => readSpeechFiles(directory)).toThrow("go together");
  });

  it("keeps nothing of a file that is not the one listed, and says so", async () => {
    const { run, directory } = setup();
    published.set("https://models.example/decoder", "another");
    await expect(run({ yes: true })).rejects.toThrow(/Ears: decoder.*nothing was kept/);
    expect(readSpeechFiles(directory)).toBeUndefined();
    expect(readdirSync(directory).filter((name) => name.includes("decoder") || name.includes("partial"))).toEqual([]);
  });

  it("takes another list's files beside what is in use, then clears its own old ones away and nothing of the person's", async () => {
    const { run, fetched, directory, relist } = setup();
    await run({ yes: true });
    const before = readSpeechFiles(directory);
    writeFileSync(join(directory, "notes.txt"), "mine");
    writeFileSync(join(directory, "speech.json"), JSON.stringify({ ...before, threads: 6, phonemiser: { program: "/bin/sh" } }));
    relist({
      ...list("2"),
      recogniser: { ...list("2").recogniser, weights: { ...publish("weights", "weights"), name: "encoder.weights" } },
    });
    await run({ yes: true });
    expect(fetched.slice(7)).toEqual(["encoder-2", "weights"]);
    const after = readSpeechFiles(directory);
    expect(after).toMatchObject({ threads: 6, phonemiser: { program: "/bin/sh" }, recogniser: { weights: "encoder.weights" } });
    const kept = readdirSync(directory);
    expect(kept).toEqual(expect.arrayContaining(["notes.txt", "encoder.weights", after?.recogniser?.encoder]));
    expect(kept).not.toContain(before?.recogniser?.encoder);
    // Back to one whose encoder is whole: its weights go too.
    relist(list("2"));
    await run({ yes: true });
    expect(readdirSync(directory)).not.toContain("encoder.weights");
  });

  it("changes nothing of what is in use when a list cannot be fetched whole, weights of the same name among it", async () => {
    const { run, directory, relist } = setup();
    const weighed = (version: string): SpeechList => ({
      ...list(version),
      recogniser: { ...list(version).recogniser, weights: { ...publish(`w${version}`, `weights ${version}`), name: "encoder.weights" } },
    });
    const weights = (): string => readFileSync(join(directory, "encoder.weights"), "utf8");
    relist(weighed("1"));
    await run({ yes: true });
    const before = readSpeechFiles(directory);
    relist({ ...weighed("3"), detector: { name: "Detector", ...credit, model: { ...publish("gone", "gone"), bytes: 5 } } });
    await expect(run({ yes: true })).rejects.toThrow("is 4 bytes, not the 5 listed; nothing was kept");
    expect([readSpeechFiles(directory), weights()]).toEqual([before, "weights 1"]);
    relist(weighed("3"));
    await run({ yes: true });
    expect(weights()).toBe("weights 3");
    // One that a person put there is not written over.
    rmSync(join(directory, "speech.json"));
    writeFileSync(join(directory, "encoder.weights"), "mine");
    await expect(run({ yes: true })).rejects.toThrow("move it away first");
    expect(weights()).toBe("mine");
  });

  it("clears away what a download that was stopped left, and not one that goes on", async () => {
    const { run, directory } = setup();
    mkdirSync(directory, { recursive: true });
    const [old, fresh] = ["0", "1"].map((digit) => join(directory, `.encoder-${"a".repeat(12)}.onnx.${digit.repeat(12)}.partial`));
    for (const path of [old, fresh]) writeFileSync(path ?? "", "half");
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    utimesSync(old ?? "", hourAgo, hourAgo);
    await run({ yes: true });
    expect([existsSync(old ?? ""), existsSync(fresh ?? "")]).toEqual([false, true]);
  });

  it("says that it is set up only when what is in use is this list, and how to use it when it is not", async () => {
    const { run, directory, relist, root, listFile } = setup();
    expect((await run()).out).toContain(
      `Nothing was fetched. \`tavi setup speech --yes --list '${listFile}' --data-dir '${root}'\` fetches under 1 MB`,
    );
    await run({ yes: true });
    // All of its files are here, and the voice that is in use is not one of them.
    relist({ ...list(), voices: {} });
    const { out } = await run();
    expect(out).toContain(`All of them are here. Put them to use with \`tavi setup speech --yes --list '${listFile}'`);
    expect(out).not.toContain("Speech is set up.");
    // With no voice there is nothing for espeak-ng to do.
    const { out: silent } = await run({ yes: true }, { espeak: () => undefined });
    expect(silent).toContain("Speech is set up.");
    expect(silent).not.toContain("espeak-ng");
    relist(list());
    await run({ yes: true });
    rmSync(join(directory, readSpeechFiles(directory)?.voices.bg?.tokens ?? ""));
    expect((await run()).out).toContain("All of them are here. Put them to use with");
  });

  it("fetches a voice for some devices beside each language's own, from a list that names no more than that", async () => {
    const own = list();
    const { run, fetched, directory, relist } = setup(own);
    await run({ yes: true });
    const another = { name: "Ivan", ...credit, lang: "bg", model: publish("ivan", "ivan"), config: publish("config", PIPER) } as const;
    relist({ ...own, moreVoices: { ivan: another } });
    const { out } = await run({ yes: true });
    expect(out).toContain("Ivan (the voice ivan):");
    expect(fetched.slice(7)).toEqual(expect.arrayContaining(["ivan"]));
    const files = readSpeechFiles(directory);
    expect(files?.moreVoices).toMatchObject({ ivan: { lang: "bg", phonemes: "bg", noiseScale: 0.5 } });
    expect(files?.voices.bg?.model).not.toBe(files?.moreVoices?.["ivan"]?.model);
    expect((await run()).out).toContain("Speech is set up.");
    relist({ ...own, moreVoices: { home: another } });
    await expect(run()).rejects.toThrow("a voice cannot be called home");
    // What it left out is Tavi's own.
    relist({ moreVoices: { ivan: another } } as unknown as SpeechList);
    expect((await run()).out).toContain(`${SPEECH_LIST.recogniser.name}: `);
    // It goes with the list that named it, and that is said first.
    relist(own);
    expect((await run()).out).toContain("This list does not name ivan, set up here before: --yes removes that.");
    expect((await run({ yes: true })).out).toContain("This list does not name ivan, set up here before: removed.");
    expect(readSpeechFiles(directory)?.moreVoices).toBeUndefined();
    expect(existsSync(join(directory, files?.moreVoices?.["ivan"]?.model ?? ""))).toBe(false);
  });

  it("says that speech.json cannot be read, and sets it aside before it writes another", async () => {
    const { run, directory } = setup();
    await run({ yes: true });
    writeFileSync(join(directory, "speech.json"), '{ "threads": 6, }');
    expect((await run()).out).toMatch(/speech\.json cannot be read \(.*JSON.*\)\. With --yes it is set aside/);
    expect((await run({ yes: true })).out).toContain("it is kept as speech.json.unreadable, and nothing of it was taken over");
    expect(readFileSync(join(directory, "speech.json.unreadable"), "utf8")).toContain('"threads": 6');
    expect(readSpeechFiles(directory)?.threads).toBe(2);
  });

  it("goes by the espeak-ng that speech.json names, while it is there", async () => {
    const { run, directory } = setup();
    await run({ yes: true });
    const names = (program: string): void =>
      writeFileSync(join(directory, "speech.json"), JSON.stringify({ ...readSpeechFiles(directory), phonemiser: { program } }));
    names("/bin/sh");
    const { out } = await run({}, { espeak: () => undefined });
    expect(out).toContain("Speech is set up.");
    names("/nowhere/espeak-ng");
    const { out: gone } = await run({}, { espeak: () => undefined });
    expect(gone).toContain("/nowhere/espeak-ng, which speech.json names for espeak-ng, is not there.");
    expect(gone).toContain("Still needed for a board to speak");
  });

  it("refuses a voice it cannot use, and says why", async () => {
    const { run, directory, relist } = setup();
    const config = publish("config-odd", PIPER.replace('"voice":"bg"', '"voice":"--path=/"'));
    relist({ ...list(), voices: { bg: { name: "Voice", ...credit, model: publish("voice", "voice"), config } } });
    await expect(run({ yes: true })).rejects.toThrow("Voice is not a Piper voice this can use: espeak.voice a voice of espeak-ng");
    expect(readSpeechFiles(directory)).toBeUndefined();
  });

  it("exits as other commands do for a list that is not one", async () => {
    const [directory, err] = [directories.create(), [] as string[]];
    const io = { stdout: () => {}, stderr: (chunk: string) => void err.push(chunk), isTty: false };
    const list = join(directory, "none.json");
    expect(await doorCliCommand({ action: "speech", format: "text", list, dataDirectory: directory }, io)).toBe(
      process.platform === "win32" ? EXIT.unavailable : EXIT.usage,
    );
    expect(err.join("")).toContain(process.platform === "win32" ? "macOS and Linux only" : "not readable JSON");
  });

  it("says what is still needed, in words and as JSON", async () => {
    const { run } = setup();
    const { out } = await run({ yes: true }, { espeak: () => undefined, packInstalled: () => false, platform: "darwin" });
    expect(out).toContain("`tavi plugins install speech`");
    expect(out).toMatch(/in Bulgarian and in English: espeak-ng.*`brew install espeak-ng`/);
    expect(out).not.toContain("Speech is set up.");
    const { out: json } = await run({ format: "json" }, { espeak: () => undefined });
    expect(JSON.parse(json)).toMatchObject({
      ready: false,
      hears: true,
      inUse: true,
      addOn: true,
      espeak: null,
      bytesToFetch: 0,
      models: [{ name: "Ears", inPlace: true }, {}, {}],
    });
  });

  it("is asked for as `tavi setup vision` is", () => {
    expect(parseArgs(["setup", "speech"]).door).toEqual({ action: "speech", format: "text" });
    expect(parseArgs(["setup", "speech", "--yes", "--list", "mine.json", "--json", "--data-dir", "/d"]).door).toEqual({
      action: "speech",
      format: "json",
      list: "mine.json",
      yes: true,
      dataDirectory: "/d",
    });
    expect(parseArgs(["setup", "speech", "--voices"]).door).toEqual({ action: "speech", format: "text", voices: true });
    expect(() => parseArgs(["setup", "speech", "extra"])).toThrow("no other argument");
    expect(() => parseArgs(["door", "speech"])).toThrow("Unknown door action");
  });

  it("is for macOS and Linux", async () => {
    const { run, fetched } = setup();
    expect(await run({ yes: true }, { platform: "win32" })).toMatchObject({
      exit: EXIT.unavailable,
      err: expect.stringContaining("macOS and Linux only"),
    });
    expect(fetched).toEqual([]);
  });

  it("refuses a list that is not one", () => {
    const { directory } = setup();
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "mine.json");
    const refuses = (content: string, why: RegExp): void => {
      writeFileSync(path, content);
      expect(() => readSpeechList(path)).toThrow(why);
    };
    refuses("{", /not readable JSON/);
    const good = list();
    refuses(
      JSON.stringify({ ...good, detector: { ...good.detector, model: { ...good.detector.model, url: "http://a.example/x" } } }),
      /detector\.model\.url .*https/,
    );
    refuses(JSON.stringify({ ...good, detector: { name: "Detector", model: good.detector.model } }), /detector\.licence/);
    refuses(
      JSON.stringify({ ...good, detector: { ...good.detector, credit: "somebody\u001b[2K" } }),
      /detector\.credit one line of plain text/,
    );
  });
});

describe("espeak-ng", () => {
  it("is found on the path, or where installers put it", () => {
    const root = realpathSync(directories.create());
    const [path, place] = [join(root, "path"), join(root, "place")];
    for (const directory of [path, place]) mkdirSync(directory);
    expect(findEspeak(`relative:${path}`, [place])).toBeUndefined();
    writeFileSync(join(place, "espeak-ng"), "");
    expect(findEspeak(path, [place])).toBeUndefined();
    chmodSync(join(place, "espeak-ng"), 0o755);
    expect(findEspeak(path, [place])).toEqual({ program: join(place, "espeak-ng") });
    // A folder of that name is no program; and its data is beside it, or where it was built for.
    mkdirSync(join(path, "espeak-ng"));
    mkdirSync(join(root, "share", "espeak-ng-data"), { recursive: true });
    const found = { program: join(place, "espeak-ng"), data: join(root, "share", "espeak-ng-data") };
    expect(findEspeak(path, [place])).toEqual(found);
    expect(espeakOf(undefined, () => found)).toEqual({ espeak: found });
    expect(espeakOf(found, () => undefined)).toEqual({ espeak: found });
    expect(espeakOf({ ...found, data: join(root, "gone") }, () => undefined)).toEqual({ espeak: undefined, gone: join(root, "gone") });
  });
});

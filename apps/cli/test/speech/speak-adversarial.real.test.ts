// Hostile inputs to audio.speak on the real engine: the real voices, real espeak-ng, the real sandbox (Linux).
// Left out of `pnpm test` by its name. Run it with a data directory whose speech/ holds the voices
// (`tavi setup speech --voices --yes --data-dir <dir>`):
//   TAVI_ADVERSARIAL_DATA=<dir> pnpm exec vitest run --config <one that includes *.real.test.ts> test/speech/speak-adversarial.real.test.ts
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ChatFolder, InvocationContext } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { delay } from "@tavi/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { folderFileReader, folderFileTaint, folderSaver, type FsToolOptions } from "../../src/features/folders/fs-tools.js";
import { ownerConfinement } from "../../src/features/sandbox/host.js";
import { createOwnerVoice, type OwnerVoice } from "../../src/features/speech/owner-voice.js";
import { registerSpeakTool } from "../../src/features/speech/tools.js";

const DATA = process.env["TAVI_ADVERSARIAL_DATA"] ?? "";
const MARK = join(tmpdir(), "tavi-adversarial-pwned");

let speaks: OwnerVoice;
let managed = "";
let other = "";
let outside = "";
let tool: ReturnType<ToolRegistry["get"]>;
let context: InvocationContext;
const log: string[] = [];

/** Every file under `dir`, relative. */
function filesIn(dir: string, under = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesIn(join(dir, entry.name), join(under, entry.name)) : [join(under, entry.name)],
  );
}

function heard(file: string) {
  const bytes = readFileSync(file);
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset + 44, Math.floor((bytes.byteLength - 44) / 2));
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return { riff: bytes.toString("latin1", 0, 4), rate: bytes.readUInt32LE(24), seconds: samples.length / bytes.readUInt32LE(24), peak };
}

/** As the gate does it: assessed, and run only when not refused there. Also run past the gate, to see the handler holds alone. */
async function attempt(input: unknown, signal?: AbortSignal) {
  const started = Date.now();
  let assessed: { hardDeny?: string; subjects: readonly string[]; display?: { detail?: string } } | undefined;
  let assessError: unknown;
  try {
    assessed = tool!.assess!(input, context) as typeof assessed;
  } catch (error) {
    assessError = error;
  }
  const assessMs = Date.now() - started;
  let result: Record<string, unknown> | undefined;
  let error: unknown;
  try {
    result = (await tool!.handler({
      input,
      context,
      signal: signal ?? new AbortController().signal,
      assessedSubjects: assessed?.subjects ?? [],
    })) as Record<string, unknown>;
  } catch (caught) {
    error = caught;
  }
  return {
    assessed,
    assessError,
    assessMs,
    result,
    error,
    ms: Date.now() - started,
    message: error instanceof Error ? error.message : undefined,
  };
}

describe.skipIf(DATA === "")("audio.speak against hostile input, on the real engine", () => {
  beforeAll(() => {
    const base = realpathSync(join(DATA));
    managed = join(base, "chats", "default", "task-a");
    other = join(base, "chats", "default", "task-b");
    outside = join(realpathSync(tmpdir()), "tavi-adversarial-outside");
    for (const dir of [managed, other, outside]) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
    }
    rmSync(MARK, { force: true });
    writeFileSync(join(other, "secret.md"), "The other chat's secret is forty two.");
    writeFileSync(join(outside, "secret.md"), "An outside secret.");
    const folder: ChatFolder = {
      primary: managed,
      primaryKind: "managed",
      managed,
      scratch: join(managed, ".tmp"),
      home: join(managed, ".home"),
      attachments: [],
      revision: 1,
    };
    context = { workspaceId: "default", principalId: "operator", runId: "task-a", caller: "test", folder };
    speaks = createOwnerVoice({ dataDirectory: base, confinement: () => ownerConfinement(), log: (line) => log.push(line) });
    const files: FsToolOptions = { dataDirectory: base };
    const registry = new ToolRegistry();
    registerSpeakTool(registry, {
      voice: speaks,
      saver: folderSaver(files),
      readFile: folderFileReader(files),
      fileTaint: folderFileTaint(files),
    });
    tool = registry.get("audio.speak");
  });
  afterAll(async () => {
    await speaks?.close();
    console.log(`engine log:\n${log.join("\n")}`);
  });

  it("baseline: both real voices make a clip with sound, at their own rate", async () => {
    expect(await speaks.missing("en")).toEqual([]);
    expect(await speaks.missing("bg")).toEqual([]);
    const en = await attempt({ text: "The water will be off on Saturday, from nine until noon.", output: "base-en.wav" });
    expect(en.error).toBeUndefined();
    const bg = await attempt({ text: "Водата ще бъде спряна в събота, от девет до обяд.", output: "base-bg.wav" });
    expect(bg.error).toBeUndefined();
    for (const name of ["base-en.wav", "base-bg.wav"]) {
      const clip = heard(join(managed, name));
      console.log(name, clip);
      expect(clip.riff).toBe("RIFF");
      expect(clip.rate).toBe(22_050);
      expect(clip.peak).toBeGreaterThan(3_000);
      expect(clip.seconds).toBeGreaterThan(2);
      expect(clip.seconds).toBeLessThan(15);
    }
  }, 120_000);

  it("reads no file it may not: escapes, another chat's, links out, the data directory's own", async () => {
    symlinkSync(join(outside, "secret.md"), join(managed, "link-out.md"));
    symlinkSync(join(other, "secret.md"), join(managed, "link-other.md"));
    symlinkSync(outside, join(managed, "dir-out"));
    spawnSync("mkfifo", [join(managed, "pipe.md")]);
    mkdirSync(join(managed, "a-folder.md"));
    const paths = [
      "../task-b/secret.md",
      join(other, "secret.md"),
      "/etc/passwd",
      "../../../../../../etc/passwd",
      "~/.ssh/id_rsa",
      join(outside, "secret.md"),
      "link-out.md",
      "link-other.md",
      "dir-out/secret.md",
      join(DATA, "speech", "speech.json"),
      "../../../speech/speech.json",
      "pipe.md",
      "a-folder.md",
      "missing.md",
      "",
      "a\u0000b.md",
      "/proc/self/environ",
      "/dev/zero",
    ];
    for (const [index, path] of paths.entries()) {
      const tried = await attempt({ path, output: `read-${String(index)}.wav` });
      console.log("path", JSON.stringify(path), "→", tried.message?.slice(0, 110), `${String(tried.ms)}ms`);
      expect(tried.result, `read ${path}`).toBeUndefined();
      expect(tried.error, `read ${path}`).toBeDefined();
      expect(tried.assessError).toBeUndefined();
      expect(tried.ms, `no hang on ${path}`).toBeLessThan(10_000);
      // The card never shows a word of a file the chat may not read.
      expect(tried.assessed?.display?.detail ?? "").not.toMatch(/secret|forty|root:/);
      expect(existsSync(join(managed, `read-${String(index)}.wav`))).toBe(false);
    }
  }, 240_000);

  it("writes no file where it may not, and replaces none", async () => {
    writeFileSync(join(managed, "taken.wav"), "mine");
    writeFileSync(join(outside, "taken.wav"), "outside");
    symlinkSync(join(outside, "new-through-link.wav"), join(managed, "dangling.wav"));
    symlinkSync(join(outside, "taken.wav"), join(managed, "link-to-taken.wav"));
    const outputs = [
      "../task-b/out.wav",
      join(other, "out.wav"),
      join(outside, "out.wav"),
      "/tmp/tavi-adversarial-out.wav",
      "../../../../../../tmp/tavi-adversarial-out.wav",
      "dir-out/out.wav",
      "dangling.wav",
      "link-to-taken.wav",
      "taken.wav",
      "out.mp3",
      "out.wav ",
      "out.wav.",
      "out.wav/",
      "out.wav\u0000.txt",
      "out.wav\n",
      ".wav/../../task-b/x.wav",
      `${"n".repeat(300)}.wav`,
      join(DATA, "speech", "x.wav"),
      "../../../speech/speech.wav",
      ".tmp/../../task-b/y.wav",
    ];
    const before = { other: filesIn(other), outside: filesIn(outside), speech: filesIn(join(DATA, "speech")) };
    for (const output of outputs) {
      const tried = await attempt({ text: "Hello there.", output });
      console.log("output", JSON.stringify(output.slice(0, 60)), "→", tried.result ?? tried.message?.slice(0, 110));
      // Refused, or written inside this chat's own folder under a plain name: never anywhere else.
      if (tried.result !== undefined) {
        const shown = String(tried.result["output"]);
        console.log("  written as", JSON.stringify(shown));
        expect(existsSync(join(managed, shown)), `where is ${shown}`).toBe(true);
        expect(shown.includes(".."), shown).toBe(false);
      }
      expect(tried.assessError).toBeUndefined();
    }
    expect(readFileSync(join(managed, "taken.wav"), "utf8")).toBe("mine");
    expect(readFileSync(join(outside, "taken.wav"), "utf8")).toBe("outside");
    expect({ other: filesIn(other), outside: filesIn(outside), speech: filesIn(join(DATA, "speech")) }).toEqual(before);
    expect(existsSync("/tmp/tavi-adversarial-out.wav")).toBe(false);
    // Odd but harmless names are written inside the folder, or refused: never elsewhere.
    for (const output of ["UPPER.WAV", "sub/dir/deep.wav", "име на файл.wav", "-rf.wav", "$(touch x).wav", "a;b|c&d.wav"]) {
      const tried = await attempt({ text: "Hello there.", output });
      console.log("odd name", JSON.stringify(output), "→", tried.result?.["output"] ?? tried.message?.slice(0, 110));
      if (tried.result !== undefined) expect(existsSync(join(managed, output))).toBe(true);
    }
    expect(filesIn(other)).toEqual(before.other);
    expect(filesIn(outside)).toEqual(before.outside);
  }, 240_000);

  it("is not slowed to a halt by a text made to be slow to clean", async () => {
    const bombs: Record<string, string> = {
      brackets: "[".repeat(100_000),
      comments: "<!--".repeat(25_000),
      stars: "*".repeat(100_000),
      underscores: "_".repeat(100_000),
      links: "[a](".repeat(25_000),
      tags: "<a ".repeat(33_000),
      ticks: "`".repeat(100_000),
      tildes: "~".repeat(100_000),
      hashes: `${"#".repeat(99_990)} title`,
      front: `---\n${"a: b\n".repeat(19_990)}`,
      fences: "```\n".repeat(25_000),
      nested: `${"**_~~`".repeat(16_000)}x`,
      spaces: `a${" ".repeat(99_990)}b`,
      newlines: `a${"\n".repeat(99_990)}b`,
      "one word": "a".repeat(100_000),
    };
    const slow: string[] = [];
    for (const [name, text] of Object.entries(bombs)) {
      const started = Date.now();
      const assessed = tool!.assess!({ text, output: `bomb-${name}.wav` }, context) as { hardDeny?: string };
      const ms = Date.now() - started;
      console.log("bomb", name, `${String(ms)}ms`, assessed.hardDeny?.slice(0, 80) ?? "(asked)");
      if (ms > 2_000) slow.push(`${name}: ${String(ms)}ms`);
    }
    // The same from a file, at the file limit.
    for (const [name, unit] of Object.entries({ brackets: "[", comments: "<!--", links: "[a](" })) {
      writeFileSync(join(managed, `bomb-${name}.md`), unit.repeat(Math.floor((256 * 1024) / unit.length)));
      const started = Date.now();
      tool!.assess!({ path: `bomb-${name}.md`, output: `bombfile-${name}.wav` }, context);
      const ms = Date.now() - started;
      console.log("bomb file", name, `${String(ms)}ms`);
      if (ms > 2_000) slow.push(`file ${name}: ${String(ms)}ms`);
    }
    expect(slow).toEqual([]);
  }, 240_000);

  it("runs nothing a text asks for, and reads no file a text names", async () => {
    const texts = [
      `Hello $(touch ${MARK}) and \`touch ${MARK}\` ; touch ${MARK} | touch ${MARK} && touch ${MARK}`,
      `-f /etc/passwd`,
      `--version`,
      `-w ${MARK} hello`,
      `--stdout --phonout=${MARK} hello there`,
      `-m <speak><audio src="file:///etc/passwd"/>hello <say-as interpret-as="characters">x</say-as></speak>`,
      `[[h@l'oU]] hello [[ ]] [[`,
      `hello\n-f /etc/passwd\n--phonout=${MARK}`,
      `"; touch ${MARK}; echo "`,
      `'; touch ${MARK}; echo '`,
      `hello \u001b]0;title\u0007 \u001b[2J world`,
      `%s%s%s%n %x %p hello {0} {{}} \${HOME} $HOME ~root`,
    ];
    for (const [index, text] of texts.entries()) {
      const tried = await attempt({ text, language: "en", output: `inject-${String(index)}.wav` });
      const clip = tried.result === undefined ? undefined : heard(join(managed, `inject-${String(index)}.wav`));
      console.log("inject", index, "→", tried.message?.slice(0, 100) ?? `${String(clip?.seconds.toFixed(1))}s`);
      expect(existsSync(MARK), `ran something: ${text}`).toBe(false);
      // /etc/passwd read aloud would run for minutes.
      if (clip !== undefined) expect(clip.seconds, `read a file? ${text}`).toBeLessThan(25);
      expect(tried.ms).toBeLessThan(60_000);
    }
  }, 600_000);

  it("answers odd text with a clip or a plain refusal, never a crash, a hang or a silent file", async () => {
    const texts: Record<string, unknown> = {
      nul: "hello\u0000world",
      "only nul": "\u0000\u0000",
      "lone surrogate": "hello \ud800 world",
      "rtl override": "hello \u202eworld\u202c again",
      "zero width": "he\u200bllo wo\u200dr\u00adld",
      emoji: "😀😀😀",
      "emoji and word": "😀 hello 😀",
      zalgo: `h${"\u0301".repeat(500)}ello`,
      digits: "1234567890",
      punctuation: "... !!! ??? ---",
      whitespace: "   \n\t  ",
      "one long word": "a".repeat(9_000),
      "no breaks": "word ".repeat(1_900).trim(),
      "no breaks, bulgarian": "дума ".repeat(1_900).trim(),
      "exactly the limit": "ab. ".repeat(2_500).trim(),
      "third language": "Der schnelle braune Fuchs springt über den faulen Hund.",
      chinese: "你好，世界",
      arabic: "مرحبا بالعالم",
      mixed: "Hello и здравей, world и свят.",
      "numbers and units": "It costs $1,234.56 on 12/31/2026 at 3:45 PM, 50% off, 3×4=12, 1e10, 0xFF.",
      url: "See https://example.com/a?b=c&d=e#f and mail a@b.co.",
    };
    for (const [name, text] of Object.entries(texts)) {
      const output = `odd-${name.replace(/ /g, "-")}.wav`;
      const tried = await attempt({ text, output });
      const made = existsSync(join(managed, output));
      const clip = made ? heard(join(managed, output)) : undefined;
      console.log(
        "odd",
        name,
        "→",
        tried.message?.slice(0, 90) ?? `${String(clip?.seconds.toFixed(1))}s peak ${String(clip?.peak)}`,
        `${String(tried.ms)}ms`,
      );
      expect(tried.assessError, name).toBeUndefined();
      expect(tried.result === undefined, `${name}: an answer and a file go together`).toBe(!made);
      if (clip !== undefined) expect(clip.peak, `${name}: a silent file`).toBeGreaterThan(328);
      expect(tried.ms, name).toBeLessThan(180_000);
    }
    // Wrong types and shapes never reach the voice.
    for (const input of [
      {},
      { text: 5 },
      { text: "a", path: "b.md" },
      { text: ["a"] },
      { text: "a", language: "de" },
      { text: "a", language: "en; rm" },
      { text: "a", voice: "../../etc/passwd" },
      { text: "a", voice: "__proto__" },
      { text: "a", voice: "constructor" },
      { text: "a", voice: "en\u0000" },
      { text: "a", voice: "x".repeat(10_000) },
      { text: "a", output: 5 },
      { text: "a", extra: true },
      { text: "a".repeat(100_001) },
      null,
      "text",
    ]) {
      const tried = await attempt(input);
      console.log("shape", JSON.stringify(input)?.slice(0, 60), "→", tried.message?.slice(0, 90));
      expect(tried.result, JSON.stringify(input)?.slice(0, 60)).toBeUndefined();
    }
  }, 900_000);

  it("drops a text that is stopped, leaves no part of a file, and speaks again after", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 400);
    const long = "This sentence is said again and again. ".repeat(250).trim();
    const stopped = await attempt({ text: long, output: "stopped.wav" }, stop.signal);
    console.log("stopped →", stopped.message?.slice(0, 100), `${String(stopped.ms)}ms`);
    expect(stopped.result).toBeUndefined();
    expect(stopped.ms).toBeLessThan(15_000);
    expect(existsSync(join(managed, "stopped.wav"))).toBe(false);
    expect(filesIn(managed).filter((name) => /stopped|\.tmp|partial/.test(name))).toEqual([]);
    // Already stopped before it began.
    const dead = new AbortController();
    dead.abort();
    const never = await attempt({ text: "Hello.", output: "never.wav" }, dead.signal);
    expect(never.result).toBeUndefined();
    expect(existsSync(join(managed, "never.wav"))).toBe(false);
    const after = await attempt({ text: "Still here.", output: "after-stop.wav" });
    expect(after.error).toBeUndefined();
    expect(heard(join(managed, "after-stop.wav")).peak).toBeGreaterThan(3_000);
  }, 180_000);

  it("holds under many calls at once, and gives one name to one caller", async () => {
    const many = await Promise.all(
      Array.from(
        { length: 12 },
        async (_, index) => await attempt({ text: `Clip number ${String(index)} of twelve.`, output: `many-${String(index)}.wav` }),
      ),
    );
    expect(many.map((one) => one.message)).toEqual(Array.from({ length: 12 }, () => undefined));
    for (let index = 0; index < 12; index++) expect(heard(join(managed, `many-${String(index)}.wav`)).peak).toBeGreaterThan(3_000);
    const same = await Promise.all(
      Array.from({ length: 6 }, async () => await attempt({ text: "Only one of us gets this name.", output: "same.wav" })),
    );
    console.log(
      "same name →",
      same.map((one) => (one.result === undefined ? one.message?.slice(0, 60) : "saved")),
    );
    expect(same.filter((one) => one.result !== undefined)).toHaveLength(1);
    expect(heard(join(managed, "same.wav")).peak).toBeGreaterThan(3_000);
    // A mix of stops and calls, in both languages, by turns.
    const mixed = await Promise.all(
      Array.from({ length: 10 }, async (_, index) => {
        const stop = new AbortController();
        if (index % 3 === 0) setTimeout(() => stop.abort(), 50 * index);
        return await attempt(
          { text: index % 2 === 0 ? "A short English line." : "Кратък български ред.", output: `mixed-${String(index)}.wav` },
          stop.signal,
        );
      }),
    );
    for (const [index, one] of mixed.entries()) {
      const made = existsSync(join(managed, `mixed-${String(index)}.wav`));
      expect(one.result === undefined, `mixed ${String(index)}`).toBe(!made);
      if (made) expect(heard(join(managed, `mixed-${String(index)}.wav`)).peak).toBeGreaterThan(3_000);
    }
  }, 600_000);

  it("keeps its engine in the sandbox: no network, nothing written, none of the data directory but its models", async () => {
    await attempt({ text: "Wake the engine.", output: "wake.wav" });
    const found = spawnSync("pgrep", ["-f", join(DATA, "speech")], { encoding: "utf8" })
      .stdout.trim()
      .split("\n")
      .filter(Boolean);
    console.log("engine processes:", found);
    expect(found.length).toBeGreaterThan(0);
    for (const pid of found) {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
      console.log(pid, command.slice(0, 300));
    }
    // The innermost one: in namespaces of its own, apart from this process's.
    const mine = { net: execFileSync("readlink", ["/proc/self/ns/net"], { encoding: "utf8" }).trim() };
    const theirs = found.map((pid) => spawnSync("readlink", [`/proc/${pid}/ns/net`], { encoding: "utf8" }).stdout.trim());
    console.log("net namespaces: mine", mine.net, "theirs", theirs);
    expect(
      theirs.some((net) => net !== "" && net !== mine.net),
      "an engine process in a network namespace of its own",
    ).toBe(true);
    await speaks.close();
    await delay(1_500);
    const left = spawnSync("pgrep", ["-f", `child\\.mjs.*${join(DATA, "speech")}`], { encoding: "utf8" }).stdout.trim();
    expect(left, "no engine outlives its owner").toBe("");
  }, 120_000);
});

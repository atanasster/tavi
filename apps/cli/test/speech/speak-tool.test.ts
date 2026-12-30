import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  renderTextRef,
  TaviError,
  textRef,
  TextRefSchema,
  untrustedLabel,
  type ChatFolder,
  type ContentLabel,
  type InvocationContext,
} from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { folderFileReader, folderFileTaint, folderSaver, type FsToolOptions } from "../../src/features/folders/fs-tools.js";
import type { OwnerVoice } from "../../src/features/speech/owner-voice.js";
import { cardWords } from "../../src/features/approvals/card-words.js";
import { registerSpeakTool } from "../../src/features/speech/tools.js";

/**
 * `audio.speak`: a text or a text file of the chat's folders, read into a new WAV file of those folders. The voice here
 * is a stand-in that says a loud note for each piece; the engine's own stand-in is in `owner-voice.test.ts`.
 */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

const RATE = 22_050;

/** A voice that says a tenth of a second for each piece, and keeps what it was asked. */
function standIn(over: Partial<OwnerVoice> = {}) {
  const asked: { text: string; lang: string; voice: string | undefined }[] = [];
  const voice: OwnerVoice = {
    voices: () => [{ lang: "en" }, { lang: "bg" }],
    missing: async () => [],
    mostAtOnce: async () => 2_000,
    say: async (text, lang, options) => {
      options?.signal?.throwIfAborted();
      asked.push({ text, lang, voice: options?.voice });
      return { clauses: [new Int16Array(RATE / 10).fill(8_000)], rate: RATE };
    },
    close: async () => undefined,
    ...over,
  };
  return { voice, asked };
}

function chat(voice: OwnerVoice, options: Partial<FsToolOptions> = {}, attach: (base: string) => ChatFolder["attachments"] = () => []) {
  const base = realpathSync(directories.create("tavi-speak-"));
  const data = join(base, "data");
  const managed = join(data, "chats", "default", "task-a");
  const other = join(data, "chats", "default", "task-b");
  mkdirSync(managed, { recursive: true });
  mkdirSync(other, { recursive: true });
  const folder: ChatFolder = {
    primary: managed,
    primaryKind: "managed",
    managed,
    scratch: join(managed, ".tmp"),
    home: join(managed, ".home"),
    attachments: attach(base),
    revision: 1,
  };
  const context: InvocationContext = { workspaceId: "default", principalId: "operator", runId: "task-a", caller: "test", folder };
  const fsOptions: FsToolOptions = { dataDirectory: data, ...options };
  const registry = new ToolRegistry();
  registerSpeakTool(registry, {
    voice,
    saver: folderSaver(fsOptions),
    readFile: folderFileReader(fsOptions),
    fileTaint: folderFileTaint(fsOptions),
  });
  const tool = registry.get("audio.speak")!;
  const assess = (input: unknown, locale?: "en" | "bg") => tool.assess!(input, locale === undefined ? context : { ...context, locale });
  const call = (input: unknown, more: { signal?: AbortSignal; contextLabel?: ContentLabel } = {}) =>
    tool.handler({
      input,
      context,
      signal: more.signal ?? new AbortController().signal,
      assessedSubjects: assess(input).subjects,
      ...(more.contextLabel === undefined ? {} : { contextLabel: more.contextLabel }),
    }) as Promise<Record<string, unknown>>;
  return { tool, managed, other, base, assess, call };
}

async function rejection(promise: Promise<unknown>): Promise<TaviError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (error instanceof TaviError) return error;
  throw new Error(`expected a TaviError, received ${String(error)}`);
}

/** A WAV file's rate, its count of samples and the loudest of them. */
function heard(file: string) {
  const bytes = readFileSync(file);
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.byteLength - 44) / 2);
  return {
    riff: `${bytes.toString("latin1", 0, 4)} ${bytes.toString("latin1", 8, 12)}`,
    channels: bytes.readUInt16LE(22),
    rate: bytes.readUInt32LE(24),
    samples: samples.length,
    peak: samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0),
  };
}

describe("audio.speak", () => {
  it("reads a text into a new WAV file with sound in it, named by its first words", async () => {
    const { voice, asked } = standIn();
    const { managed, call, tool } = chat(voice);
    const result = await call({ text: "# Good morning\n\nIt is **8:30**, and `tea` is ready. See [the list](https://example.com/list)." });
    expect(result).toEqual({ output: "audio/good-morning-it-is-8-30.wav", durationSec: 0.8, language: "en", voice: "en", characters: 58 });
    // A heading and a paragraph: two pieces, numbers written out, no mark and no address among them.
    expect(asked).toEqual([
      { text: "Good morning.", lang: "en", voice: undefined },
      { text: "It is eight thirty, and tea is ready. See the list.", lang: "en", voice: undefined },
    ]);
    // Two tenths of a second said, and the pause between two paragraphs.
    expect(heard(join(managed, "audio", "good-morning-it-is-8-30.wav"))).toEqual({
      riff: "RIFF WAVE",
      channels: 1,
      rate: RATE,
      samples: 0.8 * RATE,
      peak: 8_000,
    });
    expect([tool.effect, tool.timeoutMs]).toEqual(["mutating", 600_000]);
  });

  it("reads a file of the chat's folder in the language of its letters, by the voice named, into the file asked for", async () => {
    const { voice, asked } = standIn();
    const { managed, call } = chat(voice);
    writeFileSync(join(managed, "бележки.md"), "Добро утро.\n\n```\ncode\n```\n");
    const result = await call({ path: "бележки.md", voice: "ivan", output: "spoken/morning.wav" });
    expect(result).toMatchObject({ output: "spoken/morning.wav", language: "bg", voice: "ivan", characters: 11 });
    expect(asked).toEqual([{ text: "Добро утро.", lang: "bg", voice: "ivan" }]);
    expect(existsSync(join(managed, "spoken", "morning.wav"))).toBe(true);
    // Without an `output`, the file is named after the one read.
    expect(await call({ path: "бележки.md" })).toMatchObject({ output: "audio/бележки.wav" });
  });

  it("shows on the card the voice, about how long the clip will be and how the text begins", () => {
    const { voice } = standIn();
    const { managed, assess } = chat(voice);
    expect(assess({ text: "# Notice\n\nThe **water** is off on Saturday.", output: "a.wav" }).display.detail).toBe(
      "English voice, about 2 s of speech.\n\nIt begins: Notice. The water is off on Saturday.",
    );
    // A file's own words, a named voice, a long text in minutes with only its beginning, and a Bulgarian card.
    writeFileSync(join(managed, "long.md"), "Word. ".repeat(1_500));
    const long = assess({ path: "long.md", voice: "anna", output: "b.wav" }).display.detail ?? "";
    expect(long).toMatch(/^The voice anna, about 8 min of speech\.\n\nIt begins: Word\. Word\./);
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThan(400);
    expect(assess({ text: "Добро утро.", output: "c.wav" }, "bg").display.detail).toBe(
      "Български глас, около 1 сек говор.\n\nЗапочва така: Добро утро.",
    );
    expect(assess({ text: "Hello there.", language: "bg", output: "c2.wav" }).display.detail).toMatch(/^Bulgarian voice, about 1 s/);
    // Nothing is made up for a file that is not there, is not text or is too large, or for a call that is refused.
    writeFileSync(join(managed, "binary.md"), Buffer.from([72, 0, 105]));
    writeFileSync(join(managed, "huge.md"), "a".repeat(300 * 1024));
    for (const input of [{ path: "missing.md" }, { path: "binary.md" }, { path: "huge.md" }, { text: "Hello.", output: "hello.mp3" }])
      expect(assess({ output: "d.wav", ...input }).display.detail).toBeUndefined();
    // An emoji at the cut is left out whole, never as half of one.
    const cut = assess({ text: `${"a".repeat(298)}😀 and more`, output: "e.wav" }).display.detail ?? "";
    expect(cut.endsWith("…")).toBe(true);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it("refuses before anyone is asked a text the call would refuse: too long, nothing to say, no letters", () => {
    const { voice } = standIn();
    const { assess } = chat(voice);
    const refused = (text: string) => assess({ text, output: "f.wav" });
    expect(refused("Word. ".repeat(2_000))).toMatchObject({
      risk: "high",
      hardDeny: expect.stringMatching(/audio\.speak refused: .*10,?000/),
    });
    expect(refused("```\ncode\n```").hardDeny).toMatch(/^audio\.speak refused: \S/);
    expect(refused("12 34").hardDeny).toMatch(/^audio\.speak refused: \S/);
    for (const text of ["Word. ".repeat(2_000), "```\ncode\n```", "12 34"]) expect(refused(text).display.detail).toBeUndefined();
  });

  it("is assessed as fs.write's creation of the file, and marks the chat's folder when what it says is not the person's", async () => {
    let marked = 0;
    const { voice } = standIn();
    const { managed, assess, call } = chat(voice, { markFolderTainted: async () => void (marked += 1) });
    const assessed = assess({ text: "Hello there.", output: "a.wav" });
    expect(assessed).toMatchObject({
      ruleAliases: ["fs.write"],
      sink: "none",
      risk: "medium",
      display: { title: "Read text aloud into a.wav" },
    });
    expect(assessed.subjects).toHaveLength(1);
    expect(assess({ text: "Hello there." }).display.title).toBe("Read text aloud into audio/hello-there.wav");
    await call({ text: "Hello there." });
    expect(marked).toBe(0);
    await call({ text: "Hello there.", output: "b.wav" }, { contextLabel: untrustedLabel("web", { confidentiality: "public" }) });
    expect(marked).toBe(1);
    // A clip says what its file says: one a web page supplied marks the folder as its text would, with no label on the chat.
    mkdirSync(join(managed, "downloads"));
    writeFileSync(join(managed, "downloads", "page.txt"), "Hello from a page.");
    writeFileSync(join(managed, "mine.txt"), "Hello from me.");
    await call({ path: "mine.txt" });
    expect(marked).toBe(1);
    await call({ path: "downloads/page.txt", output: "page.wav" });
    expect(marked).toBe(2);
  });

  it("refuses a taken name, a file that is not WAV, and a place outside the chat's folders, and says nothing", async () => {
    const { voice, asked } = standIn();
    const { managed, other, assess, call } = chat(voice);
    writeFileSync(join(managed, "taken.wav"), "mine");
    expect(assess({ text: "Hello.", output: "taken.wav" }).hardDeny).toMatch(/already exists/);
    expect((await rejection(call({ text: "Hello.", output: "taken.wav" }))).message).toMatch(/taken\.wav already exists/);
    expect(readFileSync(join(managed, "taken.wav"), "utf8")).toBe("mine");
    expect((await rejection(call({ text: "Hello.", output: "hello.mp3" }))).message).toMatch(/hello\.mp3 does not end in \.wav/);
    // Refused at the gate too: nobody is asked to allow a call that cannot run.
    expect(assess({ text: "Hello.", output: "hello.mp3" }).hardDeny).toMatch(/audio\.speak refused: hello\.mp3 does not end in \.wav/);
    // So is a name longer than a file's may be.
    const long = `${"n".repeat(300)}.wav`;
    expect(assess({ text: "Hello.", output: long }).hardDeny).toMatch(
      /^audio\.speak refused: the output cannot be a file's name here: ENAMETOOLONG/,
    );
    await expect(call({ text: "Hello.", output: long })).rejects.toThrow(/cannot be a file's name here/);
    // A name with a NUL or a line's end in it is refused in words, not by an error thrown from the look.
    for (const output of ["a\u0000.wav", "a.wav\u0000.txt", "a\n.wav", "a.wav\n"]) {
      expect(assess({ text: "Hello.", output }).hardDeny, JSON.stringify(output)).toMatch(/^audio\.speak refused: /);
      await expect(call({ text: "Hello.", output })).rejects.toThrow(/control character|does not end in \.wav/);
    }
    expect(assess({ text: "Hello.", path: "a.md" }).hardDeny).toMatch(/exactly one of text or path/);
    expect(assess({}).hardDeny).toMatch(/exactly one of text or path/);
    expect((await rejection(call({ text: "Hello.", output: join(other, "theirs.wav") }))).code).toBe("INVALID_INPUT");
    expect(existsSync(join(other, "theirs.wav"))).toBe(false);
    expect(asked).toEqual([]);
  });

  it("refuses another chat's file, a file that is not text, both or neither of text and path, and a text too long or with nothing to say", async () => {
    const { voice, asked } = standIn();
    const { managed, other, call } = chat(voice);
    writeFileSync(join(other, "notes.md"), "Theirs.");
    await expect(call({ path: join(other, "notes.md") })).rejects.toThrow();
    await expect(call({ path: "../task-b/notes.md" })).rejects.toThrow();
    writeFileSync(join(managed, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    expect((await rejection(call({ path: "photo.png" }))).message).toMatch(/photo\.png is not a text file/);
    expect((await rejection(call({}))).message).toMatch(/exactly one of text or path/);
    expect((await rejection(call({ text: "Hi.", path: "photo.png" }))).message).toMatch(/exactly one of text or path/);
    // The number said is the limit, and nothing of the text is read: it is never cut.
    const long = await rejection(call({ text: "word ".repeat(2_001) }));
    expect(long.message).toMatch(/is 10004 characters to say and at most 10000 are read into one file/);
    expect((await rejection(call({ text: "```\nconst a = 1;\n```" }))).message).toMatch(/nothing to say/);
    expect((await rejection(call({ text: "12 + 30" }))).message).toMatch(/no letter to tell its language by: pass language/);
    expect(asked).toEqual([]);
    expect(existsSync(join(managed, "audio"))).toBe(false);
    // With the language named, numbers alone are read.
    expect(await call({ text: "12 + 30", language: "bg" })).toMatchObject({ language: "bg" });
  });

  it("says everything that is missing at once, and saves nothing", async () => {
    const { voice } = standIn({
      missing: async (lang) => [
        textRef("error.speak.missing.noVoice", { language: textRef(`error.speak.language.${lang}`) }),
        textRef("error.speak.missing.espeak", { command: "brew install espeak-ng" }),
      ],
    });
    const { managed, call } = chat(voice);
    const error = await rejection(call({ text: "Hello." }));
    expect(error.code).toBe("UNAVAILABLE");
    expect(error.message).toBe(
      "Nothing was read aloud: reading text into sound is not ready on this computer. no English voice is set up: `tavi setup speech --voices --yes` fetches the voices (127 MB); espeak-ng, which the voices need, is not installed: `brew install espeak-ng`. Tell the person this plainly, with the commands.",
    );
    expect(error.details).toMatchObject({
      refused: "no-voice",
      missing: [expect.any(String), "espeak-ng, which the voices need, is not installed: `brew install espeak-ng`"],
    });
    // A person reads each reason in their own language, the commands as they are.
    expect(renderTextRef(error.i18n!, cardWords({ locale: "bg" }))).toBe(
      "Нищо не беше прочетено на глас: четенето на текст на глас не е готово на този компютър. няма настроен английски глас: `tavi setup speech --voices --yes` изтегля гласовете (127 MB); espeak-ng, който е нужен на гласовете, не е инсталиран: `brew install espeak-ng`. Кажи това ясно на човека, заедно с командите.",
    );
    expect(existsSync(join(managed, "audio"))).toBe(false);
  });

  it("says one missing thing alone and four as one list, each a keyed text a reader's language can say", async () => {
    const said = async (missing: Awaited<ReturnType<OwnerVoice["missing"]>>) => {
      const { voice } = standIn({ missing: async () => missing });
      const error = await rejection(chat(voice).call({ text: "Hello." }));
      expect(TextRefSchema.safeParse(error.i18n).success).toBe(true);
      return { english: error.message, bulgarian: renderTextRef(error.i18n!, cardWords({ locale: "bg" })) };
    };
    const one = await said([textRef("error.speak.missing.platform")]);
    expect(one.english).toContain("this computer. speech runs on macOS and Linux only, not on this computer. Tell");
    expect(one.bulgarian).toContain("компютър. говорът работи само на macOS и Linux, не и на този компютър. Кажи");
    const four = await said([
      textRef("error.speak.missing.addOn"),
      textRef("error.speak.missing.noVoice", { language: textRef("error.speak.language.bg") }),
      textRef("error.speak.missing.espeak", { command: "sudo apt install espeak-ng" }),
      textRef("error.speak.missing.sandbox", { cause: textRef("error.speak.missing.didNotWork") }),
    ]);
    expect(four.english).toContain(
      "the speech add-on is not installed: `tavi plugins install speech`; no Bulgarian voice is set up: `tavi setup speech --voices --yes` fetches the voices (127 MB); espeak-ng, which the voices need, is not installed: `sudo apt install espeak-ng`; the sandbox does not run here: it did not work. Tell",
    );
    expect(four.bulgarian).toContain(
      "добавката за говор не е инсталирана: `tavi plugins install speech`; няма настроен български глас: `tavi setup speech --voices --yes` изтегля гласовете (127 MB); espeak-ng, който е нужен на гласовете, не е инсталиран: `sudo apt install espeak-ng`; изолираната среда не работи тук: не стана. Кажи",
    );
  });

  it("never answers with silence: a clip with no sound, or none at all, is an error and no file", async () => {
    for (const clauses of [[new Int16Array(RATE).fill(100)], [new Int16Array(0)], []]) {
      const { voice } = standIn({ say: async () => ({ clauses, rate: RATE }) });
      const { managed, call } = chat(voice);
      expect((await rejection(call({ text: "Hello." }))).message).toMatch(/the voice made no sound for this text, so no file was saved/);
      expect(existsSync(join(managed, "audio"))).toBe(false);
    }
  });

  it("saves nothing when the voice fails or the turn is stopped", async () => {
    const failing = standIn({ say: async () => Promise.reject(new Error("the engine stopped")) });
    const first = chat(failing.voice);
    expect((await rejection(first.call({ text: "Hello." }))).message).toMatch(/could not be read aloud: the engine stopped/);
    const stopped = new AbortController();
    stopped.abort(new TaviError("CANCELLED", "the turn was stopped"));
    const second = chat(standIn().voice);
    await expect(second.call({ text: "Hello." }, { signal: stopped.signal })).rejects.toThrow("the turn was stopped");
    expect([existsSync(join(first.managed, "audio")), existsSync(join(second.managed, "audio"))]).toEqual([false, false]);
  });

  it("cuts a long text into pieces the engine takes, with a pause between them", async () => {
    const { voice, asked } = standIn({ mostAtOnce: async () => 40 });
    const { managed, call } = chat(voice);
    const result = await call({
      text: "One sentence is said here. Another one follows it now.\n\nAnd a last paragraph.",
      output: "long.wav",
    });
    expect(asked.map(({ text }) => text)).toEqual(["One sentence is said here.", "Another one follows it now.", "And a last paragraph."]);
    // Three tenths said; a quarter of a second between sentences, six tenths between paragraphs.
    expect(result["durationSec"]).toBe(1.2);
    expect(heard(join(managed, "long.wav")).samples).toBe(Math.round(0.3 * RATE) + Math.round(0.25 * RATE) + Math.round(0.6 * RATE));
  });

  it("keeps its own audio folder when an attached folder is labelled audio", async () => {
    const { voice } = standIn();
    const { managed, base, assess, call } = chat(voice, {}, (base) => {
      mkdirSync(join(base, "audio"));
      return [{ path: join(base, "audio"), mode: "ro", label: "audio" }];
    });
    // With no output named, the clip is the chat's own: not refused for the attached folder being read-only.
    expect(assess({ text: "Hello there." }).hardDeny).toBeUndefined();
    const own = await call({ text: "Hello there." });
    expect(existsSync(join(managed, "audio", "hello-there.wav"))).toBe(true);
    expect(own).toMatchObject({ output: "audio/hello-there.wav" });
    expect(existsSync(join(base, "audio", "hello-there.wav"))).toBe(false);
  });
});

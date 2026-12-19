import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { VoiceSetupStatusSchema } from "@tavi/contracts";
import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { analyzerConfigPath } from "../../src/features/video/probe.js";
import {
  brewReason,
  createVoiceSetup,
  voiceSetupCommands,
  withVoiceEntry,
  type VoiceSetupOptions,
} from "../../src/features/video/voice-setup.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

/** A small stand-in for Whisper's base model: what the step pins is its size and checksum, whatever they are. */
const BODY = new TextEncoder().encode("ggml stand-in model bytes");
const MODEL = {
  file: "ggml-test.bin",
  url: "https://example.test/ggml-test.bin",
  sha256: createHash("sha256").update(BODY).digest("hex"),
  bytes: BODY.byteLength,
  licence: "MIT",
} as unknown as NonNullable<VoiceSetupOptions["model"]>;

const answering = (body: Uint8Array) => vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof globalThis.fetch;

/** Waits for the job `start` began to end, reading `status` as a step does. */
async function settled(setup: ReturnType<typeof createVoiceSetup>) {
  for (let tries = 0; tries < 200; tries++) {
    const now = await setup.status();
    if (now.job?.state !== "running") return now;
    await delay(5);
  }
  throw new Error("the voice setup job did not end");
}

describe("withVoiceEntry", () => {
  it("puts the built-in whisper.cpp first in the transcription chain and keeps everything the person wrote", () => {
    const mine = { type: "command", id: "my-asr", command: ["/usr/local/bin/asr"] };
    expect(withVoiceEntry({ pose: [{ type: "builtin", id: "mediapipe" }], transcribe: [mine] }, "ggml-base.bin", "MIT")).toEqual({
      pose: [{ type: "builtin", id: "mediapipe" }],
      transcribe: [{ type: "builtin", id: "whisper-cpp", model: { path: "ggml-base.bin", licence: "MIT" } }, mine],
    });
  });

  it("gives an entry that names no model this one, and leaves one that names its own as it is", () => {
    expect(withVoiceEntry({ transcribe: [{ type: "builtin", id: "whisper-cpp" }] }, "ggml-base.bin", "MIT")).toEqual({
      transcribe: [{ type: "builtin", id: "whisper-cpp", model: { path: "ggml-base.bin", licence: "MIT" } }],
    });
    const own = { type: "builtin", id: "whisper-cpp", model: { path: "/models/ggml-large.bin", licence: "MIT" } };
    expect(withVoiceEntry({ transcribe: [own] }, "ggml-base.bin", "MIT")).toEqual({ transcribe: [own] });
    expect(withVoiceEntry(undefined, "ggml-base.bin", "MIT")).toEqual({
      transcribe: [{ type: "builtin", id: "whisper-cpp", model: { path: "ggml-base.bin", licence: "MIT" } }],
    });
  });
});

describe("brewReason", () => {
  it("says Homebrew's own error line, else its last line, else nothing", () => {
    expect(brewReason("==> Fetching\nError: Xcode's command line tools are not installed.\n  xcode-select --install\n")).toBe(
      ": Error: Xcode's command line tools are not installed.",
    );
    expect(brewReason("==> Fetching\nNeed sudo access on macOS\n")).toBe(": Need sudo access on macOS");
    expect(brewReason("")).toBe("");
  });
});

describe("createVoiceSetup", () => {
  const base = (dataDirectory: string, overrides: Partial<VoiceSetupOptions> = {}): VoiceSetupOptions => ({
    dataDirectory,
    platform: "darwin",
    ffmpegFound: () => false,
    whisperFound: async () => false,
    transcriberReady: () => false,
    reload: async () => undefined,
    brew: () => "/opt/homebrew/bin/brew",
    runBrew: async () => ({ code: 0, output: "" }),
    fetch: answering(BODY),
    model: MODEL,
    ...overrides,
  });

  it("names what is missing, the commands that add it by hand, and whether it can add it itself", async () => {
    const data = directories.create("tavi-voice-");
    const status = await createVoiceSetup(base(data)).status();
    expect(status).toMatchObject({ supported: true, ready: false, ffmpeg: false, whisper: false, model: false, automatic: true });
    expect(status.missing).toEqual(["FFmpeg", "whisper.cpp", "a speech model"]);
    expect(status.commands).toEqual(voiceSetupCommands("darwin", join(data, "video", "models"), MODEL));
    expect(status.commands[0]).toBe("brew install whisper-cpp ffmpeg");
    // No Homebrew: the commands, never a job that cannot run.
    expect((await createVoiceSetup(base(data, { brew: () => undefined })).status()).automatic).toBe(false);
    expect((await createVoiceSetup(base(data, { platform: "win32" })).status()).supported).toBe(false);
  });

  it("gives Linux runnable commands: apt, a whisper.cpp build as your user, the model's folder and its checksum (SER8 UI-10, AI-5)", () => {
    const models = "/data/video/models";
    const all = voiceSetupCommands("linux", models, MODEL);
    expect(all[0]).toBe("sudo apt install -y ffmpeg build-essential cmake git");
    expect(all.some((line) => line.startsWith("git clone --depth 1 https://github.com/ggml-org/whisper.cpp"))).toBe(true);
    expect(all.some((line) => line.includes("~/.local/bin/") && !line.includes("sudo"))).toBe(true);
    expect(all.at(-3)).toBe(`mkdir -p '${models}'`);
    expect(all.at(-1)).toBe(`echo "${MODEL.sha256}  "'${models}/${MODEL.file}' | sha256sum -c -`);
    // No prose inside a command, and no Homebrew on Linux.
    expect(all.join("\n")).not.toMatch(/#|brew/u);
    // Only what is missing: FFmpeg here, so neither the build nor its packages.
    expect(voiceSetupCommands("linux", models, MODEL, { ffmpeg: false, whisper: false, model: true })).toEqual([
      `mkdir -p '${models}'`,
      `curl -L -o '${models}/${MODEL.file}' ${MODEL.url}`,
      `echo "${MODEL.sha256}  "'${models}/${MODEL.file}' | sha256sum -c -`,
    ]);
    // A Mac's default data folder has a space: each path stays one word (review FINDING-001).
    const mac = "/Users/me/Library/Application Support/tavi/video/models";
    expect(voiceSetupCommands("darwin", mac, MODEL, { ffmpeg: false, whisper: false, model: true })[0]).toBe(`mkdir -p '${mac}'`);
    expect(voiceSetupCommands("linux", "/data/it's/models", MODEL, { ffmpeg: false, whisper: false, model: true })[0]).toBe(
      `mkdir -p '/data/it'\\''s/models'`,
    );
    // Nothing to run where voice messages are not set up (FINDING-003).
    expect(voiceSetupCommands("win32", models, MODEL)).toEqual([]);
    expect(voiceSetupCommands("darwin", models, MODEL, { ffmpeg: true, whisper: false, model: false })).toEqual(["brew install ffmpeg"]);
  });

  // The owner's answer is parsed with the schema by the Welcome page; tests run on one platform, so every platform's
  // list is built here (SER8 re-test RT-UI-1: Linux's 7 lines failed a bound of 4).
  it.each(["linux", "darwin", "win32"] as const)("fits the status schema on %s, with a long data folder", (platform) => {
    const long = join("/data", "d".repeat(1_000), "video", "models");
    const commands = voiceSetupCommands(platform, long, MODEL);
    expect(VoiceSetupStatusSchema.shape.commands.safeParse(commands).success).toBe(true);
  });

  it("installs the missing tools with Homebrew, keeps the pinned model, names it in analyzers.json and reloads", async () => {
    const data = directories.create("tavi-voice-");
    let installed = false;
    let configured = false;
    const ran: (readonly string[])[] = [];
    const reload = vi.fn(async () => {
      configured = true;
    });
    const setup = createVoiceSetup(
      base(data, {
        ffmpegFound: () => installed,
        whisperFound: async () => installed,
        transcriberReady: () => configured,
        reload,
        runBrew: async (_brew, args) => {
          ran.push(args);
          installed = true;
          return { code: 0, output: "" };
        },
      }),
    );
    expect((await setup.start()).job).toMatchObject({ state: "running" });
    const done = await settled(setup);
    expect(done).toMatchObject({ ready: true, missing: [], job: { state: "done" } });
    // A fixed argument list, the formulae missing and nothing else.
    expect(ran).toEqual([["install", "whisper-cpp", "ffmpeg"]]);
    expect(readFileSync(join(data, "video", "models", MODEL.file))).toEqual(Buffer.from(BODY));
    expect(JSON.parse(readFileSync(analyzerConfigPath(data), "utf8"))).toEqual({
      transcribe: [{ type: "builtin", id: "whisper-cpp", model: { path: MODEL.file, licence: "MIT" } }],
    });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("keeps no model whose checksum differs, and says so", async () => {
    const data = directories.create("tavi-voice-");
    const tampered = new Uint8Array(BODY);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    const setup = createVoiceSetup(base(data, { ffmpegFound: () => true, whisperFound: async () => true, fetch: answering(tampered) }));
    await setup.start();
    const failed = await settled(setup);
    expect(failed.job).toMatchObject({ state: "failed", phase: "download" });
    expect(failed.job?.message).toMatch(/not the one expected/);
    expect(existsSync(join(data, "video", "models", MODEL.file))).toBe(false);
    expect(existsSync(join(data, "video", "models", `${MODEL.file}.download`))).toBe(false);
    expect(existsSync(analyzerConfigPath(data))).toBe(false);
  });

  it("never overwrites an analyzers.json it cannot read, and says what to fix", async () => {
    const data = directories.create("tavi-voice-");
    mkdirSync(join(data, "video"), { recursive: true });
    writeFileSync(analyzerConfigPath(data), "{ not json");
    const setup = createVoiceSetup(base(data, { ffmpegFound: () => true, whisperFound: async () => true }));
    const before = await setup.status();
    expect(before.automatic).toBe(false);
    expect(before.missing).toContain(`${analyzerConfigPath(data)} is not JSON`);
    await setup.start();
    const failed = await settled(setup);
    expect(failed.job).toMatchObject({ state: "failed", phase: "configure" });
    expect(readFileSync(analyzerConfigPath(data), "utf8")).toBe("{ not json");
  });

  it("says Homebrew's failure, and installs nothing else after it", async () => {
    const data = directories.create("tavi-voice-");
    const fetch = answering(BODY);
    const setup = createVoiceSetup(base(data, { runBrew: async () => ({ code: 1, output: "Error: no bottle" }), fetch }));
    await setup.start();
    const failed = await settled(setup);
    expect(failed.job).toMatchObject({ state: "failed", phase: "install" });
    expect(failed.job?.message).toBe("Homebrew could not install whisper-cpp and ffmpeg (exit 1): Error: no bottle");
    expect(fetch).not.toHaveBeenCalled();
  });
});

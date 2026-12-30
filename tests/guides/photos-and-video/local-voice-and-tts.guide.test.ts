import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "vitest";

import { openCall } from "../support/apps.js";
import { newChat } from "../support/browser-site.js";
import { installVoices } from "../support/speech.js";
import {
  approveAndWaitForAnswer,
  attachReadWrite,
  dismissChecklist,
  lastAnswer,
  projectsFolder,
  restartOwner,
  sendAndApproveIfAsked,
  useRealTmpdir,
} from "../support/steps.js";
import { installAnalyzers } from "../support/video.js";
import { walkGuide } from "../support/walk.js";

useRealTmpdir();

let code = "";
/** A made-up notice: nobody's words. */
const NOTICE = "# Allotment notice\n\nThe water will be off on Saturday, from nine until noon. Please fill your cans on Friday evening.\n";
const clip = (): string => join(code, "notices/water.wav");

/** The loudest sample of a 16-bit WAV file, of 32,768, and how many seconds it lasts. */
function heard(file: string): { readonly peak: number; readonly seconds: number } {
  const bytes = readFileSync(file);
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.byteLength - 44) / 2);
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return { peak, seconds: samples.length / bytes.readUInt32LE(24) };
}

walkGuide("photos-and-video/local-voice-and-tts", {
  configured: true,
  model: true,
  timeoutMs: 1_200_000,
  steps: {
    "set-up-the-voices": async (walk) => {
      const screen = await walk.terminal({ title: "tavi setup speech --voices", args: ["setup", "speech", "--voices"], cols: 120 });
      const text = screen.join("\n");
      expect(text).toContain("Voices that read text into sound");
      expect(text).toMatch(/bg_BG/);
      expect(text).toMatch(/en_US/);
      // The recogniser is not listed, and nothing is fetched until `--yes`.
      expect(text).not.toMatch(/recogni/i);
      expect(text).toMatch(/Nothing was fetched/);
      installVoices(walk.dataDir, walk.tavi);
      expect(walk.taviJson<{ ready: boolean; hears: boolean }>("setup", "speech", "--voices")).toMatchObject({ ready: true, hears: false });
    },
    "attach-a-folder-and-ask-for-the-clip": async (walk) => {
      code = projectsFolder("local-voice-and-tts", { "notices/water.md": NOTICE });
      // What reads the clip back in the last step: whisper.cpp on a model the reader downloaded.
      await installAnalyzers(walk.dataDir, ["ggml-base.bin"], {
        transcribe: [{ type: "builtin", id: "whisper-cpp", model: { path: "ggml-base.bin", licence: "MIT" } }],
      });
      await restartOwner(walk.dataDir, ["--fs-root", code]);
      const page = await walk.open("/");
      await dismissChecklist(page);
      await newChat(page);
      await attachReadWrite(page, "notices");
      const composer = page.locator(".composer-box textarea");
      await composer.fill("Read notices/water.md aloud into an audio file next to it, notices/water.wav.");
      await walk.shot();
      await composer.press("Enter");
    },
    "allow-the-file": async (walk) => {
      const page = await walk.page();
      const card = page.locator("section.round").last();
      await card.getByRole("button", { name: "Allow for this chat" }).waitFor({ timeout: 360_000 });
      await expect(card.textContent()).resolves.toContain("Read text aloud into notices/water.wav");
      await walk.shot(card);
      await approveAndWaitForAnswer(page, "Allow for this chat");
    },
    "listen-to-the-clip": async (walk) => {
      const page = await walk.page();
      // The answer is there once the call is done: with no clip, what Tavi said is why.
      const said = (await (await lastAnswer(page)).textContent()) ?? "";
      expect(existsSync(clip()), `no clip was made; Tavi said: ${said}`).toBe(true);
      // A clip with sound in it, about as long as two sentences take to say.
      const { peak, seconds } = heard(clip());
      expect(peak).toBeGreaterThan(3_000);
      expect(seconds).toBeGreaterThan(4);
      expect(seconds).toBeLessThan(30);
      const spoke = await openCall(page, "audio.speak");
      await spoke.getByRole("button", { name: "Play", exact: true }).click();
      const player = page.locator("audio.spoken-clip-player");
      await player.waitFor({ timeout: 30_000 });
      await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.duration), { timeout: 30_000 }).toBeGreaterThan(4);
      await player.scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")] });
    },
    "check-what-was-said": async (walk) => {
      const page = await walk.page();
      await sendAndApproveIfAsked(page, "Transcribe notices/water.wav with audio.transcribe and tell me what it says.");
      // The words are read from the clip, not remembered from the notice.
      await expect(page.locator("main summary", { hasText: "audio.transcribe" }).count()).resolves.toBeGreaterThan(0);
      const answer = await lastAnswer(page);
      await expect(answer.textContent()).resolves.toMatch(/Saturday/i);
      await expect(answer.textContent()).resolves.toMatch(/Friday/i);
      await walk.shot(answer, { mask: [answer.locator(".text")] });
    },
  },
});

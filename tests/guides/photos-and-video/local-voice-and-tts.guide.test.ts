import { existsSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";

import { expect } from "vitest";

import { newChat } from "../support/browser-site.js";
import {
  approveAndWaitForAnswer,
  attachReadWrite,
  dismissChecklist,
  projectsFolder,
  restartOwner,
  sendAndApproveIfAsked,
  useRealTmpdir,
} from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

useRealTmpdir();

let code = "";
const isMac = platform() === "darwin";
const ttsCmd = isMac
  ? 'say -o audio/brief.aiff "Local speech synthesis is ready."'
  : 'espeak-ng -w audio/brief.wav "Local speech synthesis is ready."';
const rawFile = isMac ? "audio/brief.aiff" : "audio/brief.wav";

walkGuide("photos-and-video/local-voice-and-tts", {
  configured: true,
  model: true,
  timeoutMs: 1_200_000,
  steps: {
    "attach-an-output-folder-and-ask-for-spoken-audio": async (walk) => {
      code = projectsFolder("local-voice-and-tts", {
        "audio/script.txt": "Local speech synthesis is ready.\n",
      });
      await restartOwner(walk.dataDir, ["--fs-root", code]);
      const page = await walk.open("/");
      await dismissChecklist(page);
      await newChat(page);
      await attachReadWrite(page, "audio");
      const composer = page.locator(".composer-box textarea");
      await composer.fill(`Run \`${ttsCmd}\` with sandbox.run to synthesize a spoken audio clip, then report the file size.`);
      await walk.shot();
      await composer.press("Enter");
    },
    "approve-the-local-synthesis-command": async (walk) => {
      const page = await walk.page();
      const card = page.locator("section.round").last();
      await card.getByRole("button", { name: "Allow for this chat" }).waitFor({ timeout: 360_000 });
      await walk.shot(card);
      await approveAndWaitForAnswer(page, "Allow for this chat");
    },
    "check-the-generated-audio-file": async (walk) => {
      const page = await walk.page();
      await expect.poll(() => existsSync(join(code, rawFile)), { timeout: 30_000 }).toBe(true);
      await page.locator("main .markdown").last().scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
    "convert-the-clip-with-ffmpeg": async (walk) => {
      const page = await walk.page();
      await sendAndApproveIfAsked(
        page,
        `Use sandbox.run to convert ${rawFile} to audio/brief.mp3 with \`ffmpeg -y -i ${rawFile} audio/brief.mp3\` and confirm the output file.`,
      );
      await expect.poll(() => existsSync(join(code, "audio/brief.mp3")), { timeout: 30_000 }).toBe(true);
      await page.locator("main .markdown").last().scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
  },
});

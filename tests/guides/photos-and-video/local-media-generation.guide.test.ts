import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect } from "vitest";

import { newChat } from "../support/browser-site.js";
import {
  approveAndWaitForAnswer,
  attachReadWrite,
  dismissChecklist,
  projectsFolder,
  restartOwner,
  useRealTmpdir,
} from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

useRealTmpdir();

let code = "";

walkGuide("photos-and-video/local-media-generation", {
  configured: true,
  model: true,
  timeoutMs: 600_000,
  steps: {
    "attach-your-media-folder-and-describe-the-edit": async (walk) => {
      code = projectsFolder("local-media-generation", {
        "media/README.md": "# Media workspace\n",
      });
      // Generate a small neutral test still locally with ffmpeg so the grading step has a real image.
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=1", "-frames:v", "1", join(code, "media/still.png")], {
        stdio: "ignore",
      });
      await restartOwner(walk.dataDir, ["--fs-root", code]);
      const page = await walk.open("/");
      await dismissChecklist(page);
      await newChat(page);
      await attachReadWrite(page, "media");
      const composer = page.locator(".composer-box textarea");
      await composer.fill(
        'Use sandbox.run to apply a warm color grade to media/still.png with `ffmpeg -y -i media/still.png -vf "colorbalance=rs=0.15:gs=0.05:bs=-0.12" media/graded.png` and confirm the output.',
      );
      await walk.shot();
      await composer.press("Enter");
    },
    "approve-the-local-media-command": async (walk) => {
      const page = await walk.page();
      const card = page.locator("section.round").last();
      await card.getByRole("button", { name: "Allow for this chat" }).waitFor({ timeout: 360_000 });
      await walk.shot(card);
      await approveAndWaitForAnswer(page, "Allow for this chat");
    },
    "review-the-output-file": async (walk) => {
      const page = await walk.page();
      await expect.poll(() => existsSync(join(code, "media/graded.png")), { timeout: 30_000 }).toBe(true);
      await page.locator("main .markdown").last().scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
    "connect-a-dedicated-local-media-server": async (walk) => {
      const page = await walk.open("/settings/apps");
      await page
        .getByText(/MCP|Connected apps/i)
        .first()
        .waitFor({ timeout: 15_000 });
      await walk.shot();
    },
  },
});

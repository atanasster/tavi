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
  sendAndApproveIfAsked,
  useRealTmpdir,
} from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

useRealTmpdir();

let code = "";

walkGuide("files-and-code/local-data-and-science", {
  configured: true,
  model: true,
  timeoutMs: 1_200_000,
  steps: {
    "attach-your-data-folder-and-ask-a-question": async (walk) => {
      code = projectsFolder("local-data-and-science", {
        "lab/measurements.csv": [
          "sample,temperature_c,voltage_v",
          "S1,22.1,3.31",
          "S2,22.4,3.30",
          "S3,21.9,3.32",
          "S4,22.2,3.29",
          "S5,39.8,3.31",
          "S6,22.0,3.30",
          "",
        ].join("\n"),
      });
      await restartOwner(walk.dataDir, ["--fs-root", code]);
      const page = await walk.open("/");
      await dismissChecklist(page);
      await newChat(page);
      await attachReadWrite(page, "lab");
      const composer = page.locator(".composer-box textarea");
      await composer.fill(
        "Use sandbox.run with python3 to compute the mean and standard deviation of temperature_c in lab/measurements.csv and identify the outlier sample.",
      );
      await walk.shot();
      await composer.press("Enter");
    },
    "approve-the-local-python-run": async (walk) => {
      const page = await walk.page();
      const card = page.locator("section.round").last();
      await card.getByRole("button", { name: "Allow for this chat" }).waitFor({ timeout: 360_000 });
      await walk.shot(card);
      await approveAndWaitForAnswer(page, "Allow for this chat");
    },
    "review-the-computed-results": async (walk) => {
      const page = await walk.page();
      const answer = page.locator("main .markdown").last();
      await answer.scrollIntoViewIfNeeded();
      expect((await answer.textContent()) ?? "").toMatch(/S5|39\.8/);
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
    "save-a-summary-report": async (walk) => {
      const page = await walk.page();
      await sendAndApproveIfAsked(page, "Write those findings and the outlier row to lab/analysis-report.md using fs.write.");
      await expect.poll(() => existsSync(join(code, "lab/analysis-report.md")), { timeout: 30_000 }).toBe(true);
      await page.locator("main .markdown").last().scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
  },
});

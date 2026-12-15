import { existsSync, readFileSync } from "node:fs";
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
const SOURCE_URL = "https://example.com";

walkGuide("web-and-browser/deep-research-to-website", {
  configured: true,
  model: true,
  timeoutMs: 1_200_000,
  steps: {
    "attach-a-working-folder-and-ask-for-the-research-page": async (walk) => {
      code = projectsFolder("deep-research-to-website", {
        "brief/README.md": "# Research brief output\n",
      });
      await restartOwner(walk.dataDir, ["--fs-root", code, "--http-allow-host", "example.com"]);
      const page = await walk.open("/");
      await dismissChecklist(page);
      await newChat(page);
      await attachReadWrite(page, "brief");
      const composer = page.locator(".composer-box textarea");
      await composer.fill(
        `Read ${SOURCE_URL} with web_fetch, then write a concise self-contained HTML summary page (under 30 lines) to brief/index.html with a 2-row facts table and a tiny inline SVG badge.`,
      );
      await walk.shot();
      await composer.press("Enter");
    },
    "approve-writing-the-page": async (walk) => {
      const page = await walk.page();
      const card = page.locator("section.round").last();
      await card.getByRole("button", { name: "Allow once" }).waitFor({ timeout: 360_000 });
      await walk.shot(card);
      await approveAndWaitForAnswer(page, "Allow once");
    },
    "inspect-the-generated-page-and-sources": async (walk) => {
      const page = await walk.page();
      const htmlPath = join(code, "brief/index.html");
      await expect.poll(() => existsSync(htmlPath), { timeout: 30_000 }).toBe(true);
      const html = readFileSync(htmlPath, "utf8");
      expect(html.toLowerCase()).toContain("<html");
      expect(html.toLowerCase()).toContain("example");
      await page.locator("main .markdown").last().scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
    "ask-for-a-refinement": async (walk) => {
      const page = await walk.page();
      await sendAndApproveIfAsked(
        page,
        "Add a short Key Takeaway callout box to brief/index.html using fs.write and tell me what you added.",
      );
      await page.locator("main .markdown").last().scrollIntoViewIfNeeded();
      await walk.shot(undefined, { mask: [page.locator("main .markdown")], frame: "answer" });
    },
  },
});

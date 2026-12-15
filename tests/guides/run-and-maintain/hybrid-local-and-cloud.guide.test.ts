import { expect } from "vitest";

import { MODEL } from "../../../scripts/docs/session.mjs";
import { newChat } from "../support/browser-site.js";
import { dismissChecklist, modelTextMatcher, send } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

walkGuide("run-and-maintain/hybrid-local-and-cloud", {
  configured: true,
  model: true,
  timeoutMs: 600_000,
  steps: {
    "keep-your-default-on-your-local-server": async (walk) => {
      // Discover models on the configured local connection so the chat picker lists every model on ser8.
      walk.tavi("models", "discover", MODEL.connection);
      const page = await walk.open("/settings/models");
      await page.getByText(modelTextMatcher(MODEL.main)).first().waitFor({ timeout: 15_000 });
      await walk.shot();
    },
    "start-a-private-local-chat": async (walk) => {
      const page = await walk.open("/");
      await dismissChecklist(page);
      await send(page, "Name one planet. One word.");
      expect((await page.locator("main .markdown").last().textContent()) ?? "").toMatch(/\S+/);
      await walk.shot(undefined, { mask: [page.locator("main .markdown")] });
    },
    "open-the-chat-model-picker": async (walk) => {
      const page = await walk.page();
      const picker = page.getByRole("combobox", { name: "Chat model" }).or(page.getByLabel("Chat model")).first();
      await picker.click();
      await page.getByRole("option").first().waitFor({ timeout: 10_000 });
      await walk.shot();
    },
    "check-the-local-only-boundary": async (walk) => {
      const page = await walk.page();
      await newChat(page);
      await page.getByLabel("Chat model").waitFor({ timeout: 10_000 });
      await walk.shot();
    },
  },
});

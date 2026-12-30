import { expect } from "vitest";

import { MODEL } from "../../../scripts/docs/session.mjs";
import { checklistState } from "../support/steps.js";
import { keyFile, walkGuide } from "../support/walk.js";

walkGuide("get-started/web-canvas-tour", {
  configured: false,
  model: true,
  steps: {
    "open-the-canvas": async (walk) => {
      const page = await walk.open("/");
      await page.waitForURL(/\/welcome\/who$/);
      await page.getByRole("heading", { name: "Who will use Tavi here?" }).waitFor();
      await walk.shot();
      await page.getByRole("button", { name: /^Just me/ }).click();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.waitForURL(/\/welcome\/model$/);
    },
    "connect-a-model": async (walk) => {
      const page = await walk.page();
      await page
        .getByRole("button", { name: /^OpenRouter/ })
        .first()
        .click();
      await page.getByRole("button", { name: "Sign in with OpenRouter" }).waitFor();
      await walk.shot();
      // The key the walk uses is real, so it is never typed into a page: the same connection is made from the key file.
      walk.unwalked("signing in or pasting the key: the walk connects OpenRouter with tavi setup --key-file instead");
      walk.tavi(
        "setup",
        "--non-interactive",
        "--preset",
        "openrouter",
        "--key-file",
        keyFile,
        "--model",
        MODEL.main,
        "--fast-model",
        MODEL.fast,
      );
      expect(checklistState(walk.tavi, "model")).toBe("done");
    },
    "ask-your-first-question": async (walk) => {
      // The model was connected in a terminal, so Welcome is opened again: it opens on the first step still to do.
      const page = await walk.open("/welcome");
      await page.waitForURL(/\/welcome\/ideas$/);
      await page.getByRole("textbox", { name: "Your first question" }).fill("In two sentences: what can you do for a family at home?");
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      const next = page.getByRole("region", { name: "Who and what joins next" });
      await next.waitFor({ timeout: 120_000 });
      for (const name of ["Add a person", "Add a device"])
        await expect(next.getByRole("button", { name, exact: true }).count()).resolves.toBe(1);
      await walk.shot(undefined, { mask: [page.locator("main .markdown").last()] });
      expect(checklistState(walk.tavi, "ideas")).toBe("done");
    },
    "tell-tavi-about-you": async (walk) => {
      const page = await walk.page();
      await page.getByRole("navigation").getByRole("button", { name: /^Home/ }).first().click();
      await page
        .getByRole("region", { name: /^Setup checklist/ })
        .getByRole("button", { name: "About you", exact: true })
        .click();
      await page.waitForURL(/\/welcome\/about$/);
      await page.getByLabel("Your name").fill("Alex");
      await expect(page.getByLabel("Your time zone").textContent()).resolves.toContain("London");
      // Saving moves Welcome on to the next step: the picture shows the form as the reader fills it.
      await walk.shot();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.waitForURL(/\/welcome\/tasks$/);
      expect(walk.tavi("config", "get", "operator.name").trim()).toContain("Alex");
    },
    "choose-where-you-keep-tasks": async (walk) => {
      const page = await walk.page();
      await walk.shot();
      await page.getByRole("button", { name: "Use Tavi’s list" }).click();
      await page.waitForURL(/\/welcome\/channels$/);
      // As the guide says, the phone is left for its own guide, and voice messages for later.
      await page.getByRole("button", { name: "Skip", exact: true }).click();
      await page.waitForURL(/\/welcome\/voice$/);
      await page.getByRole("button", { name: "Skip", exact: true }).click();
      await page.waitForURL(/\/welcome\/search$/);
      expect(checklistState(walk.tavi, "tasks")).toBe("done");
    },
    "turn-on-web-search": async (walk) => {
      const page = await walk.page();
      await page.getByLabel("Search provider").click();
      await page.getByRole("option", { name: "Tavily", exact: true }).click();
      await walk.shot();
      await page.getByRole("button", { name: "Add and test", exact: true }).click();
      const refused = page.getByText("rate limited");
      await refused.or(page.getByText("Do this in a terminal:")).first().waitFor();
      const isRefused = await refused.isVisible();
      if (isRefused) {
        walk.unwalked("Tavily's free use was spent just now: the step is skipped, as its text says it can be");
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      }
      // The walk's owner runs in a terminal, not as a service: Welcome lists that step next, done in a terminal.
      await page.waitForURL(/\/welcome\/service$/, { timeout: 30_000 });
      await page.getByText("Do this in a terminal:").waitFor();
      await page.getByRole("button", { name: "Skip", exact: true }).click();
      // Added before it is tested, so it is there where its free use was spent too.
      expect(walk.tavi("search", "list")).toMatch(/tavily/i);
    },
  },
});

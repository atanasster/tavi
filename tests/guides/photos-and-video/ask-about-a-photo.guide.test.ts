import { join } from "node:path";

import { expect } from "vitest";

import { root } from "../../../scripts/docs/browser.mjs";
import { homeId, send, lastAnswer } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

/** A drawn still life (three apples in a blue bowl, a lemon beside it), saved as a GIF: nobody's photo. */
const picture = join(root, "tests/guides/fixtures/ask-about-a-photo/fruit-bowl.gif");
/** The same drawing as a JPEG, as a camera saves a photo. */
const photo = join(root, "tests/guides/fixtures/ask-about-a-photo/fruit-bowl.jpg");

const viewed = (history: string) => history.split("artifacts.view_image").length - 1;

walkGuide("photos-and-video/ask-about-a-photo", {
  configured: true,
  model: true,
  steps: {
    "attach-the-picture": async (walk) => {
      const page = await walk.open("/");
      await page.locator("input[type=file]").setInputFiles(picture);
      await page.getByRole("list", { name: "Attached files" }).getByText("fruit-bowl.gif").waitFor();
      await walk.shot(page.locator("form").last());
    },
    "ask-about-it": async (walk) => {
      const page = await walk.page();
      await send(page, "What fruit is in this picture, and how many of each? One short line.");
      expect(viewed(walk.tavi("tasks", "history", homeId(walk.tavi)))).toBeGreaterThanOrEqual(1);
      await page.getByText("artifacts.view_image").first().waitFor();
      await walk.shot(undefined, { mask: [page.locator("article .text")] });
    },
    "ask-a-follow-up": async (walk) => {
      const page = await walk.page();
      await send(page, "What colour is the bowl? One short line.");
      const answer = await lastAnswer(page);
      await expect(answer.textContent()).resolves.toMatch(/blue/i);
      await walk.shot(answer, { mask: [answer.locator(".text")] });
    },
    "know-which-pictures-go": async (walk) => {
      const page = await walk.page();
      await page.locator("input[type=file]").setInputFiles(photo);
      await page.getByRole("list", { name: "Attached files" }).getByText("fruit-bowl.jpg").waitFor();
      // The camera button beside the paperclip takes one with the device's camera instead.
      await page.getByRole("button", { name: "Take a picture" }).waitFor();
      await walk.shot(page.locator("form").last());
    },
  },
});

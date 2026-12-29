import { expect } from "vitest";

import {
  askInNewChat,
  catalogRow,
  completedCalls,
  dialogOf,
  firstAccount,
  giveGoogleClient,
  personSignsIn,
  waitingTools,
} from "../support/apps.js";
import { newChat } from "../support/browser-site.js";
import { allowOnce, askForApproval } from "../support/steps.js";
import { account } from "../support/user.js";
import { walkGuide } from "../support/walk.js";

const GUIDE = "connected-apps/connect-google-calendar";

walkGuide(GUIDE, {
  configured: true,
  model: true,
  timeoutMs: 1_800_000,
  steps: {
    "encrypt-your-credentials": async (walk) => {
      const screen = await walk.terminal({ title: "tavi credentials encrypt", args: ["credentials", "encrypt"] });
      // A new data directory is encrypted from the start: the command confirms it (an older one gets its key here).
      expect(screen.join("\n")).toMatch(/created the key|already encrypted/);
    },
    "pick-google": async (walk) => {
      const page = await walk.open("/settings/apps/discover");
      const row = await catalogRow(page, "Google");
      await walk.shot(row);
      await row.click();
      await dialogOf(page).getByText("What it can do").first().waitFor();
    },
    "turn-on-its-calendar": async (walk) => {
      const page = await walk.page();
      const sheet = dialogOf(page);
      await sheet.getByLabel("Let the agent use your calendar").check();
      await sheet.getByLabel("Write to Tavi through it").uncheck();
      await expect(sheet.getByRole("radio", { name: /^Personal/ }).isChecked()).resolves.toBe(true);
      await walk.shot(sheet);
      await sheet.getByRole("button", { name: "Next" }).click();
    },
    "set-up-google": async (walk) => {
      const page = await walk.page();
      const sheet = dialogOf(page);
      // Tall enough for every console step and the box to drop the file on.
      await page.setViewportSize({ width: 1280, height: 1100 });
      await sheet.getByText("Drop the client's JSON file here").waitFor();
      await walk.shot(sheet);
      walk.needsUser("google");
      await giveGoogleClient(sheet);
      await page.setViewportSize({ width: 1280, height: 800 });
      // The account is there from now on, with what the first step turned on.
      expect(firstAccount(walk, "gmail")).toMatchObject({ calendar: true, receives: false });
    },
    "sign-in-to-google": async (walk) => {
      const page = await walk.page();
      await personSignsIn(walk, page, "gmail", "Sign in to Google", GUIDE, `${account("googleEmail")}, ticking every box`);
      const sheet = dialogOf(page);
      await sheet.getByText(/^Connected Google/).waitFor({ timeout: 60_000 });
      await walk.shot(sheet);
      await page.keyboard.press("Escape");
    },
    "ask-about-your-week": async (walk) => {
      const page = await walk.open("/");
      await askInNewChat(walk, page, "What's on my calendar this week?", [/^gmail\..+\.list_events$/]);
    },
    "approve-an-event-it-adds": async (walk) => {
      const page = await walk.page();
      await newChat(page);
      // An event with nobody on it: nothing reaches anyone but the person's own calendar.
      await askForApproval(page, 'Add "Tavi test" to my calendar tomorrow at 9:00 for 15 minutes, with no guests.');
      expect(waitingTools(walk).filter((tool) => /^gmail\..+\.create_event$/.test(tool))).toHaveLength(1);
      const card = page.locator("section.round").last();
      await expect(card.textContent()).resolves.toContain("Nobody is emailed.");
      await walk.shot(card);
      await allowOnce(page);
      expect(completedCalls(walk, /^gmail\..+\.create_event$/)).toBe(1);
    },
  },
});

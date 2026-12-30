import { expect } from "vitest";

import type { Page } from "../../../scripts/docs/browser.mjs";
import { beginChat, chats, send, showChats } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

const NAME = "Weeknight dinners";
const PURPOSE =
  "Help me choose dinners for four on weekdays. Vegetarian, thirty minutes at most, no nuts. Name one dish and say in one sentence why it fits.";
const MESSAGE = "What about tonight?";

const openMenu = async (page: Page): Promise<void> =>
  await page
    .getByRole("list", { name: "My chats" })
    .getByRole("button", { name: `More actions for ${NAME}` })
    .click();

walkGuide("chat/give-a-chat-a-purpose", {
  configured: true,
  model: true,
  steps: {
    "say-what-the-chat-is-for": async (walk) => {
      const page = await walk.open("/");
      await showChats(page);
      await beginChat(page, "New chat with a purpose…");
      const dialog = page.getByRole("dialog", { name: "New chat with a purpose" });
      await dialog.getByLabel("Name", { exact: true }).fill(NAME);
      await dialog.getByRole("button", { name: "Choose an icon" }).click();
      await page.getByRole("button", { name: "Fork and knife" }).click();
      await page.keyboard.press("Escape");
      await dialog.getByLabel("This chat's purpose").fill(PURPOSE);
      await walk.shot();
    },
    "ask-without-explaining": async (walk) => {
      const page = await walk.page();
      await page.getByRole("button", { name: "Start the chat" }).click();
      await send(page, MESSAGE);
      const chat = chats(walk.tavi).find(({ title }) => title === NAME);
      expect(chat, "the chat has the name it was given").toBeDefined();
      expect(walk.tavi("tasks", "instructions", String(chat?.taskId))).toContain("Vegetarian");
      await walk.shot(undefined, { mask: [page.locator(".run .markdown")] });
    },
    "open-the-menu-on-its-row": async (walk) => {
      const page = await walk.page();
      await openMenu(page);
      for (const entry of ["Pin", "Mark as unread", "Archive"]) await page.getByRole("menuitem", { name: entry }).waitFor();
      await walk.shot(undefined, { mask: [page.locator(".run .markdown")] });
    },
    "change-the-purpose-later": async (walk) => {
      const page = await walk.page();
      // The checks after a picture close the menu.
      await openMenu(page);
      await page.getByRole("menuitem", { name: "Settings…" }).click();
      await expect.poll(() => page.getByRole("textbox", { name: "This chat's purpose" }).inputValue()).toBe(PURPOSE);
      await walk.shot(undefined, { mask: [page.locator(".run .markdown")] });
    },
    "arrange-the-list": async (walk) => {
      const page = await walk.page();
      await page.getByRole("button", { name: "What the list shows" }).click();
      await page.getByRole("menuitem", { name: "Archived chats" }).waitFor();
      await page.getByRole("menuitem", { name: "Arrange the list…" }).click();
      await page.getByRole("dialog", { name: "Arrange the list" }).waitFor();
      await walk.shot(undefined, { mask: [page.locator(".run .markdown")] });
    },
  },
});

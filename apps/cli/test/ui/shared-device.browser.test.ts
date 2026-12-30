import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { HOUSEHOLD_PRINCIPAL_ID } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { startUiBridge } from "../../src/server/ui-bridge.js";
import { canvasBrowser, type Page } from "../support/canvas-browser.js";
import { SAM } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";
import { DEVICE, sharedHomeOf } from "../support/shared-home.js";

/**
 * Choosing whose a device is, and looking after what the household knows, in a real browser against a real owner: by thumb on
 * a phone, by keyboard, for an admin and a member, in both themes. Without Chromium or a built canvas every test skips.
 */

const setup = canvasBrowser();
const directories = temporaryDirectories({ prefix: "tavi-ui-shared-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const PHONE = { width: 390, height: 844 };
const axe = (): string =>
  readFileSync(createRequire(join(import.meta.dirname, "../../../ui/package.json")).resolve("axe-core/axe.min.js"), "utf8");

/** What axe finds wrong with the page, in the light and in the dark, and whether anything is wider than the page. */
async function faults(page: Page): Promise<readonly string[]> {
  const found: string[] = [];
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    // A color that still fades from the other theme is neither theme's.
    await page.evaluate("Promise.all(document.getAnimations().map((one) => one.finished.catch(() => undefined)))");
    await page.evaluate(axe());
    const wrong = await page.evaluate<readonly string[]>(
      `axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }).then(({ violations }) =>
        violations.flatMap(({ id, nodes }) => nodes.map(({ html, any }) => id + ": " + html.slice(0, 160) + " " + (any[0]?.message ?? ""))))`,
    );
    found.push(...wrong.map((one) => `${colorScheme} ${one}`));
    if (await page.evaluate<boolean>("document.documentElement.scrollWidth > window.innerWidth")) found.push(`${colorScheme} is too wide`);
  }
  return found;
}

/** A home with accounts and a device in a shared room that was told something and has a to-do, at its page. */
async function home() {
  if (setup.canvas === undefined || setup.chromium === undefined) throw new Error("not set up");
  const { chromium } = setup;
  const directory = directories.create();
  const shared = await sharedHomeOf(directory, running, true);
  // The chat that it spoke in while Tavi was one person's.
  const { taskId: before } = await shared.say("Hello there, how are things?");
  await shared.letIn();
  await shared.ask("people", { action: "set-password", name: "Sam", next: PASSWORD });
  await shared.say("Put milk on the list", ["todos.add", { text: "milk", operationKey: "milk" }]);
  await shared.runtime.memory.remember({
    actor: { principalId: HOUSEHOLD_PRINCIPAL_ID, workspaceId: "default", caller: "test", authority: "operator" },
    scope: { kind: "personal", principalId: HOUSEHOLD_PRINCIPAL_ID },
    kind: "fact",
    body: "The bins go out on Tuesday",
  });
  const bridge = await startUiBridge({ dataDirectory: directory, staticDirectory: setup.canvas });
  running.push(() => bridge.close());
  const open = async (who: string, at: string): Promise<Page> => {
    const context = await chromium.newContext({ locale: "en-US", viewport: PHONE, hasTouch: true });
    context.setDefaultTimeout(15_000);
    running.push(() => context.close());
    const page = await context.newPage();
    await page.goto(`${bridge.origin}${at}`);
    await page.locator('input[name="username"]').fill(who);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.keyboard.press("Enter");
    await page.locator('input[type="password"]').waitFor({ state: "detached" });
    return page;
  };
  return { ...shared, before, open, holder: () => shared.runtime.holders.of(DEVICE) };
}

describe("the list of chats and devices on a phone", () => {
  it("has the whole page, one part of it at a time, and a device's settings over it, for an admin and a member", async ({ skip }) => {
    if (setup.skip !== undefined) skip(setup.skip);
    const { open, typed } = await home();
    await typed("Plan a weekend in Lisbon");
    const list = async (page: Page) => {
      await page.getByRole("button", { name: "Show chats" }).tap();
      await page.locator(".sidebar .session").first().waitFor();
      return page.locator(".sidebar .session-item").filter({ has: page.locator(".session-icon-device") });
    };
    // Not at Home: this home's model is the test's, and setup, which finds none, would open there.
    const admin = await open("Admin", "/chats/mine");
    const device = await list(admin);
    expect(await admin.locator("#main").isVisible()).toBe(false);
    expect(await faults(admin)).toEqual([]);
    const small = await admin.evaluate<readonly string[]>(
      `[...document.querySelectorAll(".sidebar :is(a, button, input)")].flatMap((one) => {
        const { width, height } = one.getBoundingClientRect();
        return one.checkVisibility() && Math.min(width, height) < 44 ? [one.className + ": " + width + " by " + height] : [];
      })`,
    );
    expect(small).toEqual([]);
    await admin.getByRole("group", { name: "Which part of the list" }).getByRole("button", { name: "Devices" }).tap();
    expect(await admin.locator(".sidebar .session-item").count()).toBe(1);
    await device.getByRole("button", { name: /^More actions/ }).tap();
    await admin.getByRole("menuitem", { name: "Settings…" }).tap();
    const settings = admin.locator(".chat-panel");
    await settings.getByText("Purpose").first().waitFor();
    expect(await settings.boundingBox()).toEqual({ x: 0, y: 0, ...PHONE });
    expect(await faults(admin)).toEqual([]);
    await settings.getByRole("button", { name: "Hide this chat's panel" }).tap();
    // Back to the row it was opened from, whose words keep clear of the button.
    await device.locator("button:focus").waitFor();
    const words = await device.locator(".session-words").boundingBox();
    const more = await device.locator("button:focus").boundingBox();
    expect((words?.x ?? 0) + (words?.width ?? 0)).toBeLessThanOrEqual(more?.x ?? 0);
    // The way back of the browser closes it too.
    await admin.keyboard.press("Enter");
    await admin.getByRole("menuitem", { name: "Settings…" }).tap();
    await admin.locator(".chat-panel [role=tab]:focus").waitFor();
    await admin.goBack();
    await settings.waitFor({ state: "detached" });
    expect(await device.isVisible()).toBe(true);

    // A member sees that the household has it, and what it is; what is said to it is not theirs to read.
    const sam = await open("Sam", "/chats/mine");
    const theirs = await list(sam);
    expect(await faults(sam)).toEqual([]);
    await theirs.getByRole("button", { name: /^More actions/ }).tap();
    expect(await sam.getByRole("menuitem", { name: "Settings…" }).count()).toBe(0);
    await sam.getByRole("menuitem", { name: "Properties" }).tap();
    await sam.getByText("Only admins can read what is said to this device.").waitFor();
    expect(await sam.locator("#main").isVisible()).toBe(true);
    expect(await faults(sam)).toEqual([]);
  });
});

describe("a device in a shared room, in a browser", () => {
  it("is given to a person and back, by thumb and by keyboard", async ({ skip }) => {
    if (setup.skip !== undefined) skip(setup.skip);
    const { holder, open } = await home();
    const page = await open("Admin", `/settings/hardware/${DEVICE}`);
    const whose = page.getByRole("combobox", { name: "Whose is it?" });
    await whose.waitFor();
    expect(await whose.textContent()).toContain("Everyone at home");
    await page.getByText("Admins can read what is said to it").waitFor();
    expect(await faults(page)).toEqual([]);
    await whose.tap();
    await page.getByRole("option", { name: "Sam" }).tap();
    await page.getByText("everyone in the room hears it").waitFor();
    await waitFor(() => holder() === SAM);
    await whose.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: "Everyone at home" }).waitFor();
    await page.keyboard.press("Home");
    // The list marks the option a moment after the key.
    await page.locator("[data-highlighted]", { hasText: "Everyone at home" }).waitFor();
    await page.keyboard.press("Enter");
    // What Sam wrote for it would go with that, and only Sam reads it: it is asked first.
    await page.getByText("If they wrote what it is for, that is deleted").waitFor();
    expect(await faults(page)).toEqual([]);
    expect(holder()).toBe(SAM);
    await page.getByRole("button", { name: "Change", exact: true }).focus();
    await page.keyboard.press("Enter");
    await waitFor(() => holder() === HOUSEHOLD_PRINCIPAL_ID);
    await page.getByText("Admins can read what is said to it").waitFor();
  }, 90_000);

  it("says that it became the household's and offers it what was set there, until that is answered", async ({ skip }) => {
    if (setup.skip !== undefined) skip(setup.skip);
    const { before, open, runtime } = await home();
    const { reminders } = runtime.store.asPort().repositories;
    const now = new Date();
    await reminders.create({
      workspaceId: "default",
      principalId: "operator",
      reminderId: "rem-bins",
      text: "Take the bins out",
      when: { kind: "once", at: new Date(now.getTime() + 3_600_000).toISOString() },
      timezone: "Europe/Sofia",
      deliverTo: { kind: "app" },
      createdBy: "agent",
      originTaskId: before,
      operationKey: "bins",
      now: now.toISOString(),
    });
    const page = await open("Admin", `/settings/hardware/${DEVICE}`);
    await page.getByText("Kitchen answers as the household").waitFor();
    await page.getByText("Take the bins out").waitFor();
    expect(await faults(page)).toEqual([]);
    await page.getByRole("button", { name: "Give it to the household" }).tap();
    await page.getByText("Take the bins out").waitFor({ state: "detached" });
    expect((await reminders.get("rem-bins"))?.principalId).toBe(HOUSEHOLD_PRINCIPAL_ID);
    await page.getByRole("button", { name: "Keep it for everyone" }).focus();
    await page.keyboard.press("Enter");
    await page.getByText("Kitchen answers as the household").waitFor({ state: "detached" });
    await waitFor(() => runtime.devices.get(DEVICE)?.belongsTo === HOUSEHOLD_PRINCIPAL_ID);
  }, 90_000);

  it("has what the household knows, and its to-dos, shown to an admin to change and to a member to read", async ({ skip }) => {
    if (setup.skip !== undefined) skip(setup.skip);
    const { open } = await home();
    const views = await Promise.all([open("Admin", "/center/identity"), open("Sam", "/center/identity")]);
    for (const [index, page] of views.entries()) {
      const tab = page.getByRole("tab", { name: "The household’s" });
      await tab.waitFor();
      await page.getByRole("tab", { name: "Mine" }).focus();
      await page.keyboard.press("ArrowRight");
      await page.getByText("The bins go out on Tuesday").waitFor();
      expect(await page.getByRole("button", { name: "Forget" }).count()).toBe(index === 0 ? 1 : 0);
      expect(await faults(page)).toEqual([]);
      await page.goto(new URL("/center/schedule", page.url()).href);
      await page.getByRole("heading", { name: "The household’s reminders" }).waitFor();
      await page.getByRole("checkbox", { name: "milk" }).waitFor();
      expect(await faults(page)).toEqual([]);
    }
    const [, sam] = views;
    await sam?.getByRole("checkbox", { name: "milk" }).tap();
    await sam?.getByText("None. Ask a device in a shared room").waitFor();
  }, 90_000);
});

import { existsSync } from "node:fs";
import { join } from "node:path";

import { TaviError } from "@tavi/contracts";
import { launchChromium } from "@tavi/plugin-browser/chromium";
import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { builtCanvasDirectory } from "../../src/canvas-directory.js";
import { startUiBridge } from "../../src/server/ui-bridge.js";
import { PASSWORD } from "../support/hub-owner.js";
import { twoPeople, WORDS } from "../support/two-people.js";

/**
 * A chat two people share, each at a browser of their own, against a real owner and the real bridge serving the built
 * canvas. Without Chromium, or without a built canvas, it skips. Waits are bounded.
 */

type Chromium = Awaited<ReturnType<typeof launchChromium>>;
type Page = Awaited<ReturnType<Awaited<ReturnType<Chromium["newContext"]>>["newPage"]>>;

let chromium: Chromium | undefined;
let canvas: string | undefined;
let skip: string | undefined;

beforeAll(async () => {
  canvas = builtCanvasDirectory();
  if (canvas === undefined || !existsSync(join(canvas, "index.html"))) {
    skip = "the canvas is not built";
    return;
  }
  try {
    chromium = await launchChromium({ headless: true });
  } catch (error) {
    if (!(error instanceof TaviError) || error.code !== "CAPABILITY_MISSING") throw error;
    skip = error.message;
  }
}, 120_000);

afterAll(async () => {
  await chromium?.close();
});

const directories = temporaryDirectories({ prefix: "tavi-ui-shared-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** A person at a browser of their own, signed in. */
async function at(origin: string, who: string): Promise<Page> {
  if (chromium === undefined) throw new Error("not set up");
  const context = await chromium.newContext({ locale: "en-US", viewport: { width: 1280, height: 860 } });
  context.setDefaultTimeout(20_000);
  running.push(() => context.close());
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator('input[type="password"]').waitFor();
  await page.getByLabel("Name").fill(who);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: `Account: ${who}` }).waitFor();
  return page;
}

describe("a shared chat in two browsers", () => {
  it("is added to, read, talked in and left, and each decides what their own turn asks", async ({ skip: skipTest }) => {
    if (skip !== undefined) skipTest(skip);
    const directory = directories.create();
    await twoPeople(directory, running);
    if (canvas === undefined) throw new Error("no canvas");
    const bridge = await startUiBridge({ dataDirectory: directory, staticDirectory: canvas });
    running.push(() => bridge.close());
    const [admin, sam] = [await at(bridge.origin, "Admin"), await at(bridge.origin, "Sam")];
    const inList = (page: Page) => page.locator(".session").filter({ hasText: `browse ${WORDS.operator}` });
    const write = async (page: Page, text: string): Promise<void> => {
      // The composer, and not a question card's own box above it.
      await page.locator("textarea").last().fill(text);
      await page.keyboard.press("Enter");
    };

    // This home's model is the test's: setup, which finds none, is left for later.
    await admin.getByRole("button", { name: "Do this later" }).click();

    // The chat's own turn is decided first: one that waits for somebody is not shared.
    await inList(admin).click();
    await admin
      .getByRole("button", { name: /^Allow/ })
      .first()
      .click();
    await admin.locator(".round").waitFor({ state: "detached" });
    await admin.getByRole("button", { name: "Share", exact: true }).click();
    await admin.getByRole("dialog").getByLabel("Sam").check();
    await admin.getByText("Sam will see everything already in this chat.").waitFor();
    expect(await inList(sam).count()).toBe(0);
    await admin.getByRole("button", { name: "Share it" }).click();
    await admin.getByText("Shared with Sam. Started by you.").waitFor();

    // It comes to Sam's list by itself, and Sam talks in it.
    await inList(sam).click();
    await sam.getByText("Shared with you. Started by Admin.").waitFor();
    await sam.getByRole("heading", { name: "Shared" }).waitFor();
    await write(sam, "browse together");
    const theirs = admin.locator(".waits-for-them");
    await theirs.getByText("Waiting for Sam").waitFor();
    await admin.locator(".user-message", { hasText: "browse together" }).locator(".message-heading", { hasText: "Sam" }).waitFor();
    expect(await theirs.getByRole("button").count()).toBe(0);
    expect(await admin.getByRole("button", { name: /^Allow/ }).count()).toBe(0);

    // What Admin writes meanwhile waits for Sam's turn, and is Admin's own after it.
    await write(admin, "a question for me");
    await admin.getByText("Queued: sends after Sam's turn.").waitFor();
    await sam
      .getByRole("button", { name: /^Allow/ })
      .first()
      .click();
    await sam.locator(".waits-for-them").getByText("Waiting for Admin").waitFor();
    await admin.getByText("Rome or Paris?").first().waitFor();
    expect(await admin.getByText("Queued: sends after").count()).toBe(0);
    await write(admin, "Rome");
    await sam.locator(".waits-for-them").waitFor({ state: "detached" });

    await sam.getByRole("button", { name: "People in this chat" }).click();
    await sam.getByRole("button", { name: "Leave this chat" }).click();
    await inList(sam).waitFor({ state: "detached" });
    await admin.getByRole("button", { name: "Share", exact: true }).waitFor();
  }, 150_000);
});

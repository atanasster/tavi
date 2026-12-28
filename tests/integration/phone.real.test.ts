import { existsSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Browser, launchBrowser, type Page } from "../../scripts/docs/browser.mjs";
import { cleanUp, cli, openSession, type Session } from "../../scripts/docs/session.mjs";

/**
 * The canvas under a finger: what jsdom cannot say, since it lays nothing out. With the chats open on a phone, every
 * button of the row they share with the chat panel's is the one a tap on it reaches, and the chat's views stay on one
 * row.
 *
 * It drives a real owner and canvas (build first: `pnpm run build`), so it runs only under `pnpm test:real`.
 */

const WIDTHS = [320, 375, 402] as const;

/** Each button of the open chats' head and the panel's own, by class: whether a tap at its middle reaches it. As text, since this file's program has no DOM types. */
const REACHED = `[...document.querySelectorAll(".sidebar-head button, .chat-panel-rail-toggle button")].map((button) => {
  const box = button.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return { name: button.className, reached: hit !== null && button.contains(hit), within: box.left >= 0 && box.right <= innerWidth };
})`;

const ROWS = `new Set([...document.querySelectorAll(".subviews .view")].map((view) => Math.round(view.getBoundingClientRect().top))).size`;

describe.skipIf(!existsSync(cli))("the canvas on a phone", () => {
  let session: Session | undefined;
  let browser: Browser | undefined;

  beforeAll(async () => {
    session = await openSession({ configured: true });
    browser = await launchBrowser();
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await cleanUp();
  }, 60_000);

  for (const locale of ["en", "bg"] as const) {
    it(`keeps every button of the open chats' head in reach (${locale})`, { timeout: 120_000 }, async () => {
      (session as Session).tavi("config", "set", "workspace.locale", locale);
      const { context, page }: { context: { close(): Promise<void> }; page: Page } = await (session as Session).openUi(browser as Browser, {
        width: WIDTHS[0],
        height: 700,
      });
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 700 });
        await page.locator(".sidebar-rail .sidebar-toggle").click();
        await page.locator(".sidebar-head .sidebar-toggle").waitFor();
        const buttons = (await page.evaluate(REACHED)) as readonly { name: string; reached: boolean; within: boolean }[];
        expect(buttons.length, `${width}px`).toBeGreaterThan(2);
        expect(
          buttons.filter((button) => !button.reached || !button.within),
          `${width}px`,
        ).toEqual([]);
        expect(await page.evaluate(ROWS), `${width}px`).toBe(1);
        // The panel opened: what stood beside its button stands there still, and is not under the finger instead.
        const hide = page.locator(".sidebar-head .sidebar-toggle");
        const before = await hide.boundingBox();
        await page.locator(".chat-panel-rail .chat-panel-toggle").click();
        await page.locator(".chat-panel .chat-panel-toggle").waitFor();
        expect(await hide.boundingBox(), `${width}px`).toEqual(before);
        await page.locator(".chat-panel .chat-panel-toggle").click();
        await page.locator(".chat-panel-rail").waitFor();
        await page.locator(".sidebar-head .sidebar-toggle").click();
        await page.locator(".sidebar-rail").waitFor();
      }
      await context.close();
    });
  }
});

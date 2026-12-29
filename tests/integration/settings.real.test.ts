import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Browser, launchBrowser, type Page, root } from "../../scripts/docs/browser.mjs";
import { cleanUp, cli } from "../../scripts/docs/session.mjs";
import { type Home, openHome } from "../support/home.js";

/**
 * Settings walked in a home with people, small devices and a chat app: every page, a device's own page and the forms
 * that open on them, each measured for words that do not fit (apps/ui/scripts/overflow-probe.js) and for fields whose
 * label and control are not together (apps/ui/scripts/align-probe.js) and, on a touch screen, controls that a thumb
 * could miss (apps/ui/scripts/touch-probe.js), on a phone, a tablet and a desktop, in English and in Bulgarian.
 *
 * It drives a real owner and canvas (build first: `pnpm run build`), so it runs only under `pnpm test:real`. Each
 * screen leaves its picture in plans/qa/settings. A select's own choice may take two lines: that is its design.
 */

interface Finding {
  readonly kind: string;
  readonly text: string;
  readonly selector: string;
  readonly detail: string;
}

const probe = (name: string): string => readFileSync(join(root, `apps/ui/scripts/${name}-probe.js`), "utf8");
const PICTURES = join(root, "plans/qa/settings");
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
/** The widths each language is walked at. Bulgarian's words are longer: the narrowest and the widest are where it shows. */
const WALKS = { en: [PHONE, { width: 820, height: 1180 }, DESKTOP], bg: [PHONE, DESKTOP] } as const;

/** Opens every part of a page that is folded; as text, since this file's program has no DOM types. */
const unfold = async (page: Page): Promise<void> =>
  await page.evaluate('for (const one of document.querySelectorAll(".settings details")) one.open = true;');

/** Each screen: its address, and what is pressed on it before it is measured. */
const SCREENS: readonly { readonly at: string; readonly open?: (page: Page) => Promise<void> }[] = [
  { at: "" },
  { at: "", open: async (page) => await page.locator('input[type="search"]').first().fill("telegram") },
  { at: "account" },
  { at: "account", open: async (page) => await page.locator('[aria-haspopup="dialog"]').first().click() },
  { at: "memory" },
  { at: "permissions" },
  { at: "permissions", open: unfold },
  { at: "people" },
  {
    at: "people",
    open: async (page) => await page.getByRole("button", { name: /Someone who only writes|Някой, който само пише/u }).click(),
  },
  { at: "people/leo" },
  { at: "people/operator" },
  { at: "access" },
  { at: "models" },
  { at: "instructions" },
  { at: "abilities" },
  { at: "abilities/web-search" },
  { at: "abilities/browser" },
  { at: "abilities/flights" },
  { at: "abilities/prices" },
  { at: "abilities/video" },
  { at: "abilities/ideas" },
  { at: "advanced" },
  { at: "advanced/plugins" },
  { at: "advanced/keys" },
  { at: "apps" },
  { at: "apps/discover" },
  { at: "apps/discover", open: async (page) => await page.locator(".apps-catalog button", { hasText: "Todoist" }).click() },
  { at: "apps/incoming" },
  { at: "apps/telegram" },
  { at: "apps/telegram", open: unfold },
  { at: "hardware" },
  { at: "hardware", open: async (page) => await page.locator('.setting-row [aria-haspopup="dialog"]').first().click() },
  { at: "hardware/kitchen" },
  { at: "hardware/mini-tavi" },
  ...["screen", "voice", "who", "rules", "settings", "about"].map((part) => ({ at: `hardware/mini-tavi/${part}` })),
  ...["who", "rules"].map((part) => ({
    at: `hardware/mini-tavi/${part}`,
    open: async (page: Page) => await page.locator('.setting-row [aria-haspopup="dialog"]').last().click(),
  })),
];

async function quiet(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(250);
}

describe.skipIf(!existsSync(cli))("Settings, in a home", () => {
  let home: Home | undefined;
  let browser: Browser | undefined;

  beforeAll(async () => {
    // Each kept as it comes, and both waited for, so that one is closed when the other fails.
    const started = await Promise.allSettled([
      openHome().then((one) => {
        home = one;
      }),
      launchBrowser().then((one) => {
        browser = one;
      }),
    ]);
    for (const one of started) if (one.status === "rejected") throw one.reason;
  }, 180_000);

  afterAll(async () => {
    await browser?.close();
    await home?.close();
    await cleanUp();
  }, 60_000);

  /** Walks every screen at one width, and says what is wrong on each. */
  async function walk(
    locale: keyof typeof WALKS,
    size: { readonly width: number; readonly height: number },
    probes: readonly string[],
    touch = false,
  ): Promise<string[]> {
    // Each walk through a link of its own: a link signs in one tab.
    const { context, page, link } = await (home as Home).openUi(browser as Browser, size, 1, touch);
    page.setDefaultTimeout(10_000);
    const { origin } = new URL(link);
    const wrong: string[] = [];
    for (const [index, { at, open }] of SCREENS.entries()) {
      const screen = `${touch ? "touch" : locale}-${String(size.width)}-${String(index)}-${at === "" ? "overview" : at.replaceAll("/", "-")}`;
      const picture = async (): Promise<unknown> => await page.screenshot({ path: join(PICTURES, `${screen}.png`), fullPage: true });
      await page.goto(`${origin}/settings/${at}`);
      await quiet(page);
      try {
        // The page itself, never the sign-in in its place: that one has nothing wrong to find.
        await page.locator(`html[lang="${locale}"] section.settings h1`).first().waitFor();
        await open?.(page);
      } catch (error) {
        await picture();
        wrong.push(`${screen}: did not open (${String(error).split("\n")[0] ?? ""})`);
        continue;
      }
      if (open !== undefined) await quiet(page);
      const found = [...(await Promise.all(probes.map(async (name) => (await page.evaluate(probe(name))) as Finding[]))).flat()].filter(
        ({ kind, selector }) => !(kind === "wrapped" && selector.includes("select-trigger")),
      );
      await picture();
      wrong.push(...found.map(({ kind, text, selector, detail }) => `${screen}: ${kind} "${text}" ${selector} (${detail})`));
    }
    await context.close();
    return wrong;
  }

  it("gives a thumb room on each control of a row, and of a dialog", { timeout: 180_000 }, async () => {
    mkdirSync(PICTURES, { recursive: true });
    expect(await walk("en", PHONE, ["touch"], true)).toEqual([]);
  });

  // In this order: the second turns the home's language.
  it.each(["en", "bg"] as const)(
    "lays every page out with its words in their boxes and its controls with their labels (%s)",
    { timeout: 180_000 },
    async (locale) => {
      mkdirSync(PICTURES, { recursive: true });
      (home as Home).tavi("config", "set", "workspace.locale", locale);
      // Side by side, since they only look.
      const wrong = await Promise.all(WALKS[locale].map(async (size) => await walk(locale, size, ["overflow", "align"])));
      expect(wrong.flat()).toEqual([]);
    },
  );
});

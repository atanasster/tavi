import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Browser, launchBrowser, type Page, root } from "../../scripts/docs/browser.mjs";
import { cleanUp, cli } from "../../scripts/docs/session.mjs";
import { axe } from "../support/axe.js";
import { type Home, openHome } from "../support/home.js";

/**
 * Settings walked in a home with people, small devices and a chat app: every page, a device's own page and the forms
 * that open on them, each measured for words that do not fit (apps/ui/scripts/overflow-probe.js) and for fields whose
 * label and control are not together (apps/ui/scripts/align-probe.js) and, on a touch screen, controls that a thumb
 * could miss (apps/ui/scripts/touch-probe.js), on a phone, a tablet and a desktop, in English and in Bulgarian. Each
 * is read for words of Tavi's inside (apps/ui/scripts/words-probe.js), scanned by axe in the light and the dark theme,
 * and gone through by keyboard alone; what a screen reader would hear of it is left beside its picture.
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
const WALKS = { en: [PHONE, { width: 820, height: 1180 }, DESKTOP], bg: [PHONE, { width: 768, height: 1024 }, DESKTOP] } as const;

/** Opens every part of a page that is folded; as text, since this file's program has no DOM types. */
const unfold = async (page: Page): Promise<void> =>
  await page.evaluate('for (const one of document.querySelectorAll(".settings details")) one.open = true;');

/** How long a page may be on a desktop as it opens: about two windows. A list, folded out or not, is as long as what it holds. */
const LONGEST = 2_000;
const LISTS = new Set(["apps/discover"]);

/** What of a page does not fit a desktop: a page too long to look over, or a list of pages that has to be scrolled. */
async function tooLong(page: Page): Promise<string[]> {
  const [long, nav] = (await page.evaluate(`(() => {
    let long = 0;
    for (let one = document.querySelector(".settings"); one !== null; one = one.parentElement) long = Math.max(long, one.scrollHeight);
    if (document.querySelector(".settings details[open]") !== null) long = 0;
    const nav = document.querySelector(".settings-nav");
    const over = [nav, ...nav.querySelectorAll("*")].filter((one) => getComputedStyle(one).overflowY === "auto");
    return [long, Math.max(0, ...over.map((one) => one.scrollHeight - one.clientHeight))];
  })()`)) as [number, number];
  const list = LISTS.has(new URL(page.url()).pathname.replace("/settings/", ""));
  return [
    ...(long > LONGEST && !list ? [`the page is ${String(long)} px long`] : []),
    ...(nav > 0 ? [`the list of pages is ${String(nav)} px too long for the window`] : []),
  ];
}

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
  { at: "models", open: async (page) => await page.getByRole("button", { name: /^(Add connection|Добави връзка)$/u }).click() },
  {
    at: "models",
    open: async (page) => {
      await page.getByRole("button", { name: /^(Add connection|Добави връзка)$/u }).click();
      // The last of the providers: a server of your own, whose form has every field.
      await page.locator("dialog .provider-tile").last().click();
      await page.locator("dialog details").evaluateAll("(all) => all.forEach((one) => (one.open = true))");
    },
  },
  {
    at: "models",
    open: async (page) =>
      await page
        .getByRole("button", { name: /^(Change|Промени)/u })
        .first()
        .click(),
  },
  { at: "models/openrouter" },
  {
    at: "models/openrouter",
    open: async (page) =>
      await page
        .getByRole("button", { name: /^(Add key|Добави ключ)/u })
        .first()
        .click(),
  },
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
  { at: "advanced/keys", open: async (page) => await page.locator('.settings [aria-haspopup="dialog"]').last().click() },
  { at: "apps" },
  { at: "apps/discover" },
  { at: "apps/discover", open: async (page) => await page.locator(".apps-catalog button", { hasText: "Todoist" }).click() },
  { at: "apps/incoming" },
  { at: "apps/telegram" },
  { at: "apps/telegram", open: unfold },
  { at: "apps/telegram/rooms" },
  { at: "apps/telegram/rooms", open: unfold },
  { at: "apps/telegram/rooms", open: async (page) => await page.locator('.settings [aria-haspopup="dialog"]').last().click() },
  { at: "apps/mcp.notes" },
  { at: "apps/mcp.notes", open: unfold },
  {
    at: "apps/mcp.notes",
    open: async (page) => {
      await page.locator('.setting-row [aria-haspopup="dialog"]').first().click();
      await page.locator("dialog .mcp-tools").waitFor();
    },
  },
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

/** What a member's Settings has. */
const MEMBERS: typeof SCREENS = [{ at: "account" }, { at: "memory" }, { at: "permissions" }, { at: "permissions", open: unfold }];

interface Walk {
  readonly locale: keyof typeof WALKS;
  readonly size: { readonly width: number; readonly height: number };
  readonly touch?: boolean;
  /** What its pictures' names begin with. */
  readonly name?: string;
}

/**
 * Tab from the top of a page, or of the dialog open over it, to the end of it: what it should reach and does not, a
 * control that does not show it has the focus or stands under something else, and a dialog that lets the focus out,
 * keeps it, or does not close with Escape.
 */
async function byKeyboard(page: Page): Promise<string[]> {
  const wrong: string[] = [];
  const state = async (): Promise<{ readonly dialog: boolean; readonly inside: boolean; readonly waiting: readonly string[] }> =>
    (await page.evaluate(`(() => {
      const dialog = document.querySelector("dialog[open]");
      const root = dialog ?? document;
      const name = (one) => one.tagName.toLowerCase() + " " + (one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 60);
      const waiting = [...root.querySelectorAll("a[href], button, input, textarea, select, summary, [tabindex]")].filter(
        (one) =>
          one.tabIndex >= 0 && !one.disabled && one.closest("[inert], [aria-hidden=true]") === null && one.checkVisibility({ visibilityProperty: true }) &&
          // Of radios, one is a stop: the chosen one, or any where none is.
          !(one.type === "radio" && !one.checked) && one.dataset.reached === undefined,
      );
      return { dialog: dialog !== null, inside: root.contains(document.activeElement), waiting: waiting.map(name) };
    })()`)) as { dialog: boolean; inside: boolean; waiting: string[] };
  const { dialog, inside } = await state();
  // Rows may still come while it tabs, so the stops are counted again at each press.
  const stops = async (): Promise<number> =>
    (await state()).waiting.length + ((await page.evaluate("document.querySelectorAll('[data-reached]').length")) as number);
  if (dialog && !inside) wrong.push("the dialog opened without the focus in it");
  if (!dialog) await page.evaluate("document.activeElement?.blur()");
  for (let press = 0; press <= (await stops()) + 5; press += 1) {
    const at = (await page.evaluate(`(() => {
      const one = document.activeElement;
      if (one === null || one === document.body) return null;
      if (one.dataset.reached !== undefined) return { again: true };
      one.dataset.reached = "";
      const shows = (each) => {
        if (each === null) return false;
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(each);
        return (outlineStyle !== "none" && parseFloat(outlineWidth) > 0) || boxShadow !== "none";
      };
      const box = one.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const words = one.tagName.toLowerCase() + " " + (one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 60);
      return {
        words,
        unseen: !shows(one) && !shows(one.parentElement) && !shows(one.nextElementSibling),
        covered: box.width > 1 && (hit === null || !(one.contains(hit) || hit.contains(one) || one.closest("label")?.contains(hit) === true)),
      };
    })()`)) as { again?: boolean; words?: string; unseen?: boolean; covered?: boolean } | null;
    // The dialog was opened with the pointer, after which its first control need not be drawn as focused.
    if (at?.unseen === true && !(dialog && press === 0)) wrong.push(`"${at.words ?? ""}" does not show that it has the focus`);
    if (at?.covered === true) wrong.push(`"${at.words ?? ""}" is out of sight, or under something, when it has the focus`);
    if (dialog && at !== null && !(await state()).inside) wrong.push("Tab left the dialog");
    await page.keyboard.press("Tab");
  }
  const left = (await state()).waiting;
  if (left.length > 0) wrong.push(`Tab never reached ${left.join(", ")}`);
  if (dialog) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const back = (await page.evaluate(
      `document.querySelector("dialog[open]") !== null ? "open" : document.activeElement === document.body ? "lost" : "back"`,
    )) as string;
    if (back === "open") wrong.push("Escape did not close the dialog");
    if (back === "lost") wrong.push("closing the dialog did not give the focus back");
  }
  return wrong;
}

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

  /** Opens every screen at one width, and says what `look` finds wrong on each. */
  async function visit(
    { locale, size, touch = false, name = locale }: Walk,
    look: (page: Page, screen: string) => Promise<readonly string[]>,
  ): Promise<string[]> {
    // Each walk through a link of its own: a link signs in one tab.
    const { context, page, link } = await (home as Home).openUi(browser as Browser, size, 1, touch);
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(30_000);
    const { origin } = new URL(link);
    const wrong: string[] = [];
    for (const [index, { at, open }] of SCREENS.entries()) {
      const screen = `${name}-${String(size.width)}-${String(index)}-${at === "" ? "overview" : at.replaceAll("/", "-")}`;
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
      const found = await look(page, screen);
      await picture();
      wrong.push(...found.map((one) => `${screen}: ${one}`));
    }
    await context.close();
    return wrong;
  }

  const probed =
    (...names: readonly string[]) =>
    async (page: Page): Promise<string[]> =>
      [...(await Promise.all(names.map(async (name) => (await page.evaluate(probe(name))) as Finding[]))).flat()]
        .filter(({ kind, selector }) => !(kind === "wrapped" && selector.includes("select-trigger")))
        .map(({ kind, text, selector, detail }) => `${kind} "${text}" ${selector} (${detail})`);

  /** Maya's own Settings, in a browser where she joined by her link: what she is shown is read as everybody's is. */
  it("is a member's to read and use as well, with nothing of the rest", { timeout: 180_000 }, async () => {
    mkdirSync(PICTURES, { recursive: true });
    const { context: first, link } = await (home as Home).openUi(browser as Browser, PHONE, 1, true);
    await first.close();
    const { origin } = new URL(link);
    const context = await (browser as Browser).newContext({ viewport: PHONE, hasTouch: true, isMobile: true, locale: "en-GB" });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(`${origin}/${(home as Home).invite}`);
    await page.locator('input[name="new-password"]').fill("a-password-for-this-walk");
    await page.keyboard.press("Enter");
    await page.locator("textarea").first().waitFor();
    const wrong: string[] = [];
    for (const [index, { at, open }] of MEMBERS.entries()) {
      await page.goto(`${origin}/settings/${at}`);
      await quiet(page);
      await page.locator("section.settings h1").first().waitFor();
      await open?.(page);
      const found = [...(await probed("overflow", "align", "words", "touch")(page)), ...(await axe(page))];
      const commands = (await page.evaluate(
        "/\\btavi [a-z]+ [a-z-]+/.exec(document.querySelector('.settings').textContent)?.[0] ?? null",
      )) as string | null;
      if (commands !== null) found.push(`a member is shown "${commands}"`);
      await page.screenshot({ path: join(PICTURES, `member-${String(index)}-${at}.png`), fullPage: true });
      wrong.push(...found.map((one) => `member ${at}: ${one}`));
    }
    // The household's pages are not a member's: their own opens in place of one.
    await page.goto(`${origin}/settings/people`);
    await page.locator("section.settings h1", { hasText: "Account" }).waitFor();
    await context.close();
    expect(wrong).toEqual([]);
  });

  it("gives a thumb room on each control of a row, and of a dialog", { timeout: 180_000 }, async () => {
    mkdirSync(PICTURES, { recursive: true });
    expect(await visit({ locale: "en", size: PHONE, touch: true, name: "touch" }, probed("touch"))).toEqual([]);
  });

  it("can be read by everybody: names, roles and contrast, in the light and the dark theme, on a page of a length to look over", {
    timeout: 300_000,
  }, async () => {
    mkdirSync(PICTURES, { recursive: true });
    const wrong = await visit({ locale: "en", size: DESKTOP, name: "axe" }, async (page, screen) => {
      writeFileSync(join(PICTURES, `${screen}.txt`), await page.locator("body").ariaSnapshot());
      const light = await axe(page);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForTimeout(600);
      const dark = await axe(page, ["color-contrast"]);
      return [...light, ...dark.map((one) => `dark theme: ${one}`), ...(await tooLong(page))];
    });
    expect(wrong).toEqual([]);
  });

  it("can be used by keyboard alone: each control is reached, seen and left, and Escape goes back", { timeout: 300_000 }, async () => {
    mkdirSync(PICTURES, { recursive: true });
    expect(await visit({ locale: "en", size: DESKTOP, name: "keys" }, byKeyboard)).toEqual([]);
  });

  // In this order: the second turns the home's language.
  it.each(["en", "bg"] as const)(
    "lays every page out with its words in their boxes and its controls with their labels (%s)",
    { timeout: 180_000 },
    async (locale) => {
      mkdirSync(PICTURES, { recursive: true });
      (home as Home).tavi("config", "set", "workspace.locale", locale);
      // Side by side, since they only look.
      const wrong = await Promise.all(
        WALKS[locale].map(async (size) => await visit({ locale, size }, probed("overflow", "align", "words"))),
      );
      expect(wrong.flat()).toEqual([]);
    },
  );
});

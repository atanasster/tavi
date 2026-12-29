import type { ModelPort } from "@tavi/contracts";
import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { startUiBridge, type UiBridge, type UiBridgeOptions } from "../../src/server/ui-bridge.js";
import { canvasBrowser, type Context, type Page } from "../support/canvas-browser.js";
import { householdOf, withSam } from "../support/household.js";
import { hubOwner, PASSWORD, type HubOwner } from "../support/hub-owner.js";

/**
 * Signing in, seeing one's devices and signing out in a real browser, against a real owner and the real bridge
 * serving the built canvas. Without Chromium, or without a built canvas, every test skips. Waits are bounded.
 */

/** A second computer reaches this one by its name on the home network. */
const setup = canvasBrowser(["--host-resolver-rules=MAP study.local 127.0.0.1"]);

const directories = temporaryDirectories({ prefix: "tavi-ui-accounts-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** An owner and the bridge at its page, with the hub on unless told not to. */
async function household(on = true): Promise<{ readonly owner: HubOwner; readonly bridge: UiBridge }> {
  const directory = directories.create();
  const owner = await hubOwner(directory, running);
  if (on) await owner.setPassword(PASSWORD);
  if (setup.canvas === undefined) throw new Error("no canvas");
  const bridge = await startUiBridge({ dataDirectory: directory, staticDirectory: setup.canvas });
  running.push(() => bridge.close());
  return { owner, bridge };
}

/** A browser of its own: its cookies and storage are no other's. */
async function browser(locale = "en-US"): Promise<Context> {
  if (setup.chromium === undefined) throw new Error("not set up");
  const context = await setup.chromium.newContext({ locale });
  context.setDefaultTimeout(15_000);
  running.push(() => context.close());
  return context;
}

const heading = async (page: Page, text: string): Promise<void> => {
  await page.getByRole("heading", { level: 1, name: text }).waitFor();
};

async function signIn(page: Page, who = "Admin"): Promise<void> {
  await page.locator('input[type="password"]').waitFor();
  // Where the browser knows the name it is picked already, and the field only holds it for a password manager.
  const name = page.locator('input[name="username"]:not([readonly])');
  if ((await name.count()) > 0) await name.fill(who);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: `Account: ${who}` }).waitFor();
}

const greeting: ModelPort = {
  stream: async ({ attemptId }) => ({ status: "completed", attemptId, text: "hello from the model", toolCalls: [], usage: {} }),
};

/** The bridge at the page of a home Sam lives in, as an admin or a member. */
async function homeOfTwo(role: "admin" | "member", options: Partial<UiBridgeOptions> = {}): Promise<UiBridge> {
  const directory = directories.create();
  const { join: joinHome } = await householdOf(directory, running, {
    prepare: async (people) => await withSam(people, role),
    overrides: { modelOverride: greeting },
  });
  await joinHome("Sam");
  if (setup.canvas === undefined) throw new Error("no canvas");
  const bridge = await startUiBridge({ dataDirectory: directory, staticDirectory: setup.canvas, ...options });
  running.push(() => bridge.close());
  return bridge;
}

/** Every request of the page's the owner would not run for its person, as it answered. */
function refusals(page: Page): readonly string[] {
  const refused: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      if (String(payload).includes('"NOT_AUTHORIZED"')) refused.push(String(payload));
    }),
  );
  return refused;
}

describe("signing in to the web UI in a browser", () => {
  it("can be installed as an app, signed in or not", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { bridge } = await household();
    const context = await browser();
    const page = await context.newPage();
    // This computer's own address stands in for an https one: a browser trusts both.
    await page.goto(bridge.origin);
    const devtools = await context.newCDPSession(page);
    const offered = async (): Promise<void> => {
      const manifest = await devtools.send("Page.getAppManifest");
      expect(manifest.errors).toEqual([]);
      expect(manifest.url).toBe(`${bridge.origin}/manifest.webmanifest`);
      const { icons, ...said } = JSON.parse(manifest.data ?? "") as { readonly icons: readonly { src: string; type: string }[] };
      expect(said).toMatchObject({ name: "Tavi", start_url: "/", display: "standalone" });
      expect(icons.length).toBeGreaterThan(0);
      for (const { src, type } of [...icons, { src: "/apple-touch-icon.png", type: "image/png" }]) {
        const icon = await context.request.get(`${bridge.origin}${src}`);
        expect([src, icon.status(), icon.headers()["content-type"]]).toEqual([src, 200, type]);
      }
    };
    await offered();
    await signIn(page);
    await offered();
  }, 60_000);

  it("shows an admin where Tavi opens from, and closes the home network once they say so", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { owner, bridge } = await household();
    const page = await (await browser()).newPage();
    await page.goto(`${bridge.origin}/settings/access`);
    await signIn(page);
    await heading(page, "Access");
    await page.getByRole("switch", { name: "Tailscale" }).waitFor();
    await page.getByRole("switch", { name: "Home network" }).click();
    await page.getByRole("button", { name: "Turn off" }).click();
    // Signed out with everybody else: what this computer's own page says while nobody signs in.
    await page.getByRole("button", { name: "Account: Admin" }).waitFor({ state: "detached" });
    expect((await owner.terminal.request("hub", { action: "status" }, "after")).result).toMatchObject({ mode: "solo" });
  }, 60_000);

  it("signs another device in with the code it shows, once that is allowed on the first", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { bridge } = await household();
    const laptop = await (await browser()).newPage();
    await laptop.goto(bridge.origin);
    await signIn(laptop);
    await laptop.getByRole("button", { name: "Account: Admin" }).click();
    await laptop.getByRole("menuitem", { name: "Sign in on another device" }).click();
    const code = (await laptop.locator("[data-pairing-code]").textContent()) ?? "";

    const phone = await (await browser()).newPage();
    await phone.setViewportSize({ width: 390, height: 800 });
    // As the QR code is read: the code fills the form, and nothing is sent before a press.
    await phone.goto(`${bridge.origin}/#code=${code.replace("-", "")}`);
    await heading(phone, "Sign in with a code");
    expect(phone.url()).toBe(`${bridge.origin}/`);
    expect(await phone.locator('input[name="code"]').inputValue()).toBe(code);
    await phone.getByRole("button", { name: "Go on" }).click();
    await heading(phone, "Now allow it on the other device");
    await laptop.getByRole("button", { name: "Not mine" }).waitFor();
    await laptop.getByRole("button", { name: "Allow" }).click();
    await phone.getByRole("button", { name: "Account: Admin" }).waitFor();
    await laptop.getByText("is signed in.").waitFor();
  }, 60_000);

  it("asks for a name and a password, opens another tab without asking, and signs a device out from another", async ({
    skip: skipTest,
  }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { bridge } = await household();
    const phone = await browser();
    const page = await phone.newPage();
    await page.goto(bridge.origin);
    await heading(page, "Sign in");
    await page.getByLabel("Name").fill("Admin");
    await page.locator('input[type="password"]').fill("not the password");
    await page.keyboard.press("Enter");
    await page.getByRole("alert").waitFor();
    // One wrong try holds the next back for a second.
    await delay(1_100);
    await signIn(page);

    const tab = await phone.newPage();
    await tab.goto(bridge.origin);
    await tab.getByRole("button", { name: "Account: Admin" }).waitFor();

    const laptop = await (await browser()).newPage();
    await laptop.goto(bridge.origin);
    await signIn(laptop);
    await laptop.getByRole("button", { name: "Account: Admin" }).click();
    await laptop.getByRole("menuitem", { name: "My devices" }).click();
    await heading(laptop, "My devices");
    const others = laptop.locator(".setting-row").filter({ hasText: "Last used" });
    await others.getByRole("button", { name: /^Sign out / }).click();
    // Both tabs of the device signed out leave for the sign-in page, which knows the name.
    for (const left of [page, tab]) await heading(left, "Who's here?");
    await others.waitFor({ state: "detached" });
    await signIn(page);
  }, 90_000);

  it("signs out from the account menu, and keeps nothing of the person's but the name", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { bridge } = await household();
    const page = await (await browser()).newPage();
    await page.goto(bridge.origin);
    await signIn(page);
    await page.getByRole("button", { name: "Account: Admin" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await heading(page, "Who's here?");
    const kept = await page.evaluate(() => [...Object.keys(sessionStorage), ...Object.keys(localStorage)].sort());
    expect(kept.filter((key) => key !== "tavi.locale")).toEqual(["tavi.people.last", "tavi.people.names"]);
    await page.reload();
    await heading(page, "Who's here?");
    // On a phone, with a tile and the hidden name under it, nothing is wider than the screen.
    await page.setViewportSize({ width: 375, height: 740 });
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
  }, 90_000);

  it("leaves for the sign-in page once the hub is off, and says a used link was used in the browser's language", async ({
    skip: skipTest,
  }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { owner, bridge } = await household();
    const page = await (await browser("bg-BG")).newPage();
    const link = bridge.mintLink();
    await page.goto(link);
    await page.locator(".canvas").waitFor();
    const other = await (await browser("bg-BG")).newPage();
    await other.goto(link);
    await heading(other, "Вход");
    await other.getByText("Този линк вече е използван").waitFor();
    await other.getByLabel("Име").fill("Admin");
    await other.locator('input[type="password"]').fill(PASSWORD);
    await other.keyboard.press("Enter");
    await other.locator(".account-button").waitFor();
    expect((await owner.terminal.request("hub", { action: "off" }, "hub-off")).ok).toBe(true);
    await other.locator(".account-button").waitFor({ state: "detached" });
    // The page opened from the terminal's link is not a sign-in: it stays.
    await page.locator(".canvas").waitFor();
  }, 90_000);

  it("makes the household's first account on a page from a terminal link, and asks nobody signed in", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { bridge } = await household(false);
    const page = await (await browser()).newPage();
    await page.goto(bridge.mintLink());
    await page.locator(".canvas").waitFor();
    await page.goto(`${bridge.origin}/welcome/who`);
    await heading(page, "Who will use Tavi here?");
    await page.getByRole("button", { name: /^My household/ }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    await heading(page, "Create your account");
    await page.getByLabel("Your name").fill("Ana");
    await page.getByLabel("Name this home").fill("The Hill");
    await page.locator('input[name="new-password"]').fill(PASSWORD);
    await page.setViewportSize({ width: 375, height: 740 });
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    await page.keyboard.press("Enter");
    await heading(page, "Your household can reach Tavi");
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.getByRole("button", { name: "Continue" }).click();
    // Loaded again, the page is the main admin's, with an account.
    await page.getByRole("button", { name: "Account: Ana" }).waitFor();
    // Another browser signs in with it, and is not asked who uses Tavi.
    const other = await (await browser()).newPage();
    await other.goto(`${bridge.origin}/welcome/who`);
    await other.getByText("The Hill").waitFor();
    await other.getByLabel("Name").fill("Ana");
    await other.locator('input[type="password"]').fill(PASSWORD);
    await other.keyboard.press("Enter");
    await other.getByRole("button", { name: "Account: Ana" }).waitFor();
    await other.waitForURL(/\/welcome\/(?!who)/u);
  }, 90_000);

  it("gives a member their chats and their own pages, and asks the owner nothing it refuses them", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const bridge = await homeOfTwo("member");
    const page = await (await browser()).newPage();
    const refused = refusals(page);
    await page.goto(bridge.origin);
    await signIn(page, "Sam");
    const prompt = page.locator("textarea").first();
    await prompt.fill("hello");
    await prompt.press("Enter");
    await page.getByText("hello from the model").first().waitFor();
    expect(await page.getByRole("button", { name: "Ideas" }).count()).toBe(0);
    for (const section of ["activity", "approvals", "schedule", "heartbeat", "identity", "browser"]) {
      await page.goto(`${bridge.origin}/center/${section}`);
      await page.locator(".center-section").first().waitFor();
      await page.waitForLoadState("networkidle");
    }
    // An address that names a page of the household's opens the member's own.
    for (const [view, title] of [
      ["models", "My account"],
      ["credentials", "My account"],
      ["permissions", "Permissions"],
    ] as const) {
      await page.goto(`${bridge.origin}/settings/${view}`);
      await heading(page, title);
      expect(await page.locator(".settings-nav .center-nav-item").allInnerTexts()).toEqual([
        "My account",
        "My devices",
        "Permissions",
        "Memory",
      ]);
      await page.waitForLoadState("networkidle");
    }
    await page.goto(`${bridge.origin}/welcome`);
    await page.getByRole("button", { name: "Account: Sam" }).waitFor();
    await delay(500);
    expect(refused).toEqual([]);
  }, 120_000);

  it("lets an admin invite somebody, who joins from the link and is chatting at once", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const bridge = await homeOfTwo("admin");
    const admin = await (await browser()).newPage();
    const refused = refusals(admin);
    await admin.goto(bridge.origin);
    await signIn(admin, "Sam");
    await admin.goto(`${bridge.origin}/settings/household`);
    await heading(admin, "People");
    await admin.getByRole("button", { name: "Invite someone" }).click();
    await admin.getByLabel("Their name").fill("Nana");
    await admin.keyboard.press("Enter");
    const link = (await admin.locator(".link-shown").textContent()) ?? "";
    expect(link).toContain("/#join=");
    await admin.setViewportSize({ width: 375, height: 740 });
    expect(await admin.evaluate("document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth")).toBe(true);

    const phone = await (await browser()).newPage();
    await phone.setViewportSize({ width: 375, height: 740 });
    await phone.goto(`${bridge.origin}/${link.slice(link.indexOf("#"))}`);
    await phone.getByText("Sam invited you").waitFor();
    // The token is in no address a history keeps.
    expect(phone.url()).toBe(`${bridge.origin}/`);
    expect(await phone.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    await phone.locator('input[name="new-password"]').fill(PASSWORD);
    await phone.keyboard.press("Enter");
    const prompt = phone.locator("textarea").first();
    await prompt.fill("hello");
    await prompt.press("Enter");
    await phone.getByText("hello from the model").first().waitFor();

    const second = await (await browser()).newPage();
    await second.goto(`${bridge.origin}/${link.slice(link.indexOf("#"))}`);
    await second.getByRole("alert").filter({ hasText: "already used" }).waitFor();
    await second.getByRole("button", { name: "I have an account: sign in" }).click();
    await heading(second, "Sign in");
    expect(refused).toEqual([]);
  }, 120_000);

  it("makes an invite on a page of plain http, its parts on one edge, and copies its link", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const bridge = await homeOfTwo("admin", { network: { addresses: [], names: ["study.local"], urls: [] } });
    const page = await (await browser()).newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`http://study.local:${String(bridge.port)}`);
    await signIn(page, "Sam");
    await page.goto(`http://study.local:${String(bridge.port)}/settings/household`);
    await heading(page, "People");
    const box = async (selector: string) => {
      const found = await page.locator(selector).first().boundingBox();
      if (found === null) throw new Error(`nothing drawn at ${selector}`);
      return { left: Math.round(found.x), right: Math.round(found.x + found.width) };
    };
    // Every part of the page starts and ends with the list of people.
    expect(await box(".household-about")).toEqual(await box(".settings > .rows"));

    await page.getByRole("button", { name: "Invite someone" }).click();
    expect(await box("dialog .select-trigger")).toEqual(await box('dialog input[name="person"]'));
    expect(await box("dialog .actions")).toEqual(await box("dialog .modal-body"));
    await page.getByLabel("Their name").fill("Nana");
    await page.keyboard.press("Enter");
    // No clipboard is given to a page of plain http: the browser's older copy is what works there.
    expect(await page.evaluate("navigator.clipboard === undefined")).toBe(true);
    await page.getByRole("button", { name: "Copy link" }).click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
  }, 120_000);

  it("takes somebody at another computer from its name on the home network to a chat, with no terminal", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const bridge = await homeOfTwo("member", { network: { addresses: [], names: ["study.local"], urls: [] } });
    const page = await (await browser()).newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://study.local:${String(bridge.port)}`);
    // Plain http at a name of the network: what a browser keeps for secure pages is missing here.
    expect(await page.evaluate("window.isSecureContext")).toBe(false);
    await signIn(page, "Sam");
    await page.getByRole("textbox", { name: /message/i }).fill("hello");
    await page.keyboard.press("Enter");
    await page.getByText("hello from the model").first().waitFor();
    expect(errors).toEqual([]);
  }, 90_000);

  it("gives another admin the household's settings", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const bridge = await homeOfTwo("admin");
    const page = await (await browser()).newPage();
    const refused = refusals(page);
    await page.goto(bridge.origin);
    await signIn(page, "Sam");
    for (const [view, title] of [
      ["models", "Models"],
      ["credentials", "Credentials"],
    ] as const) {
      await page.goto(`${bridge.origin}/settings/${view}`);
      await heading(page, title);
    }
    expect(refused).toEqual([]);
  }, 90_000);

  it("shows no account on a Tavi nobody signs in to, and asks for a terminal link", async ({ skip: skipTest }) => {
    if (setup.skip !== undefined) skipTest(setup.skip);
    const { bridge } = await household(false);
    const page = await (await browser()).newPage();
    await page.goto(bridge.origin);
    await page.getByText("Open this page from the link").waitFor();
    await page.goto(bridge.mintLink());
    await page.locator(".canvas").waitFor();
    expect(await page.getByRole("button", { name: /^Account/ }).count()).toBe(0);
  }, 90_000);
});

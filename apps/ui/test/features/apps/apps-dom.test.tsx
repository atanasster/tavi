// @vitest-environment jsdom
import axe from "axe-core";
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClientResponse } from "@tavi/client/browser";
import type { AppsCatalogAnswer, ConnectableApp } from "@tavi/contracts";

import { ConnectedApps, type AppsWhere } from "../../../src/features/apps/ConnectedApps.js";
import { delay } from "../../../src/lib/delay.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { InWorkspace } from "../../support/workspace.js";
import { clickSettled as click, mountSettled as mount, rerender, settle, unmountAll } from "../../support/dom.js";
import { calendarAccount, calendarReach } from "../../support/apps.js";
import { choiceOf, choose, groupOf, isOn, rowIn, rowNames, switchOf } from "../../support/setting-rows.js";
import { close, offeredWords, open, pick } from "../../pick.js";

/** Settings → Apps: what the page shows, and what each control asks the owner. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

async function type(input: Element | null | undefined, value: string): Promise<void> {
  if (!(input instanceof HTMLInputElement)) throw new Error("no input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const button = (container: ParentNode, text: string) =>
  [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === text);
const labelled = (container: ParentNode, text: string) => {
  const label = [...container.querySelectorAll("label")].find((candidate) => candidate.textContent?.trim() === text);
  return label?.htmlFor === undefined || label.htmlFor === ""
    ? label?.querySelector("input")
    : container.querySelector(`#${CSS.escape(label.htmlFor)}`);
};

async function axeClean(element: HTMLElement): Promise<void> {
  const result = await axe.run(element, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.html).join(" | ")}`)).toEqual([]);
}

/** An app of the catalog, by its name. */
const entryOf = (view: ParentNode, name: string): HTMLElement => {
  const found = [...view.querySelectorAll<HTMLElement>(".apps-catalog button")].find(
    (row) => row.querySelector(".setting-name")?.textContent === name,
  );
  if (found === undefined) throw new Error(`the catalog has no ${name}`);
  return found;
};
/** The button of the row called `name`, by its words; its first without them. */
const press = async (view: ParentNode, name: string, words?: string): Promise<void> => {
  const row = rowIn(view, name);
  await click(words === undefined ? row.querySelector("button") : button(row, words));
};

const NOW = "2026-10-16T09:00:00.000Z";

const app = (extra: Partial<ConnectableApp> = {}): ConnectableApp => ({
  appId: "calendar-app",
  name: "Calendar",
  summary: "Read your schedule and add events, asking first.",
  category: "calendar",
  publisher: "Example",
  source: { kind: "mcp", pluginIds: ["mcp.cal"], preset: "calendar-preset", verified: "tavi-preset", isolation: "remote" },
  auth: {
    kind: "oauth",
    client: "shared-provider",
    provider: "example",
    scopes: [{ scope: "events", says: "See and change events on your calendars", access: "change", optional: false }],
    stepUp: [],
  },
  tools: [
    {
      toolId: "mcp.cal.list_events",
      title: "List events",
      access: "read",
      effect: "read-only",
      sink: "network",
      state: "offered",
      decision: "allow",
      because: ["default-read"],
      canSetHere: ["allow", "ask", "block"],
    },
    {
      toolId: "mcp.cal.create_event",
      title: "Create an event",
      says: "Can invite attendees",
      saysSource: "tavi",
      access: "send",
      effect: "external",
      sink: "network",
      state: "offered",
      decision: "ask",
      because: ["default-write", "never-always"],
      canSetHere: ["ask", "block"],
    },
  ],
  ...calendarReach,
  accounts: [calendarAccount],
  health: "ready",
  repairs: [],
  warnings: [],
  clientSetup: {
    provider: "example",
    title: "Your client",
    steps: [
      { text: "Create a client in your own project.", link: { label: "Create a client", url: "https://console.example/clients" } },
      { text: "Add its home page.", values: [{ label: "Home page", value: "https://example.com" }] },
      { text: "Download its JSON and drop it here." },
    ],
    ready: false,
  },
  ...extra,
});

const CATALOG: AppsCatalogAnswer = {
  sections: [
    {
      section: "presets",
      entries: [
        {
          ref: { kind: "preset", id: "todoist" },
          name: "Todoist",
          summary: "Your tasks.",
          category: "tasks",
          auth: "oauth",
          badges: ["tavi-preset", "own-client", "remote"],
          installed: false,
          options: [],
        },
      ],
    },
    { section: "installed", entries: [] },
    {
      section: "channels",
      entries: [
        {
          ref: { kind: "channel", providerId: "mail" },
          name: "Mail",
          summary: "Reach Tavi by email.",
          category: "email",
          auth: "oauth",
          badges: ["built-in"],
          installed: false,
          options: [],
        },
        {
          ref: { kind: "channel", providerId: "chat" },
          name: "Chat",
          summary: "Reach Tavi from a chat app.",
          category: "chat",
          auth: "api-key",
          badges: ["built-in"],
          installed: false,
          options: [],
        },
        {
          ref: { kind: "channel", providerId: "rooms" },
          name: "Rooms",
          summary: "Reach Tavi in rooms.",
          category: "chat",
          auth: "api-key",
          badges: [],
          installed: false,
          options: [],
        },
        {
          ref: { kind: "channel", providerId: "post" },
          name: "Post",
          summary: "Reach Tavi by post.",
          category: "email",
          auth: "api-key",
          badges: [],
          installed: false,
          options: [],
        },
      ],
    },
  ],
};

/** A channel set up with a token, whose operator pairs with a code: its setup pages on hosts it declares. */
const CHAT = {
  providerId: "chat",
  label: "Chat",
  kind: "chat",
  description: "A chat app.",
  settings: [],
  auth: { kind: "secrets", fields: [{ key: "token", label: "Bot token", secret: true, required: true }] },
  sender: { label: "User", placeholder: "", pattern: ".+", normalize: "none", authentication: "provider" },
  target: { label: "Chat", placeholder: "", pattern: ".+", normalize: "none" },
  hosts: ["api.chat.example"],
  pairing: { deepLinkTemplate: "https://chat.example/{account}?start={code}", openLabel: "Open in Chat" },
  setupHelp: "Make a bot with the bot maker and paste its token.",
  setupLinks: [
    { label: "Open the bot maker", url: "https://chat.example/botmaker" },
    { label: "Somewhere else", url: "https://elsewhere.example/" },
  ],
};

/** A channel that does not pair, on hosts under a wildcard. */
const ROOMS = {
  ...CHAT,
  providerId: "rooms",
  label: "Rooms",
  hosts: ["*.rooms.example"],
  pairing: undefined,
  setupHelp: "Make an app in the portal.",
  setupLinks: [{ label: "Open the portal", url: "https://portal.rooms.example/apps" }],
};

/** A channel whose required setting has no default: more than this sheet asks for. */
const POST = {
  ...CHAT,
  providerId: "post",
  label: "Post",
  settings: [{ key: "domain", label: "Domain", required: true }],
};

/** Todoist as the catalog previews it, and as it is once added: one account, not signed in to yet. */
const todoistToCome = (keyed = false): ConnectableApp => {
  const { clientSetup: _setup, ...base } = app();
  return {
    ...base,
    appId: "todoist",
    name: "Todoist",
    summary: "Add, find and complete your tasks.",
    category: "tasks",
    source: { ...base.source, pluginIds: ["mcp.todoist"], preset: "todoist" },
    auth: keyed
      ? { kind: "api-key", fields: [{ key: "apiToken", label: "API token", type: "credential", required: true, advanced: false }] }
      : { kind: "oauth", client: "registration", scopes: [], stepUp: [] },
    otherWays: keyed ? [{ preset: "todoist", auth: "oauth" }] : [{ preset: "todoist-token", auth: "api-key" }],
    tools: [],
    accounts: [
      { ...calendarAccount, accountId: "mcp.todoist", label: "Todoist", identity: undefined, signedInAt: undefined, health: "not-set-up" },
    ],
    health: "not-set-up",
  };
};
/** A mail channel that signs in, before it does. */
const mailToCome = (): ConnectableApp => ({
  ...todoistToCome(),
  appId: "mail",
  name: "Mail",
  category: "email",
  source: { kind: "channel", pluginIds: [], verified: "built-in", isolation: "in-process" },
  otherWays: [],
  accounts: [{ ...calendarAccount, accountId: "mail", label: "Mail", identity: undefined, signedInAt: undefined, health: "not-set-up" }],
});

/** A calendar app a home set up with a key, in place of a sign-in. */
const keyedApp = (extra: Partial<ConnectableApp> = {}): ConnectableApp => {
  const { clientSetup: _setup, ...base } = app();
  return {
    ...base,
    auth: { kind: "api-key", fields: [{ key: "apiKey", label: "API key", type: "credential", required: true, advanced: false }] },
    ...extra,
  };
};

function owner(
  apps: readonly ConnectableApp[],
  options: {
    readonly status?: "pending" | "done";
    readonly device?: boolean;
    readonly needsClient?: boolean;
    /** The server refuses the key at its test. */
    readonly testFails?: boolean;
    /** The server lists its tools without checking the key. */
    readonly keyUnchecked?: boolean;
    /** Where the credential store's at-rest key is, as Settings → Advanced → Stored keys reads it; absent, an owner that says nothing. */
    readonly encryption?: "none" | "file" | "keychain";
    /** Todoist is reached with a token in place of a sign-in. */
    readonly keyed?: boolean;
    /** A Todoist added already by its other way in: an add without `switch` is refused with the offer. */
    readonly otherWayIn?: boolean;
    /** What the owner answers in place of the stub's own, for the actions a test is about; `undefined` leaves it to the stub. */
    readonly answers?: (body: Record<string, unknown>) => Promise<ClientResponse> | ClientResponse | undefined;
  } = {},
) {
  const sent: { readonly command: string; readonly payload: Record<string, unknown> }[] = [];
  const client: SettingsClient = {
    request: async (command, payload) => {
      const body = payload as Record<string, unknown>;
      sent.push({ command, payload: body });
      const own = options.answers?.(body);
      if (own !== undefined) return await own;
      if (command === "apps" && body["action"] === "list") return { ok: true, result: { apps } } as ClientResponse;
      if (command === "credentials" && body["action"] === "list" && options.encryption !== undefined)
        return { ok: true, result: { credentials: [], unusable: [], encryption: { kept: options.encryption } } } as ClientResponse;
      if (command === "apps" && body["action"] === "show")
        return {
          ok: true,
          result: {
            app:
              apps.find((candidate) => candidate.appId === body["appId"]) ??
              (body["appId"] === "todoist" ? todoistToCome(options.keyed === true) : mailToCome()),
          },
        } as ClientResponse;
      if (command === "apps" && body["action"] === "add" && options.otherWayIn === true && body["switch"] !== true)
        return {
          ok: false,
          error: {
            code: "CONFLICT",
            message: "mcp.todoist is already added",
            details: {
              switch: {
                appId: "todoist",
                name: "Todoist",
                pluginIds: ["mcp.todoist"],
                to: (body["entry"] as { readonly id: string }).id,
                auth: (body["entry"] as { readonly id: string }).id === "todoist" ? "oauth" : "api-key",
              },
            },
          },
        } as ClientResponse;
      if (command === "apps" && body["action"] === "add")
        return { ok: true, result: { added: { appId: "todoist", pluginId: "mcp.todoist" } } } as ClientResponse;
      if (command === "apps" && body["action"] === "preview") {
        const { providerId } = body["entry"] as { readonly providerId?: string };
        return {
          ok: true,
          result: { app: providerId === undefined ? todoistToCome(options.keyed === true) : mailToCome() },
        } as ClientResponse;
      }
      if (command === "apps" && body["action"] === "discard") return { ok: true, result: { discarded: true } } as ClientResponse;
      if (command === "apps" && body["action"] === "catalog") return { ok: true, result: { catalog: CATALOG } } as ClientResponse;
      if (command === "channels" && body["action"] === "catalog")
        return { ok: true, result: { channels: [CHAT, ROOMS, POST] } } as ClientResponse;
      if (command === "channels" && body["action"] === "list") return { ok: true, result: { connections: [] } } as ClientResponse;
      if (command === "channels" && body["action"] === "people")
        return { ok: true, result: { me: "operator", people: [], household: [] } } as ClientResponse;
      if (command === "channels" && body["action"] === "save") return { ok: true, result: { connectionId: "chat-1" } } as ClientResponse;
      if (command === "channels" && body["action"] === "probe") return { ok: true, result: { ok: true } } as ClientResponse;
      if (command === "apps" && body["action"] === "test" && options.keyUnchecked === true)
        return { ok: true, result: { tested: { accountId: body["accountId"], ok: true, keyChecked: false } } } as ClientResponse;
      if (command === "apps" && body["action"] === "test" && options.testFails === true)
        return { ok: false, error: { code: "NOT_AUTHORIZED", message: "the server refused its key (HTTP 403)" } } as ClientResponse;
      // A server that registers no clients: refused until a client of the person's own is set.
      if (
        command === "apps" &&
        body["action"] === "connect" &&
        options.needsClient === true &&
        !sent.some((entry) => entry.payload["action"] === "configure")
      )
        return {
          ok: false,
          error: {
            code: "NOT_CONFIGURED",
            message: "mcp.cal's authorization server registers no clients",
            details: { needsClient: true, redirect: `${window.location.origin}/oauth/callback` },
          },
        } as ClientResponse;
      if (command === "apps" && body["action"] === "connect" && options.device === true)
        return {
          ok: true,
          result: {
            connect: {
              flowId: "flow-1",
              authorizeUrl: "https://as.example/activate?code=WDJB-MJHT",
              redirectUri: "",
              via: body["via"],
              accountId: "mcp.cal",
              device: { userCode: "WDJB-MJHT", verificationUri: "https://as.example/activate", expiresAt: "2026-10-16T09:15:00.000Z" },
            },
          },
        } as ClientResponse;
      if (command === "apps" && body["action"] === "connect")
        return {
          ok: true,
          result: {
            connect: {
              flowId: "flow-1",
              authorizeUrl: "https://as.example/authorize?x=1",
              redirectUri: `${window.location.origin}/oauth/callback`,
              via: body["via"],
              accountId: "mcp.cal",
            },
          },
        } as ClientResponse;
      if (command === "apps" && body["action"] === "connect-status")
        return {
          ok: true,
          result: { status: { state: options.status ?? "done", accountId: "mcp.cal", identity: "you@example.com" } },
        } as ClientResponse;
      if (command === "apps" && body["action"] === "activity") {
        const row = (minutes: number, kind: "effect" | "approval" | "read", state: string) => ({
          id: `${kind}-${String(minutes)}`,
          at: new Date(Date.parse(NOW) - minutes * 60_000).toISOString(),
          taskId: `task-${String(minutes)}`,
          toolId: "mcp.cal.create_event",
          accountId: "mcp.cal",
          kind,
          state,
          title: `Create an event · Chat ${String(minutes)}`,
        });
        return {
          ok: true,
          result: {
            activity:
              body["cursor"] === undefined
                ? { rows: [row(1, "effect", "accepted"), row(2, "approval", "granted")], cursor: "page-2", readsListed: true }
                : { rows: [row(3, "effect", "uncertain"), row(4, "read", "called")], readsListed: true },
          },
        } as ClientResponse;
      }
      if (command === "mcp" && body["action"] === "show")
        return { ok: false, error: { code: "NOT_FOUND", message: "No such review." } } as ClientResponse;
      if (command === "mcp" && body["action"] === "search")
        return { ok: true, result: { discover: { registry: "https://registry.example", entries: [] } } } as ClientResponse;
      return { ok: true, result: {} } as ClientResponse;
    },
  };
  return { client, sent };
}

/** The owner's refusal, in its words. */
const refused = (message: string): ClientResponse => ({ ok: false, error: { code: "UNAVAILABLE", message } }) as ClientResponse;

/** The page as the shell holds it: where it is lives in state, as the route does. */
function Harness({
  client,
  start,
  moves,
  opened,
  pages = [],
}: {
  readonly client: SettingsClient;
  readonly start: AppsWhere;
  readonly moves: AppsWhere[];
  readonly opened: string[];
  /** The other pages of Settings that were asked for. */
  readonly pages?: string[];
}) {
  const [where, setWhere] = useState(start);
  return (
    <InWorkspace client={client} workspaceId="default">
      <ConnectedApps
        onOpen={(view, sub) => pages.push([view, sub].filter((part) => part !== undefined).join("/"))}
        where={where}
        onOpenTask={(taskId) => opened.push(taskId)}
        onWhere={(next) => {
          moves.push(next);
          setWhere(next);
        }}
      />
    </InWorkspace>
  );
}

async function page(apps: readonly ConnectableApp[], where: AppsWhere = {}, options: Parameters<typeof owner>[1] = {}) {
  const { client, sent } = owner(apps, options);
  const moves: AppsWhere[] = [];
  const opened: string[] = [];
  const pages: string[] = [];
  const view = await mount(<Harness client={client} start={where} moves={moves} opened={opened} pages={pages} />);
  /** What was asked of the owner to do: every payload of `action`. */
  const asked = (action: string) => sent.filter(({ payload }) => payload["action"] === action).map(({ payload }) => payload);
  return { view, sent, asked, moves, opened, pages };
}

describe("the apps there are", () => {
  it("groups apps by health, says on each what is wrong or whose it is, and opens its page", async () => {
    const broken = app({
      appId: "mail-app",
      name: "Mail",
      health: "needs-sign-in",
      accounts: [{ ...app().accounts[0]!, accountId: "mcp.mail", health: "needs-sign-in", identity: "work@example.com" }],
      repairs: [
        {
          kind: "sign-in",
          accountId: "mcp.mail",
          title: "Sign in to Mail again",
          detail: "Its sign-in expired.",
          cli: "tavi mcp login mcp.mail",
        },
      ],
    });
    const paused = app({ appId: "home-app", name: "Home", health: "paused", accounts: [] });
    const { view, moves } = await page([broken, app(), paused]);
    expect([...view.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["Needs you", "Connected", "Paused", "More"]);
    expect(rowNames(groupOf(view, "Needs you"))).toEqual(["Mail"]);
    expect(rowIn(view, "Mail").textContent).toContain("Its sign-in expired or was revoked");
    expect(rowIn(view, "Mail").textContent).toContain("Needs sign-in");
    // One that works says whose it is, and nothing of how it is: the group does.
    expect(rowIn(view, "Calendar").textContent).toContain("you@example.com");
    expect(rowIn(view, "Calendar").querySelector(".setting-value")?.textContent).not.toBe("Connected");
    expect(rowIn(view, "Mail").getAttribute("href")).toBe("/settings/apps/mail-app");
    await click(rowIn(view, "Mail"));
    expect(moves.at(-1)).toEqual({ appId: "mail-app" });
  });

  it("takes a keyed app left before its key back to its sheet's key step", async () => {
    const maps = keyedApp({
      appId: "maps-app",
      name: "Maps",
      health: "not-set-up",
      accounts: [{ ...app().accounts[0]!, accountId: "mcp.maps", health: "not-set-up" }],
      repairs: [
        {
          kind: "finish-setup",
          accountId: "mcp.maps",
          title: "Finish setting up Maps",
          detail: "It needs apiKey.",
          cli: "tavi plugins config mcp.maps --set apiKey=…",
        },
      ],
    });
    const { view, moves } = await page([maps], { appId: "maps-app" });
    await press(groupOf(view, "Needs you"), "Finish setting up Maps");
    expect(moves.at(-1)).toEqual({ appId: "maps-app", connect: true });
    expect(view.querySelector("dialog li[aria-current='step']")?.textContent).toContain("Your key");
  });

  it("takes a keyed app whose key was refused back to its key step, saying it was refused", async () => {
    const refused = "Its server refused your Todoist API token: check it and paste it again.";
    const todoist = keyedApp({
      appId: "todoist",
      name: "Todoist",
      health: "not-set-up",
      accounts: [{ ...app().accounts[0]!, accountId: "mcp.todoist", health: "not-set-up" }],
      repairs: [
        {
          kind: "finish-setup",
          accountId: "mcp.todoist",
          title: "Finish setting up Todoist",
          detail: refused,
          detailRef: { key: "app.repair.keyRefused", params: { key: "your Todoist API token" } },
          cli: "tavi credentials set plugins.mcp.todoist.apiToken --file … && tavi mcp probe mcp.todoist",
        },
      ],
    });
    const { view } = await page([todoist], { appId: "todoist" });
    // Its account finishes its setup, and has no test until a key is given again.
    const account = [...rowIn(view, "you@example.com").querySelectorAll("button")].map((each) => each.textContent);
    expect(account).toContain("Finish setting up");
    expect(account).not.toContain("Sign in");
    expect(account).not.toContain("Test");
    await press(groupOf(view, "Needs you"), "Finish setting up Todoist");
    const dialog = view.querySelector("dialog");
    expect(dialog?.querySelector("li[aria-current='step']")?.textContent).toContain("Your key");
    expect(dialog?.querySelector(".apps-step")?.textContent).toContain(refused);
  });

  it("says what to do when nothing is connected, and leads to the catalog", async () => {
    const { view, pages } = await page([]);
    expect(view.textContent).toContain("No apps yet. Connect your calendar, to-dos and home so Tavi can plan around your day.");
    expect(rowNames(view)).toEqual(["Find an app", "Address for incoming messages"]);
    await click(rowIn(view, "Find an app"));
    await click(rowIn(view, "Address for incoming messages"));
    expect(pages).toEqual(["apps/discover", "apps/incoming"]);
  });

  it("pauses every app at once, once that is confirmed", async () => {
    const { view, sent } = await page([app()]);
    await press(view, "Pause every app");
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(sent.some(({ command }) => command === "mcp")).toBe(false);
    await click(button(dialog, "Pause them all"));
    expect(sent.find(({ command }) => command === "mcp")?.payload).toEqual({ action: "switch", on: false });
    expect(view.textContent).toContain("Every app is paused.");
    unmountAll();
    // Nothing to pause where only channels are connected: they keep answering.
    const mail = await page([{ ...mailToCome(), health: "ready" }]);
    expect(rowNames(mail.view)).not.toContain("Pause every app");
  });

  it("offers a search once there are many, and says when each must sign in again", async () => {
    const weekly = app({ accounts: [{ ...app().accounts[0]!, nextSignInBy: "2026-10-20T09:00:00.000Z" }] });
    const home = app({ appId: "home-app", name: "Home", category: "home", accounts: [] });
    const few = await page([weekly, home]);
    expect(few.view.textContent).toMatch(/Sign in again by /);
    expect(few.view.querySelector('input[type="search"]')).toBeNull();
    unmountAll();
    const more = [1, 2, 3, 4, 5, 6].map((index) => app({ appId: `extra-${index}`, name: `Extra ${index}`, accounts: [] }));
    const { view } = await page([weekly, home, ...more]);
    await type(view.querySelector('input[type="search"]'), "Home");
    expect(rowNames(groupOf(view, "Connected"))).toEqual(["Home"]);
    await type(view.querySelector('input[type="search"]'), "nothing");
    expect(view.textContent).toContain("None of your apps matches “nothing”.");
  });

  it("has no WCAG A/AA violations axe can find", async () => {
    const { view } = await page([
      app(),
      app({
        appId: "x",
        name: "Other",
        health: "error",
        repairs: [{ kind: "retry", title: "Other stopped working", detail: "It failed.", cli: "tavi mcp probe x" }],
      }),
    ]);
    await axeClean(view);
  });
});

describe("the catalog", () => {
  it("lists the apps by what they are for, and shows what one could do before anything is added", async () => {
    const { view, asked } = await page([], { discover: true });
    expect([...view.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["Chat", "Mail", "Tasks", "MCP Registry"]);
    expect(view.textContent).toContain("Tavi does not review registry listings");
    await axeClean(view);
    await click(entryOf(view, "Todoist"));
    expect(asked("preview")).toEqual([{ action: "preview", workspaceId: "default", entry: { kind: "preset", id: "todoist" } }]);
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.textContent).toContain("Add, find and complete your tasks.");
    await axeClean(view);
    await click(button(dialog, "Cancel"));
    expect(view.querySelector("dialog")).toBeNull();
    expect(asked("add")).toEqual([]);
    expect(asked("discard")).toEqual([]);
  });

  it("adds an app as its sign-in starts, and takes it back when the sheet closes before that is done", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { view, asked, moves } = await page([], { discover: true }, { status: "pending" });
    await click(entryOf(view, "Todoist"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click(button(dialog, "Next"));
    expect(asked("add")).toEqual([]);
    await click(button(dialog, "Sign in to Todoist"));
    expect(asked("add")).toEqual([{ action: "add", workspaceId: "default", entry: { kind: "preset", id: "todoist" } }]);
    expect(asked("connect")[0]).toMatchObject({ appId: "todoist", accountId: "mcp.todoist" });
    await click(dialog.querySelector('button[aria-label="Close dialog"]'));
    expect(asked("discard")).toEqual([{ action: "discard", workspaceId: "default", appId: "todoist", accountId: "mcp.todoist" }]);
    expect(view.querySelector("dialog")).toBeNull();
    expect(moves).toEqual([]);
  });

  it("takes an app back too when its page is left with the sheet open", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { view, asked } = await page([], { discover: true }, { status: "pending" });
    await click(entryOf(view, "Todoist"));
    await click(button(view.querySelector("dialog") as HTMLElement, "Next"));
    await click(button(view.querySelector("dialog") as HTMLElement, "Sign in to Todoist"));
    unmountAll();
    await settle();
    expect(asked("discard")).toHaveLength(1);
  });

  it("keeps an app whose key was tested, with who may use it, and opens the review of its tools", async () => {
    const { view, asked, moves } = await page([], { discover: true }, { keyed: true });
    await click(entryOf(view, "Todoist"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click([...dialog.querySelectorAll("label")].find((label) => label.textContent?.includes("Shared:"))?.querySelector("input"));
    await click(button(dialog, "Next"));
    await type(labelled(dialog, "API token"), "token-1");
    await click(button(dialog, "Save and test"));
    expect(asked("add")).toHaveLength(1);
    expect(asked("configure")).toEqual([
      { action: "configure", workspaceId: "default", appId: "todoist", accountId: "mcp.todoist", values: { apiToken: "token-1" } },
    ]);
    expect(asked("sharing")).toEqual([
      { action: "sharing", workspaceId: "default", appId: "todoist", accountId: "mcp.todoist", sharing: "shared" },
    ]);
    await click(button(dialog, "Review its tools"));
    expect(moves.at(-1)).toEqual({ appId: "todoist", connect: false });
    expect(asked("discard")).toEqual([]);
  });

  it("adds an app once, though reading it again failed the first time", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    let reads = 0;
    const { view, asked } = await page(
      [],
      { discover: true },
      { status: "pending", answers: ({ action }) => (action === "show" && ++reads === 1 ? refused("The owner is busy.") : undefined) },
    );
    await click(entryOf(view, "Todoist"));
    const sheet = view.querySelector("dialog") as HTMLElement;
    await click(button(sheet, "Next"));
    await click(button(sheet, "Sign in to Todoist"));
    expect(sheet.textContent).toContain("The owner is busy.");
    await click(button(sheet, "Sign in to Todoist"));
    expect(asked("add")).toHaveLength(1);
    expect(asked("connect")).toHaveLength(1);
  });

  it("takes back an app that was still being added as the page was left, and opens no window", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    let answer: (response: ClientResponse) => void = () => undefined;
    const added = new Promise<ClientResponse>((resolve) => {
      answer = resolve;
    });
    const { view, asked } = await page(
      [],
      { discover: true },
      { status: "pending", answers: ({ action }) => (action === "add" ? added : undefined) },
    );
    await click(entryOf(view, "Todoist"));
    await click(button(view.querySelector("dialog") as HTMLElement, "Next"));
    await click(button(view.querySelector("dialog") as HTMLElement, "Sign in to Todoist"));
    unmountAll();
    answer({ ok: true, result: { added: { appId: "todoist", pluginId: "mcp.todoist" } } } as ClientResponse);
    await settle();
    expect(asked("discard")).toHaveLength(1);
    expect(asked("connect")).toEqual([]);
    expect(open).not.toHaveBeenCalled();
  });

  it("says when an app could not be taken back, and leaves it there once closed again", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { view, asked } = await page(
      [],
      { discover: true },
      { status: "pending", answers: ({ action }) => (action === "discard" ? refused("The disk is full.") : undefined) },
    );
    await click(entryOf(view, "Todoist"));
    const sheet = view.querySelector("dialog") as HTMLElement;
    await click(button(sheet, "Next"));
    await click(button(sheet, "Sign in to Todoist"));
    const close = () => click(sheet.querySelector('button[aria-label="Close dialog"]'));
    await close();
    expect(sheet.textContent).toContain("Todoist was added, and I could not take it back: The disk is full.");
    expect(asked("discard")).toHaveLength(1);
    await close();
    expect(view.querySelector("dialog")).toBeNull();
  });

  it("goes over to the other way in after the first one was refused, taking the first back before", async () => {
    const { view, asked } = await page(
      [],
      { discover: true },
      {
        testFails: true,
        answers: ({ action, entry }) =>
          action === "preview" || action === "show"
            ? ({
                ok: true,
                result: { app: todoistToCome((entry as { readonly id: string } | undefined)?.id !== "todoist-token") },
              } as ClientResponse)
            : undefined,
      },
    );
    await click(entryOf(view, "Todoist"));
    const sheet = () => view.querySelector("dialog") as HTMLElement;
    await click(button(sheet(), "Next"));
    await type(labelled(sheet(), "API token"), "token-1");
    await click(button(sheet(), "Save and test"));
    expect(asked("add")).toHaveLength(1);
    await click(button(sheet(), "Back"));
    await click(button(sheet(), "Sign in with your account"));
    expect(asked("discard")).toHaveLength(1);
    expect(asked("preview").at(-1)).toMatchObject({ entry: { kind: "preset", id: "todoist" } });
  });

  it("says in the sheet that the other way in could not be looked at", async () => {
    const { view } = await page(
      [],
      { discover: true },
      {
        answers: ({ action, entry }) =>
          action === "preview" && (entry as { readonly id: string }).id === "todoist-token" ? refused("The owner is busy.") : undefined,
      },
    );
    await click(entryOf(view, "Todoist"));
    await click(button(view.querySelector("dialog") as HTMLElement, "Use a token instead"));
    expect(view.querySelector("dialog")?.textContent).toContain("The owner is busy.");
  });

  it("offers an app's other way in from its sheet", async () => {
    const { view, asked } = await page([], { discover: true });
    await click(entryOf(view, "Todoist"));
    await click(button(view.querySelector("dialog") as HTMLElement, "Use a token instead"));
    expect(asked("preview").at(-1)).toMatchObject({ entry: { kind: "preset", id: "todoist-token" } });
    expect(view.querySelectorAll("dialog")).toHaveLength(1);
  });

  it("asks before an app takes the place of the same one added another way, and adds nothing until you choose it", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { view, asked } = await page([], { discover: true }, { otherWayIn: true, status: "pending" });
    await click(entryOf(view, "Todoist"));
    const sheet = view.querySelector("dialog") as HTMLElement;
    await click(button(sheet, "Next"));
    await click(button(sheet, "Sign in to Todoist"));
    const question = () => [...view.querySelectorAll("dialog")].at(-1) as HTMLElement;
    expect(question().textContent).toContain("Sign in to Todoist instead of using a token?");
    expect(question().textContent).toContain("Todoist is removed first, with its token or sign-in");
    await click(button(question(), "Cancel"));
    expect(asked("add")).toHaveLength(1);
    expect(asked("connect")).toEqual([]);
    await click(button(sheet, "Sign in to Todoist"));
    await click(button(question(), "Switch"));
    expect(asked("add").at(-1)).toEqual({
      action: "add",
      workspaceId: "default",
      entry: { kind: "preset", id: "todoist" },
      switch: true,
    });
    // What was switched to is there to stay: closing the sheet does not take it back.
    await click(button(sheet, "Sign in to Todoist"));
    expect(asked("connect")).toHaveLength(1);
    await click(sheet.querySelector('button[aria-label="Close dialog"]'));
    expect(asked("discard")).toEqual([]);
  });

  it("adds a channel set up with keys in one sheet: its pages, its token tested, then pairing with a code", async () => {
    const { view, sent } = await page([], { discover: true });
    const chat = entryOf(view, "Chat");
    await click(chat);
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.textContent).toContain("Make a bot with the bot maker and paste its token.");
    // A page on a host the channel declares is linked; one elsewhere is left out.
    const links = [...dialog.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toContain("https://chat.example/botmaker");
    expect(links).not.toContain("https://elsewhere.example/");
    await type(labelled(dialog, "Bot token"), "123:abc");
    await click(button(dialog, "Test and add"));
    expect(sent.find((entry) => entry.command === "channels" && entry.payload["action"] === "save")?.payload).toMatchObject({
      action: "save",
      providerId: "chat",
      enabled: true,
      secrets: { token: "123:abc" },
    });
    expect(sent.some((entry) => entry.command === "onboarding")).toBe(false);
    expect(dialog.textContent).toContain("Pair yourself on Chat");
    expect(button(dialog, "Get a code")).toBeDefined();
  });

  it("adds a channel that does not pair: its page on a wildcard host, then Done", async () => {
    const { view, sent } = await page([], { discover: true });
    const rooms = entryOf(view, "Rooms");
    await click(rooms);
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect([...dialog.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toContain("https://portal.rooms.example/apps");
    await type(labelled(dialog, "Bot token"), "t");
    await click(button(dialog, "Test and add"));
    expect(dialog.textContent).toContain("Rooms is added and answers.");
    const catalogs = sent.filter((entry) => entry.command === "apps" && entry.payload["action"] === "catalog").length;
    await click(button(dialog, "Done"));
    expect(view.querySelector("dialog")).toBeNull();
    expect(sent.filter((entry) => entry.command === "apps" && entry.payload["action"] === "catalog").length).toBeGreaterThan(catalogs);
  });

  it("adds a channel that needs more than its keys with the whole of its settings", async () => {
    const { view, asked } = await page([], { discover: true });
    await click(entryOf(view, "Post"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.querySelector('[aria-label="Domain"]')).not.toBeNull();
    expect(asked("save")).toEqual([]);
    await type(dialog.querySelector('[aria-label="Domain"]'), "example.com");
    await type(dialog.querySelector('[aria-label="Bot token"]'), "t");
    await act(async () => dialog.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(asked("save")).toEqual([
      {
        action: "save",
        workspaceId: "default",
        providerId: "post",
        enabled: true,
        settings: { domain: "example.com" },
        secrets: { token: "t" },
      },
    ]);
    expect(view.querySelector("dialog")).toBeNull();
  });

  it("adds a channel that signs in from the same sheet", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { view, asked } = await page([], { discover: true }, { status: "pending" });
    await click(entryOf(view, "Mail"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(asked("add")).toEqual([]);
    await click(button(dialog, "Next"));
    await click(button(dialog, "Sign in to Mail"));
    expect(asked("add")).toEqual([{ action: "add", workspaceId: "default", entry: { kind: "channel", providerId: "mail" } }]);
  });
});

describe("the catalog opened at an entry", () => {
  it("fills its search with the app a chat asked to add", async () => {
    const { view } = await page([], { discover: true, query: "Calendar" });
    expect((view.querySelector('input[aria-label="Search apps"]') as HTMLInputElement).value).toBe("Calendar");
  });
});

describe("an app's page", () => {
  it("shows its account, what it may do tool by tool, and its data, and sends what the person picks", async () => {
    const { view, asked } = await page([app()], { appId: "calendar-app" });
    const titles = [...view.querySelectorAll("h2, h3")].map((heading) => heading.textContent);
    for (const title of ["Account", "What it reads", "What reaches other people", "Data and privacy", "Advanced"])
      expect(titles).toContain(title);
    expect(view.textContent).toContain("calendar.example.com");
    // An MCP write cannot be allowed here: that is no choice of the row, and the row says why.
    const create = rowIn(view, "Create an event");
    expect(create.textContent).toContain("allow one chat at a time from the approval card");
    await open(choiceOf(view, "Create an event"));
    expect(offeredWords()).toEqual(["Ask", "Block"]);
    await close();
    await open(choiceOf(view, "List events"));
    expect(offeredWords()).toEqual(["Allow", "Ask", "Block"]);
    await close();
    await axeClean(view);
    await pick(choiceOf(view, "Create an event"), "block");
    expect(asked("permission")).toEqual([
      { action: "permission", workspaceId: "default", appId: "calendar-app", toolId: "mcp.cal.create_event", target: "block" },
    ]);
  });

  it("asks before lending a shared account to the people allowed, naming it, and takes it back without asking", async () => {
    const shared = app({ accounts: [{ ...app().accounts[0]!, sharing: "shared" }] });
    const { view, asked } = await page([shared], { appId: "calendar-app" });
    await click(switchOf(view, "People on channels too"));
    expect(asked("people")).toEqual([]);
    expect(isOn(view, "People on channels too")).toBe(false);
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.textContent).toContain("read, change and send through your Calendar (you@example.com), with your sign-in.");
    await click(button(dialog, "Let them use it"));
    expect(asked("people")).toEqual([expect.objectContaining({ pluginId: "mcp.cal", on: true })]);
    unmountAll();
    const lent = await page([app({ accounts: [{ ...app().accounts[0]!, sharing: "shared", people: true }] })], { appId: "calendar-app" });
    await click(switchOf(lent.view, "People on channels too"));
    expect(lent.asked("people")).toEqual([expect.objectContaining({ on: false })]);
    unmountAll();
    // A personal account is lent to nobody.
    expect(rowNames((await page([app()], { appId: "calendar-app" })).view)).not.toContain("People on channels too");
  });

  it("words a read-only keyed app's lending from what it does, and its sheet's Shared says lending is on its page", async () => {
    const maps = keyedApp({
      name: "Maps",
      tools: [app().tools[0]!],
      accounts: [{ ...app().accounts[0]!, identity: undefined, sharing: "shared" }],
    });
    const { view } = await page([maps], { appId: "calendar-app", connect: true });
    const sheet = view.querySelector("dialog") as HTMLElement;
    expect(sheet.textContent).toContain("Shared: people you allowed may use it too, once you let them on its page");
    await click(button(sheet, "Cancel"));
    await click(switchOf(view, "People on channels too"));
    expect(view.querySelector("dialog")?.textContent).toContain("will be able to ask Tavi to read your Maps, with your key.");
  });

  it("saves settings to the account whose setup is unfinished, not the first", async () => {
    const first = app().accounts[0]!;
    const unfinished = keyedApp({
      auth: { kind: "none" },
      settings: [{ key: "url", label: "Address", type: "url", required: true, advanced: false }],
      accounts: [first, { ...first, accountId: "mcp.cal2", label: "work", identity: "work", health: "not-set-up" }],
      health: "not-set-up",
      repairs: [
        {
          kind: "finish-setup",
          accountId: "mcp.cal2",
          title: "Finish setting up Calendar",
          detail: "It needs url.",
          cli: "tavi plugins config mcp.cal2 --set url=…",
        },
      ],
    });
    const { view, asked } = await page([unfinished], { appId: "calendar-app" });
    await press(view, "Finish setting up Calendar");
    const dialog = view.querySelector("dialog") as HTMLElement;
    await type(labelled(dialog, "Address (required)"), "https://home.example");
    await click(button(dialog, "Save"));
    expect(asked("configure")).toEqual([expect.objectContaining({ accountId: "mcp.cal2", values: { url: "https://home.example" } })]);
    expect(view.querySelector("dialog")).toBeNull();
    expect(view.textContent).toContain("Saved.");
  });

  it("sets nothing on a tool that is not offered: one left out opens its review, one never reviewed waits for the app's", async () => {
    const [list] = app().tools;
    const waiting = app({
      tools: [
        { ...list!, state: "pending-review" },
        { ...list!, toolId: "mcp.cal.search", title: "Search", state: "disabled" },
      ],
    });
    const { view, sent } = await page([waiting], { appId: "calendar-app" });
    for (const name of ["List events", "Search"]) {
      expect(rowIn(view, name).textContent).toContain("Not offered");
      expect(choiceOf(view, name)).toBeNull();
    }
    expect(rowIn(view, "List events").querySelector("button")).toBeNull();
    await press(view, "Search", "Review…");
    expect(sent.find(({ command }) => command === "mcp")?.payload).toMatchObject({ action: "show", pluginId: "mcp.cal" });
  });

  it("asks before a second account goes with its disconnect, and never offers the first one's removal", async () => {
    const first = app().accounts[0]!;
    const two = app({ accounts: [first, { ...first, accountId: "mcp.cal2", label: "work@example.com", identity: "work@example.com" }] });
    const { view, asked } = await page([two], { appId: "calendar-app" });
    // Two accounts: each is a group of its own, called by who it is.
    await choose(groupOf(view, "you@example.com"), "you@example.com", "Disconnect…");
    let dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.textContent).not.toContain("Also remove this account");
    await click(button(dialog, "Disconnect"));
    expect(asked("disconnect").at(-1)).toMatchObject({ accountId: "mcp.cal", remove: false });
    // The second: removed only when asked.
    await choose(groupOf(view, "work@example.com"), "work@example.com", "Disconnect…");
    dialog = view.querySelector("dialog") as HTMLElement;
    await click(
      [...dialog.querySelectorAll("label")]
        .find((label) => label.textContent?.includes("Also remove this account"))
        ?.querySelector("input"),
    );
    await click(button(dialog, "Disconnect"));
    expect(asked("disconnect").at(-1)).toMatchObject({ accountId: "mcp.cal2", remove: true });
  });

  it("turns an account that is on off from its page, and offers no off for one that is off, whatever else it needs", async () => {
    const on = app({ accounts: [{ ...app().accounts[0]!, on: true }] });
    const { view, sent } = await page([on], { appId: "calendar-app" });
    await press(view, "Pause this app");
    expect(sent.find((entry) => entry.command === "plugins" && entry.payload["action"] === "disable")?.payload).toEqual({
      action: "disable",
      pluginId: "mcp.cal",
    });
    unmountAll();
    // Off, and needing its review too: still no off.
    const off = await page([app({ health: "needs-review", accounts: [{ ...app().accounts[0]!, on: false }] })], {
      appId: "calendar-app",
    });
    expect(rowNames(off.view)).not.toContain("Pause this app");
  });

  it("lists its recent activity, each opening its chat, with more on request", async () => {
    const { view, asked, opened } = await page([app()], { appId: "calendar-app" });
    const section = groupOf(view, "Recent activity");
    const links = () => [...section.querySelectorAll<HTMLElement>("a.setting-row")];
    expect(links().map((link) => [link.querySelector(".setting-name")?.textContent, link.getAttribute("href")])).toEqual([
      ["Create an event · Chat 1", "/tasks/task-1"],
      ["Create an event · Chat 2", "/tasks/task-2"],
    ]);
    expect(section.textContent).toContain("You allowed it");
    // A chat opens in place, as every other chat link does.
    await click(links()[0]);
    expect(opened).toEqual(["task-1"]);
    await click(button(section, "Show more"));
    expect(asked("activity").at(-1)).toEqual({ action: "activity", workspaceId: "default", appId: "calendar-app", cursor: "page-2" });
    expect(links()).toHaveLength(4);
    // A read is listed as one.
    expect(links()[3]?.textContent).toContain("Called");
    expect(section.textContent).toContain("Outcome unknown");
    expect(button(section, "Show more")).toBeUndefined();
    await axeClean(section);
  });

  it("turns taking messages in off from an account's row", async () => {
    const receiving = app({ accounts: [{ ...app().accounts[0]!, receives: true }] });
    const { view, asked } = await page([receiving], { appId: "calendar-app" });
    await click(switchOf(view, "Write to Tavi through it"));
    expect(asked("receive")).toEqual([
      { action: "receive", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", on: false },
    ]);
  });

  it("turns an account's calendar on from its row, and shows no such row for an account with no calendar", async () => {
    const withCalendar = app({ accounts: [{ ...app().accounts[0]!, calendar: false }] });
    const { view, asked } = await page([withCalendar], { appId: "calendar-app" });
    await click(switchOf(view, "Use the calendar"));
    expect(asked("calendar")).toEqual([
      { action: "calendar", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", on: true },
    ]);
    unmountAll();
    expect(rowNames((await page([app()], { appId: "calendar-app" })).view)).not.toContain("Use the calendar");
  });

  it("offers sending what you approve only once a mailbox is read", async () => {
    const mailbox = (access: "off" | "read") => app({ accounts: [{ ...app().accounts[0]!, mailbox: access }] });
    const { view, asked } = await page([mailbox("off")], { appId: "calendar-app" });
    expect(rowNames(view)).not.toContain("Send the drafts you approve");
    await click(switchOf(view, "Read the mailbox and write drafts"));
    expect(asked("mailbox")).toEqual([
      { action: "mailbox", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", mailbox: "read" },
    ]);
    unmountAll();
    const read = await page([mailbox("read")], { appId: "calendar-app" });
    await click(switchOf(read.view, "Send the drafts you approve"));
    expect(read.asked("mailbox")[0]).toMatchObject({ mailbox: "send" });
  });

  it("opens an old link's review once, and going back reaches the list", async () => {
    window.history.replaceState(null, "", "/settings/apps?review=mcp.cal");
    try {
      const other = app({ appId: "other-app", name: "Other", source: { ...app().source, pluginIds: ["mcp.other"] }, accounts: [] });
      const { view, asked, moves, pages } = await page([app(), other]);
      expect(moves.at(-1)).toEqual({ appId: "calendar-app" });
      expect(window.location.search).toBe("");
      const reviews = () => asked("show").filter((payload) => "pluginId" in payload);
      expect(reviews()).toEqual([expect.objectContaining({ pluginId: "mcp.cal" })]);
      await click(view.querySelector(".settings-up a"));
      expect(pages).toEqual(["apps"]);
      unmountAll();
      // The address no longer names it: the list opens as a list.
      const again = await page([app(), other]);
      expect(again.moves).toEqual([]);
      await click(rowIn(again.view, "Other"));
      expect(again.moves).toEqual([{ appId: "other-app" }]);
      expect(again.asked("show").some((payload) => "pluginId" in payload)).toBe(false);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("says who may use an account, and changes it as it is picked", async () => {
    const { view, asked } = await page([app()], { appId: "calendar-app" });
    expect(rowIn(view, "Who may use it").textContent).toContain("Used in your own chats, and in nobody else's");
    await pick(choiceOf(view, "Who may use it"), "shared");
    expect(asked("sharing")).toEqual([
      { action: "sharing", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", sharing: "shared" },
    ]);
  });

  it("switches an app to its other way in once that is confirmed, and goes on in its sheet", async () => {
    const token = { ...todoistToCome(true), health: "ready" as const };
    let switched = false;
    const { view, asked, moves } = await page(
      [token],
      { appId: "todoist" },
      {
        otherWayIn: true,
        answers: (body) => {
          if (body["action"] === "add" && body["switch"] === true) switched = true;
          return body["action"] === "show" && switched ? ({ ok: true, result: { app: todoistToCome() } } as ClientResponse) : undefined;
        },
      },
    );
    await press(view, "Sign in with your account");
    expect(asked("add")).toEqual([{ action: "add", workspaceId: "default", entry: { kind: "preset", id: "todoist" } }]);
    await click(button(view.querySelector("dialog") as HTMLElement, "Switch"));
    expect(asked("add").at(-1)).toMatchObject({ switch: true });
    expect(moves.at(-1)).toEqual({ appId: "todoist", connect: true });
    // The sheet is the sign-in's: the token's app is gone.
    await settle();
    const steps = view.querySelector("dialog .apps-steps")?.textContent;
    expect(steps).toContain("Sign in");
    expect(steps).not.toContain("Your key");
  });

  it("takes another account back, its sign-in ended, when the sheet closes before that is done", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { clientSetup: _setup, ...calendar } = app();
    const { view, asked } = await page([calendar], { appId: "calendar-app" }, { status: "pending" });
    await press(view, "Another account");
    const sheet = view.querySelector("dialog") as HTMLElement;
    await click(button(sheet, "Sign in to Calendar"));
    await click(sheet.querySelector('button[aria-label="Close dialog"]'));
    expect(asked("connect-cancel")).toHaveLength(1);
    expect(asked("discard")).toEqual([{ action: "discard", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal" }]);
  });

  it("removes the app once that is confirmed, and goes back to the list", async () => {
    const { view, asked, moves } = await page([app()], { appId: "calendar-app" });
    await press(view, "Remove Calendar");
    expect(asked("remove")).toEqual([]);
    await click(button(view.querySelector("dialog") as HTMLElement, "Remove"));
    expect(asked("remove")).toHaveLength(1);
    expect(moves.at(-1)).toEqual({});
    // The list says what the app's own page no longer can.
    expect(view.textContent).toContain("Calendar removed.");
  });
});

describe("the connect sheet", () => {
  it("goes straight to the sign-in from the client step when a client is set up and nothing new is given", async () => {
    const ready = app({
      auth: { kind: "oauth", client: "shared-provider", provider: "example", scopes: [], stepUp: [] },
      clientSetup: { provider: "example", title: "Your client", steps: [{ text: "Make a client." }], ready: true },
    });
    const { view, sent } = await page([ready], { appId: "calendar-app", connect: true }, { status: "pending" });
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click(button(dialog, "Next"));
    await click(button(dialog, "Next"));
    expect(sent.some((entry) => entry.payload["action"] === "configure")).toBe(false);
    expect(button(dialog, "Sign in to Calendar")).toBeDefined();
    // A provider's shared client comes back to this computer only: no https address is offered.
    expect(dialog.textContent).not.toContain("This server's https address");
  });

  it("writes what the account turns on before it signs in, and says to tick every box the provider lists", async () => {
    const google = app({
      auth: {
        kind: "oauth",
        client: "shared-provider",
        provider: "example",
        scopes: [{ scope: "mail", says: "Read your mail", access: "read", optional: true }],
        stepUp: [],
      },
      clientSetup: { provider: "example", title: "Your client", steps: [{ text: "Make a client." }], ready: true },
      accounts: [{ ...app().accounts[0]!, calendar: false, mailbox: "off", receives: true }],
    });
    const { view, sent } = await page([google], { appId: "calendar-app", connect: true }, { status: "pending" });
    const dialog = view.querySelector("dialog") as HTMLElement;
    const box = (words: string) =>
      [...dialog.querySelectorAll(".apps-options label")].find((label) => label.textContent?.includes(words))?.querySelector("input");
    await click(box("use your calendar"));
    await click(box("read and draft in your mailbox"));
    await click(box("Write to Tavi through it"));
    await click(button(dialog, "Next"));
    expect(
      sent.filter((entry) => ["receive", "mailbox", "calendar"].includes(String(entry.payload["action"]))).map((entry) => entry.payload),
    ).toEqual([
      { action: "receive", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", on: false },
      { action: "mailbox", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", mailbox: "read" },
      { action: "calendar", workspaceId: "default", appId: "calendar-app", accountId: "mcp.cal", on: true },
    ]);
    await click(button(dialog, "Next"));
    expect(dialog.textContent).toContain("tick every one (or Select all)");
  });

  it("sends a client file picked on the client step whole, for the owner to read", async () => {
    const { view, sent } = await page([app()], { appId: "calendar-app", connect: true }, { status: "pending" });
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click(button(dialog, "Next"));
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const text = JSON.stringify({ installed: { client_id: "1-desk.apps.googleusercontent.com", client_secret: "GOCSPX-x" } });
    Object.defineProperty(input, "files", { value: [new File([text], "client_secret.json", { type: "application/json" })] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(0);
    });
    expect(dialog.textContent).toContain("Client file: client_secret.json");
    await click(button(dialog, "Save and next"));
    expect(sent.find((entry) => entry.payload["action"] === "configure")?.payload).toEqual({
      action: "configure",
      workspaceId: "default",
      appId: "calendar-app",
      values: {},
      clientFile: text,
    });
  });

  it("walks what it can do, the client's console steps, and the sign-in, with the paste warning and a link for a blocked pop-up", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { view, sent } = await page([app()], { appId: "calendar-app", connect: true }, { status: "pending" });
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.textContent).toContain("See and change events on your calendars");
    expect(dialog.textContent).toContain("Is this your own account, or one your household or team shares?");
    await click(button(dialog, "Next"));
    expect(dialog.textContent).toContain("Create a client in your own project.");
    // Each step opens its console page in a tab of its own, and a value to type has a copy button.
    const link = [...dialog.querySelectorAll("a")].find((anchor) => anchor.textContent === "Create a client");
    expect(link?.getAttribute("href")).toBe("https://console.example/clients");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(dialog.querySelector(".apps-values code")?.textContent).toBe("https://example.com");
    // No redirect to register, no port to keep, no publishing to say.
    expect(dialog.textContent).not.toContain("Redirect address");
    expect(dialog.querySelector(".apps-publishing")).toBeNull();
    await type(labelled(dialog, "Client id"), "client-1");
    await click(button(dialog, "Save and next"));
    const configured = sent.find((entry) => entry.payload["action"] === "configure")?.payload;
    expect(configured).toEqual({ action: "configure", workspaceId: "default", appId: "calendar-app", values: { clientId: "client-1" } });
    await click(button(dialog, "Sign in to Calendar"));
    expect(sent.find((entry) => entry.payload["action"] === "connect")?.payload).toMatchObject({
      action: "connect",
      via: "here",
      origin: window.location.origin,
      appId: "calendar-app",
    });
    expect(opened).toHaveBeenCalledWith("https://as.example/authorize?x=1", "_blank", expect.stringContaining("noopener"));
    // A blocked pop-up still has a way in.
    expect([...dialog.querySelectorAll("a")].find((link) => link.textContent === "Open the sign-in page")?.getAttribute("href")).toBe(
      "https://as.example/authorize?x=1",
    );
    expect(dialog.textContent).toContain(
      "Paste it only here, in Tavi. Never paste a sign-in address into a chat, an email or another site.",
    );
    await axeClean(view);
  });

  it("says where to finish on a page the provider cannot send anybody back to, in place of a sign-in that would fail there", async () => {
    const dom = (globalThis as unknown as { readonly jsdom: { reconfigure(to: { readonly url: string }): void } }).jsdom;
    const before = window.location.href;
    dom.reconfigure({ url: "http://192.168.1.20:8130/" });
    try {
      const registers = app({ auth: { kind: "oauth", client: "registration", scopes: [], stepUp: [] }, clientSetup: undefined });
      const { view, sent } = await page([registers], { appId: "calendar-app", connect: true });
      const dialog = view.querySelector("dialog") as HTMLElement;
      await click(button(dialog, "Next"));
      expect(dialog.textContent).toContain("Calendar cannot send you back to this address. Open Tavi at its https address");
      const signIn = button(dialog, "Sign in to Calendar");
      expect(signIn?.disabled).toBe(true);
      await click(signIn);
      expect(sent.some((entry) => entry.payload["action"] === "connect")).toBe(false);
      // What does work from here is open below it; pasting an address back does not.
      expect(dialog.querySelector("details")?.open).toBe(true);
      expect(button(dialog, "Start")?.closest("[hidden]")).not.toBeNull();
      await axeClean(view);
    } finally {
      dom.reconfigure({ url: before });
    }
  });

  it.each([
    ["shared-provider", "shared-provider", undefined, "sends you back only to the computer Tavi runs on", false],
    ["its own client", "own", "loopback-any-port", "or through the server's https address below", true],
  ] as const)(
    "says at an https address what an app with a desktop client offers instead: %s",
    async (_name, client, redirect, says, offered) => {
      const dom = (globalThis as unknown as { readonly jsdom: { reconfigure(to: { readonly url: string }): void } }).jsdom;
      const before = window.location.href;
      dom.reconfigure({ url: "https://study.example.ts.net/" });
      try {
        const auth = { kind: "oauth" as const, client, scopes: [], stepUp: [], ...(redirect === undefined ? {} : { redirect }) };
        const { view } = await page([app({ auth, clientSetup: undefined })], { appId: "calendar-app", connect: true });
        const dialog = view.querySelector("dialog") as HTMLElement;
        await click(button(dialog, "Next"));
        expect(dialog.textContent).toContain(says);
        expect(button(dialog, "Use it") !== undefined).toBe(offered);
      } finally {
        dom.reconfigure({ url: before });
      }
    },
  );

  it("shows a code to enter on any device, with a copy button, and opens nothing", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    const byCode = app({ auth: { kind: "device", scopes: [] }, clientSetup: undefined });
    const { view, sent } = await page([byCode], { appId: "calendar-app", connect: true }, { status: "pending", device: true });
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click(button(dialog, "Next"));
    await click(button(dialog, "Get a code to sign in to Calendar"));
    expect(sent.find((entry) => entry.payload["action"] === "connect")?.payload).toMatchObject({
      action: "connect",
      via: "here",
      appId: "calendar-app",
    });
    expect(opened).not.toHaveBeenCalled();
    expect(dialog.querySelector(".apps-user-code")?.textContent).toBe("WDJB-MJHT");
    expect([...dialog.querySelectorAll("a")].find((link) => link.textContent === "https://as.example/activate")?.getAttribute("href")).toBe(
      "https://as.example/activate?code=WDJB-MJHT",
    );
    await click(dialog.querySelector('button[aria-label="Copy the sign-in code"]'));
    expect(written).toEqual(["WDJB-MJHT"]);
    // No redirect, so none of the ways to come back from another computer.
    expect(dialog.textContent).not.toContain("Signing in from another computer?");
    expect(dialog.textContent).toContain("Waiting for the code to be entered");
    await axeClean(view);
  });

  it("finishes from a pasted address, never echoing it, and keeps the sharing choice once connected", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const ready = app({ clientSetup: { provider: "example", title: "Your client", steps: [], ready: true } });
      const { view, sent } = await page([ready], { appId: "calendar-app", connect: true });
      const dialog = view.querySelector("dialog") as HTMLElement;
      await click([...dialog.querySelectorAll("label")].find((label) => label.textContent?.includes("Shared:"))?.querySelector("input"));
      await click(button(dialog, "Next"));
      await click(button(dialog, "Next"));
      await click(button(dialog, "Start"));
      expect(sent.find((entry) => entry.payload["action"] === "connect")?.payload).toMatchObject({ via: "paste" });
      const field = labelled(dialog, "Address you landed on after signing in");
      await type(field, "http://127.0.0.1:8765/oauth/callback?state=s&code=c");
      await click(button(dialog, "Finish"));
      expect(sent.find((entry) => entry.payload["action"] === "connect-finish")?.payload).toEqual({
        action: "connect-finish",
        flowId: "flow-1",
        address: "http://127.0.0.1:8765/oauth/callback?state=s&code=c",
        workspaceId: "default",
      });
      expect((field as HTMLInputElement).value).toBe("");
      await act(async () => {
        vi.advanceTimersByTime(2_100);
      });
      await settle();
      await settle();
      expect(sent.find((entry) => entry.payload["action"] === "sharing")?.payload).toMatchObject({
        accountId: "mcp.cal",
        sharing: "shared",
      });
      expect(dialog.textContent).toContain("Connected Calendar as you@example.com.");
      // Signed in, its tools are listed at once, so the review opens on them.
      expect(sent.find((entry) => entry.payload["action"] === "test")?.payload).toMatchObject({
        appId: "calendar-app",
        accountId: "mcp.cal",
      });
      // Step 4 is its tools' review: it opens that account's review.
      expect(dialog.textContent).toContain("4. Review tools");
      await click(button(dialog, "Review its tools"));
      expect(
        sent.some((entry) => entry.command === "mcp" && entry.payload["action"] === "show" && entry.payload["pluginId"] === "mcp.cal"),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a code and state typed separately, says what Finish grants, and marks a refused paste", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const ready = app({ clientSetup: { provider: "example", title: "Your client", steps: [], ready: true } });
    const { client, sent } = owner([ready]);
    const refusing: SettingsClient = {
      request: async (command, payload) =>
        (payload as Record<string, unknown>)["action"] === "connect-finish"
          ? (sent.push({ command, payload: payload as Record<string, unknown> }),
            { ok: false, error: { code: "INVALID_INPUT", message: "That address belongs to another sign-in." } } as ClientResponse)
          : client.request(command, payload),
    };
    const view = await mount(<Harness client={refusing} start={{ appId: "calendar-app", connect: true }} moves={[]} opened={[]} />);
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click(button(dialog, "Next"));
    await click(button(dialog, "Next"));
    await click(button(dialog, "Start"));
    expect(dialog.textContent).toContain("Finishing signs in you@example.com, allowing: See and change events on your calendars.");
    expect(button(dialog, "Finish")?.disabled).toBe(true);
    await type(labelled(dialog, "code"), "c 1");
    await type(labelled(dialog, "state"), "s");
    await click(button(dialog, "Finish"));
    expect(sent.find((entry) => entry.payload["action"] === "connect-finish")?.payload["address"]).toBe(
      `${window.location.origin}/oauth/callback?code=c+1&state=s`,
    );
    const field = labelled(dialog, "Address you landed on after signing in") as HTMLInputElement;
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const said = field
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(said).toContain("That address belongs to another sign-in.");
    expect((labelled(dialog, "code") as HTMLInputElement).value).toBe("");
    expect(labelled(dialog, "code")?.getAttribute("aria-describedby")).toBe(`${field.id}-error`);
    // A new attempt starts clean.
    await type(labelled(dialog, "code"), "c2");
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("asks for a client of the person's own when the server registers none, with the redirect to give it", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    // A server whose client registers itself: no client step of its own before the sign-in.
    const { clientSetup: _setup, ...base } = app();
    const server: ConnectableApp = { ...base, auth: { kind: "oauth", client: "registration", scopes: [], stepUp: [] } };
    const { view, sent } = await page([server], { appId: "calendar-app" }, { needsClient: true, status: "pending" });
    await click(button(view, "Reconnect"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    await click(button(dialog, "Sign in to Calendar"));
    expect(dialog.textContent).toContain("Calendar does not register Tavi by itself.");
    expect(dialog.textContent).toContain(`${window.location.origin}/oauth/callback`);
    expect(dialog.querySelector('[role="alert"]')?.textContent ?? "").not.toContain("registers no clients");
    await type(labelled(dialog, "Client id"), " my-client ");
    await click(button(dialog, "Save and sign in"));
    expect(sent.find((entry) => entry.payload["action"] === "configure")?.payload).toMatchObject({
      action: "configure",
      appId: "calendar-app",
      accountId: "mcp.cal",
      values: { clientId: "my-client" },
    });
    await click(button(dialog, "Sign in to Calendar"));
    expect(sent.filter((entry) => entry.payload["action"] === "connect")).toHaveLength(2);
    expect(dialog.textContent).not.toContain("does not register Tavi by itself");
    await axeClean(view);
  });

  it("takes a keyed app's key in its sheet: the steps to get one, the key saved and tested, then its review", async () => {
    const { clientSetup: _setup, ...base } = app();
    const maps: ConnectableApp = {
      ...base,
      auth: {
        kind: "api-key",
        fields: [{ key: "apiKey", label: "API key", type: "credential", required: true, advanced: false }],
        keySteps: [{ text: "Create a key.", link: { label: "Create a key", url: "https://console.example/keys" } }],
      },
    };
    const { view, sent } = await page([maps], { appId: "calendar-app" });
    await click(button(view, "Reconnect"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(dialog.textContent).toContain("Your key");
    expect([...dialog.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toContain("https://console.example/keys");
    expect(button(dialog, "Save and test")?.disabled).toBe(true);
    await type(labelled(dialog, "API key"), "AIza-key");
    await click(button(dialog, "Save and test"));
    expect(sent.find((entry) => entry.payload["action"] === "configure")?.payload).toMatchObject({
      action: "configure",
      appId: "calendar-app",
      accountId: "mcp.cal",
      values: { apiKey: "AIza-key" },
    });
    expect(sent.find((entry) => entry.payload["action"] === "test")?.payload).toMatchObject({ action: "test", accountId: "mcp.cal" });
    expect(sent.some((entry) => entry.payload["action"] === "connect")).toBe(false);
    expect(dialog.textContent).toContain("Connected Calendar");
    await axeClean(view);
  });

  it("asks a keyed app's required address beside its key, and saves both", async () => {
    const { clientSetup: _setup, ...base } = app();
    const home: ConnectableApp = {
      ...base,
      auth: {
        kind: "api-key",
        fields: [{ key: "token", label: "A long-lived access token", type: "credential", required: true, advanced: false }],
      },
      settings: [
        { key: "url", label: "Its MCP address", type: "url", required: true, advanced: false },
        { key: "token", label: "A long-lived access token", type: "credential", required: true, advanced: false },
      ],
    };
    const { view, sent } = await page([home], { appId: "calendar-app" });
    await click(button(view, "Reconnect"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    expect(labelled(dialog, "Its MCP address")).toBeTruthy();
    await type(labelled(dialog, "Its MCP address"), "http://home.local:8123/mcp_server/sse");
    await type(labelled(dialog, "A long-lived access token"), "ha-token");
    await click(button(dialog, "Save and test"));
    expect(sent.find((entry) => entry.payload["action"] === "configure")?.payload).toMatchObject({
      values: { url: "http://home.local:8123/mcp_server/sse", token: "ha-token" },
    });
    await axeClean(view);
  });

  it("says a key is stored encrypted only when the credential store is, and plainly otherwise", async () => {
    const { clientSetup: _setup, ...base } = app();
    const maps: ConnectableApp = {
      ...base,
      auth: { kind: "api-key", fields: [{ key: "apiKey", label: "API key", type: "credential", required: true, advanced: false }] },
    };
    for (const [encryption, words] of [
      ["file", "Stored encrypted, never shown again"],
      ["keychain", "Stored encrypted, never shown again"],
      ["none", "Stored by Tavi, not encrypted, never shown again"],
      [undefined, "Stored by Tavi, never shown again"],
    ] as const) {
      const { view } = await page([maps], { appId: "calendar-app" }, encryption === undefined ? {} : { encryption });
      await click(button(view, "Reconnect"));
      const dialog = view.querySelector("dialog") as HTMLElement;
      expect(labelled(dialog, "API key")?.getAttribute("placeholder")).toBe(words);
      unmountAll();
    }
  });

  it("says a key the server refused at its test was saved but failed, and stays on the key", async () => {
    const { clientSetup: _setup, ...base } = app();
    const maps: ConnectableApp = {
      ...base,
      auth: { kind: "api-key", fields: [{ key: "apiKey", label: "API key", type: "credential", required: true, advanced: false }] },
    };
    const { view } = await page([maps], { appId: "calendar-app" }, { testFails: true });
    await click(button(view, "Reconnect"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    await type(labelled(dialog, "API key"), "wrong");
    await click(button(dialog, "Save and test"));
    expect(dialog.textContent).toContain("The key is saved, but the test failed: the server refused its key (HTTP 403)");
    expect(button(dialog, "Save and test")).toBeDefined();
    expect(dialog.textContent).not.toContain("Connected Calendar");
  });

  it("says a key its server lists the tools without is checked only when a tool is first used, in the sheet and on Test", async () => {
    const { clientSetup: _setup, ...base } = app();
    const maps: ConnectableApp = {
      ...base,
      name: "Maps",
      auth: { kind: "api-key", fields: [{ key: "apiKey", label: "API key", type: "credential", required: true, advanced: false }] },
    };
    const { view } = await page([maps], { appId: "calendar-app" }, { keyUnchecked: true });
    await click(button(view, "Reconnect"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    await type(labelled(dialog, "API key"), "any-key");
    await click(button(dialog, "Save and test"));
    expect(dialog.querySelector("[role='status']")?.textContent).toBe("Saved the key; Maps listed its tools.");
    expect(dialog.textContent).toContain(
      "Maps lists its tools without checking the key, so a wrong key shows only when Tavi first uses a tool.",
    );
    await click(button(dialog, "Later"));
    await click(button(view, "Test"));
    expect(view.textContent).toContain("you@example.com listed its tools; the key is checked when a tool is first used.");
    expect(view.textContent).not.toContain("answered.");
  });

  it("keeps focus in the sheet as its steps change, on each step's first item", async () => {
    const { view } = await page([app()], { appId: "calendar-app" });
    await click(button(view, "Reconnect"));
    const dialog = view.querySelector("dialog") as HTMLElement;
    // Set up your client opens on its first console step's link, not on a Copy button below it.
    expect(document.activeElement?.textContent).toBe("Create a client");
    await click(button(dialog, "Back"));
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.querySelector("li[aria-current='step']")?.textContent).toContain("What it can do");
    await click(button(dialog, "Next"));
    expect(document.activeElement?.textContent).toBe("Create a client");
  });

  it("reconnects an account without changing who may use it", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const own = app({
        trust: { output: "untrusted", source: "mcp", confidentiality: "public" },
        clientSetup: { provider: "example", title: "Your client", steps: [], ready: true },
      });
      const { view, sent } = await page([own], { appId: "calendar-app" });
      await click(button(view, "Reconnect"));
      const dialog = view.querySelector("dialog") as HTMLElement;
      await click(button(dialog, "Sign in to Calendar"));
      expect(sent.find((entry) => entry.payload["action"] === "connect")?.payload).toMatchObject({ accountId: "mcp.cal" });
      await act(async () => {
        vi.advanceTimersByTime(2_100);
      });
      await settle();
      await settle();
      expect(dialog.textContent).toContain("Connected Calendar as you@example.com.");
      expect(sent.some((entry) => entry.payload["action"] === "sharing")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("what the page keeps current and says", () => {
  it("re-reads the list when a plugin is installed elsewhere, and says once that an app stopped working", async () => {
    const region = document.createElement("div");
    region.id = "announcer";
    document.body.append(region);
    try {
      const apps: ConnectableApp[] = [app()];
      const { client, sent } = owner(apps);
      const at = (revision: number) => (
        <InWorkspace client={client} workspaceId="default">
          <ConnectedApps onOpen={() => undefined} where={{}} onWhere={() => undefined} revision={revision} />
        </InWorkspace>
      );
      const view = await mount(at(1));
      const lists = () => sent.filter((entry) => entry.payload["action"] === "list").length;
      expect(lists()).toBe(1);
      expect(region.textContent).toBe("");
      apps.splice(0, 1, app({ health: "error" }), app({ appId: "notes-app", name: "Notes" }));
      await rerender(at(2));
      await settle();
      expect(lists()).toBe(2);
      expect(view.textContent).toContain("Notes");
      expect(region.textContent).toBe("Calendar stopped working.");
    } finally {
      region.remove();
    }
  });

  it("shows a channel account's setup notes and its link, opening apart from the canvas", async () => {
    const withSetup = app({
      accounts: [
        {
          ...app().accounts[0]!,
          setup: {
            lines: ["Public Bot is on: turn it off."],
            link: { label: "Invite the bot to a server", url: "https://discord.com/oauth2/authorize?client_id=1" },
          },
        },
      ],
    });
    const { view } = await page([withSetup], { appId: "calendar-app" });
    const setup = rowIn(view, "Left to do at the service");
    expect(setup.textContent).toContain("Public Bot is on: turn it off.");
    const link = setup.querySelector("a");
    expect(link?.textContent).toBe("Invite the bot to a server");
    expect(link?.getAttribute("href")).toBe("https://discord.com/oauth2/authorize?client_id=1");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("marks an author's summary and access as theirs, and names the apps one sign-in also connects", async () => {
    const theirs = app({
      source: { kind: "plugin", pluginIds: ["acme.cal"], verified: "reviewed", isolation: "sandboxed" },
      accounts: [{ ...app().accounts[0]!, keptBy: ["Mail"] }],
    });
    const { view } = await page([theirs], { appId: "calendar-app" });
    expect(view.querySelector("[data-source=author]")?.textContent).toBe(
      "Its author says: “Read your schedule and add events, asking first.”",
    );
    expect(view.textContent).toContain("Access it asks for, in its author's words");
    expect(view.textContent).toContain("The same sign-in also connects Mail.");
    unmountAll();
    const ours = await page([app()], { appId: "calendar-app" });
    expect(ours.view.querySelector("[data-source=author]")).toBeNull();
  });

  it("quotes no author for a line Tavi wrote, and offers no Reconnect for a server with nothing to sign in to", async () => {
    const notes = app({
      appId: "notes",
      name: "notes",
      summary: "A local MCP server (notes)",
      summaryByTavi: true,
      source: { kind: "mcp", pluginIds: ["mcp.notes"], verified: "reviewed", isolation: "sandboxed" },
      auth: { kind: "none" },
    });
    const { view } = await page([notes], { appId: "notes" });
    expect(view.querySelector("[data-source=author]")).toBeNull();
    expect(view.textContent).toContain("A local MCP server (notes)");
    expect(view.textContent).not.toContain("Its author says");
    expect([...view.querySelectorAll("button")].map((each) => each.textContent)).not.toContain("Reconnect");
    expect([...view.querySelectorAll("button")].map((each) => each.textContent)).toContain("Test");
  });
});

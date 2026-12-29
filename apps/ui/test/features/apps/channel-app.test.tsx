// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import type { ChannelConnectionView, ChannelDescriptor, ChannelsListAnswer, ConnectableApp } from "@tavi/contracts";
import { ChannelSheet } from "../../../src/features/apps/ChannelSheet.js";
import { ConnectedApps } from "../../../src/features/apps/ConnectedApps.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { close, offeredWords, open, pick, selected } from "../../pick.js";
import { calendarReach } from "../../support/apps.js";
import { clickSettled, fill as fillIn, mountSettled as mountView, settle, unmountAll } from "../../support/dom.js";
import { choose, groupOf, rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A channel's page among the apps: who may write there, its rooms, its settings, a test message, and its removal. */

/** The page the test last mounted: what `field` reads. */
let host: HTMLElement;
/** The other pages of Settings that were asked for. */
let opened: string[] = [];

/** A channel no page was written for: its form comes from this descriptor alone. */
const pager: ChannelDescriptor = {
  providerId: "pager",
  label: "Pager",
  kind: "sms",
  description: "Pages people.",
  settings: [
    { key: "region", label: "Region", type: "choice", choices: ["eu", "us"], required: true, default: "eu" },
    { key: "from", label: "Sender number", type: "string" },
  ],
  auth: { kind: "secrets", fields: [{ key: "apiKey", label: "API key" }] },
  sender: { label: "Phone number", placeholder: "+15550100", pattern: "\\+\\d+", normalize: "e164", authentication: "provider" },
  target: { label: "Phone number", placeholder: "+15550100", pattern: "\\+\\d+", normalize: "e164" },
};
const letters: ChannelDescriptor = {
  ...pager,
  providerId: "letters",
  label: "Letters",
  kind: "email",
  sender: { ...pager.sender, label: "Address", authentication: "per-message" },
};
const list: ChannelsListAnswer = {
  connections: [
    {
      connectionId: "pager-1",
      providerId: "pager",
      label: "Pager",
      workspaceId: "default",
      accountIdentity: "Pager",
      settings: { region: "us" },
      secretsStored: { apiKey: true },
      enabled: true,
      authState: "none",
      status: { state: "running", lastInboundAt: "2026-10-09T10:00:00.000Z", lastError: "chat not found" },
    },
    {
      connectionId: "letters-1",
      providerId: "letters",
      label: "Letters",
      workspaceId: "default",
      accountIdentity: "Letters",
      settings: {},
      secretsStored: { apiKey: true },
      enabled: true,
      authState: "none",
      status: { state: "running" },
    },
  ],
  oauthClients: {},
  credentialsEncrypted: true,
  ingress: { host: "127.0.0.1", port: 8025 },
};

const ana = {
  connectionId: "pager-1",
  externalSenderId: "+15550100",
  workspaceId: "default",
  principalId: "ana",
  displayName: "Ana",
  approvedBy: "local settings operator",
  createdAt: "2026-10-09T10:00:00.000Z",
};

/** The app the owner makes of a channel's connections. */
const appOf = (
  { providerId, label }: { readonly providerId: string; readonly label: string },
  connections: readonly ChannelConnectionView[],
): ConnectableApp => ({
  appId: providerId,
  name: label,
  summary: "A channel.",
  category: "chat",
  source: { kind: "channel", pluginIds: [], verified: "built-in", isolation: "in-process" },
  auth: { kind: "api-key", fields: [] },
  tools: [],
  ...calendarReach,
  accounts: connections
    .filter((connection) => connection.providerId === providerId)
    .map((connection) => ({
      accountId: connection.connectionId,
      label: connection.label,
      owner: { kind: "owner" },
      health: "ready",
      grantedScopes: [],
      missingScopes: [],
      expiresWeekly: false,
      workspaces: ["default"],
      people: false,
      sharing: "shared",
      readOnly: true,
    })),
  health: "ready",
  repairs: [],
  warnings: [],
});

type Answers = Readonly<Record<string, unknown>>;
interface Refusal {
  readonly refusal?: unknown;
}

/** The page of `channel`, whose connections `answers` lists; every channel request but its reads is kept. */
async function mount(
  answers: Answers = {},
  channel: { readonly providerId: string; readonly label: string } = pager,
  where: { readonly rooms?: boolean } = {},
) {
  const writes: Record<string, unknown>[] = [];
  const all: Answers = {
    catalog: { channels: [pager, letters] },
    list,
    people: { people: [], household: [] },
    save: { connectionId: "pager-1" },
    test: { status: "accepted" },
    "remove-preview": {
      retention: "keep",
      conversations: 0,
      messages: 0,
      files: 0,
      tasks: [],
      moreTasks: 0,
      routineTargets: [],
      heartbeats: 0,
    },
    ...answers,
  };
  const client: SettingsClient = {
    request: async (command, payload) => {
      const input = payload as Record<string, unknown>;
      const action = input["action"] as string;
      if (command === "apps") {
        const { connections } = (typeof all["list"] === "function" ? all["list"]() : all["list"]) as ChannelsListAnswer;
        if (action === "show") return { ok: true, result: { app: appOf(channel, connections) } } as never;
        if (action === "activity") return { ok: true, result: { activity: { rows: [], readsListed: true } } } as never;
        return { ok: true, result: { apps: [] } } as never;
      }
      writes.push(command === "channels" ? input : { command, ...input });
      const answer = all[command === "channels" ? action : command];
      const said = (typeof answer === "function" ? answer() : answer) as Refusal | undefined;
      if (said?.refusal !== undefined) return { ok: false, error: said.refusal } as never;
      return { ok: true, result: said ?? { ok: true } } as never;
    },
  };
  opened = [];
  host = await mountView(
    <InWorkspace client={client} workspaceId="default">
      <ConnectedApps
        where={{ appId: channel.providerId, ...where }}
        onWhere={(where) => opened.push(JSON.stringify(where))}
        onOpen={(view, sub) => opened.push([view, sub].filter((part) => part !== undefined).join("/"))}
      />
    </InWorkspace>,
  );
  return writes;
}
const field = <T extends Element = HTMLInputElement>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)!;
const fill = async (label: string, value: string) => await fillIn(field(label), value);
/** A click on what is called `label`. */
const click = async (label: string) => await clickSettled(field(label));
/** A click on the button that says `words`: in the dialog on top when one is open. */
const press = async (words: string) => {
  const scope = [...host.querySelectorAll("dialog")].at(-1) ?? host;
  await clickSettled([...scope.querySelectorAll("button")].find((button) => button.textContent === words));
};
/** Opens what the row called `name` opens. */
const openRow = async (name: string) => await clickSettled(rowIn(host, name).querySelector("button") ?? rowIn(host, name));
async function submit(form: Element) {
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await settle();
}
/** The one connection of a channel, as `pager-1` is but for `over`. */
const connected = (over: Partial<ChannelConnectionView>): ChannelsListAnswer => ({
  ...list,
  connections: [{ ...list.connections[0]!, ...over }],
});
/** A channel that signs in, with an app of its author's or of the person's own. */
const inbox = (source: "operator" | "plugin"): ChannelDescriptor => ({
  ...pager,
  providerId: "inbox",
  label: "Inbox",
  settings: [],
  auth: {
    kind: "oauth2",
    oauth: {
      authorizeUrl: "https://a.example.com/a",
      tokenUrl: "https://a.example.com/t",
      scopes: [],
      pkce: true,
      client: source === "operator" ? { source } : { source, clientId: "shipped" },
      redirect: "loopback-any-port",
      tokenAuthMethod: "none",
    },
  },
});
const INBOX: Partial<ChannelConnectionView> = {
  connectionId: "inbox-1",
  providerId: "inbox",
  label: "Inbox",
  accountIdentity: "Inbox",
  settings: {},
  secretsStored: {},
  authState: "none",
};
/** A channel with rooms. */
const grouped: ChannelDescriptor = {
  ...pager,
  providerId: "huddle",
  label: "Huddle",
  kind: "chat",
  groups: { unboundSenders: "drop", unlistedRooms: "drop", defaultTrigger: ["mention"] },
};
const HUDDLE = { catalog: { channels: [grouped] }, list: connected({ connectionId: "huddle-1", providerId: "huddle", label: "Huddle" }) };

it("shows a channel's rows from its descriptor: who may write, its settings, a test; and rooms or an address only where it has them", async () => {
  await mount({ people: { people: [ana, { ...ana, externalSenderId: "+15550102" }], household: [] } });
  expect(rowNames(host).slice(0, 4)).toEqual(["Pager", "Who may write to Tavi here", "Name, account and keys", "Test message"]);
  expect(rowIn(host, "Who may write to Tavi here").textContent).toContain("Ana");
  // One person, however many senders are theirs.
  expect(rowIn(host, "Who may write to Tavi here").textContent).toContain("1 person");
  await openRow("Who may write to Tavi here");
  expect(opened).toEqual(["people"]);
  // When it last took a message in; why its last send failed is for the Details of its fix.
  expect(rowIn(host, "Pager").textContent).toMatch(/Last message in /);
  unmountAll();
  await mount({}, letters);
  expect(rowIn(host, "Who may write to Tavi here").textContent).toContain("It answers no one until you let somebody write.");
  unmountAll();
  await mount({ catalog: { channels: [{ ...grouped, ingress: [{ id: "events" }] }] }, list: HUDDLE.list }, grouped);
  expect(rowNames(host)).toContain("Rooms");
  await openRow("Address for incoming messages");
  expect(opened).toEqual(["apps/incoming"]);
});

it("says nothing of who may write where that could not be read, and tests nothing on a channel that is not running", async () => {
  await mount({
    people: { refusal: { code: "UNAVAILABLE", message: "the store is busy" } },
    list: connected({ status: { state: "failed", detail: "getMe failed" } }),
  });
  expect(rowNames(host)).not.toContain("Who may write to Tavi here");
  expect(rowIn(host, "Test message").querySelector("button")?.disabled).toBe(true);
  expect(rowIn(host, "Test message").textContent).toContain("Once it is running");
});

it("turns a channel off and keeps the rest of it", async () => {
  const writes = await mount();
  await openRow("Pause this app");
  expect(writes.find((write) => write["action"] === "save")).toEqual({
    action: "save",
    workspaceId: "default",
    connectionId: "pager-1",
    providerId: "pager",
    label: "Pager",
    enabled: false,
    settings: { region: "us" },
  });
  expect(host.textContent).toContain("Pager is off.");
});

it("edits a connection from its descriptor: saved settings shown, secrets masked and sent only when entered", async () => {
  const writes = await mount();
  await openRow("Name, account and keys");
  expect(field("Region").textContent).toContain("us");
  expect(field("API key").className).toBe("secret");
  expect(field("API key").placeholder).toBe("Saved");
  await fill("Sender number", "+15550199");
  await submit(host.querySelector("dialog form")!);
  expect(writes.find((write) => write["action"] === "save")).toEqual({
    action: "save",
    workspaceId: "default",
    connectionId: "pager-1",
    providerId: "pager",
    label: "Pager",
    enabled: true,
    settings: { region: "us", from: "+15550199" },
  });
  expect(host.textContent).toContain("Pager saved and applied.");
});

it("adds a connection of any installed channel, the owner filling in its defaults, with the secret entered", async () => {
  const writes: Record<string, unknown>[] = [];
  const answers: Answers = {
    catalog: { channels: [pager] },
    list,
    people: { people: [], household: [] },
    save: { connectionId: "pager-2" },
    probe: { ok: true },
  };
  const client: SettingsClient = {
    request: async (_command, payload) => {
      const input = payload as Record<string, unknown>;
      writes.push(input);
      return { ok: true, result: answers[input["action"] as string] ?? { ok: true } } as never;
    },
  };
  const done: string[] = [];
  host = await mountView(
    <InWorkspace client={client} workspaceId="default">
      <ChannelSheet
        client={client}
        workspaceId="default"
        providerId="pager"
        name="Pager"
        onClose={() => undefined}
        onDone={(id) => done.push(id)}
      />
    </InWorkspace>,
  );
  const [key] = [...host.querySelectorAll("dialog input")].slice(-1);
  await fillIn(key, "  fake-key ");
  await submit(host.querySelector("dialog form")!);
  expect(writes.find((write) => write["action"] === "save")).toMatchObject({
    providerId: "pager",
    enabled: true,
    settings: {},
    secrets: { apiKey: "fake-key" },
  });
  await press("Done");
  expect(done).toEqual(["pager-2"]);
});

it("saves an app of the person's own for a channel that needs one, with no redirect port to keep", async () => {
  const writes = await mount(
    {
      catalog: { channels: [inbox("operator")] },
      list: { ...connected(INBOX), oauthClients: { inbox: { source: "operator", own: false, ready: false } } },
    },
    inbox("operator"),
  );
  await openRow("Name, account and keys");
  expect(host.querySelector('[aria-label="OAuth redirect port"]')).toBeNull();
  await fill("OAuth client ID", "my-client");
  await fill("OAuth client secret", "my-secret");
  expect(field("OAuth client secret").className).toBe("secret");
  await press("Save OAuth app");
  expect(writes.filter((write) => write["action"] === "oauth-client")).toEqual([
    { action: "oauth-client", providerId: "inbox", clientId: "my-client", clientSecret: "my-secret" },
  ]);
  // Enter in the app's fields saves the app, not the connection.
  await submit(field("OAuth client ID").closest("form")!);
  expect(writes.filter((write) => write["action"] === "save")).toEqual([]);
});

it("offers another app in place of one a channel ships, and to forget it again", async () => {
  const writes = await mount(
    {
      catalog: { channels: [inbox("plugin")] },
      list: { ...connected(INBOX), oauthClients: { inbox: { source: "plugin", own: true, ready: true } } },
    },
    inbox("plugin"),
  );
  await openRow("Name, account and keys");
  expect(host.textContent).toContain("Connects through your own OAuth app.");
  expect([...host.querySelectorAll("button")].some((button) => button.textContent === "Use a different OAuth app")).toBe(true);
  await press("Forget my OAuth app");
  expect(writes).toContainEqual({ action: "oauth-client-clear", providerId: "inbox" });
});

it("signs a saved OAuth connection in through a window of its own, and says who it connected as once the owner does", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const windows: unknown[] = [];
    vi.spyOn(window, "open").mockImplementation((...args: unknown[]) => {
      windows.push(args);
      return null;
    });
    const writes = await mount(
      {
        catalog: { channels: [inbox("plugin")] },
        list: { ...connected(INBOX), oauthClients: { inbox: { source: "plugin", own: false, ready: true } } },
        "oauth-start": { flowId: "00000000-0000-4000-8000-000000000002", authorizeUrl: "https://a.example.com/a?state=s" },
        "oauth-status": { state: "connected", accountIdentity: "bo@example.com" },
      },
      inbox("plugin"),
    );
    await openRow("Name, account and keys");
    await press("Connect with Inbox");
    expect(writes).toContainEqual({
      action: "oauth-start",
      workspaceId: "default",
      connectionId: "inbox-1",
      origin: window.location.origin,
    });
    expect(windows[0]).toEqual(["https://a.example.com/a?state=s", "_blank", "popup,noopener,noreferrer,width=560,height=720"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(host.textContent).toContain("Connected as bo@example.com.");
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("asks for credential encryption before an OAuth connection can be signed in, and turns it on in place", async () => {
  let encrypted = false;
  const writes = await mount(
    {
      catalog: { channels: [inbox("plugin")] },
      list: () => ({
        ...connected(INBOX),
        oauthClients: { inbox: { source: "plugin", own: false, ready: true } },
        credentialsEncrypted: encrypted,
      }),
      credentials: () => {
        encrypted = true;
        return { undecryptable: ["old.key"], unencrypted: [] };
      },
    },
    inbox("plugin"),
  );
  await openRow("Name, account and keys");
  const offersSignIn = () => [...host.querySelectorAll("button")].some((button) => button.textContent === "Connect with Inbox");
  expect(offersSignIn()).toBe(false);
  await press("Encrypt stored keys");
  expect(writes).toContainEqual({ command: "credentials", action: "encrypt" });
  expect(host.textContent).toContain("Stored keys are encrypted.");
  expect(host.textContent).toContain("cannot be read with this computer's encryption key: old.key");
  // Encrypted now, the dialog offers the sign-in.
  expect(offersSignIn()).toBe(true);
});

it("removes a connection whose channel is no longer installed, offering no change of it", async () => {
  const fax = { providerId: "fax", label: "Fax" };
  const writes = await mount(
    { list: connected({ connectionId: "fax-1", ...fax, status: { state: "failed", detail: "provider missing" } }) },
    fax,
  );
  expect(rowNames(host)).not.toContain("Name, account and keys");
  expect(rowNames(host)).not.toContain("Pause this app");
  await choose(host, "Fax", "Remove…");
  expect(writes.some((write) => write["action"] === "delete")).toBe(false);
  await press("Remove connection");
  expect(writes).toContainEqual({ action: "delete", workspaceId: "default", connectionId: "fax-1" });
  // Its last account: the page goes with it.
  expect(opened).toEqual(["{}"]);
});

it("asks before a sign-out, naming the app that keeps the sign-in, and says so once done", async () => {
  const writes = await mount(
    {
      catalog: { channels: [inbox("operator")] },
      list: {
        ...connected({ ...INBOX, authState: "connected", keptBy: ["Google Calendar"] }),
        oauthClients: { inbox: { source: "operator", own: true, ready: true } },
      },
      "oauth-disconnect": { ok: true, keptBy: ["Google Calendar"] },
    },
    inbox("operator"),
  );
  await openRow("Name, account and keys");
  await press("Disconnect");
  // Nothing is signed out until it is confirmed.
  expect(writes.some((write) => write["action"] === "oauth-disconnect")).toBe(false);
  expect(host.textContent).toContain(
    "Google Calendar stays connected; the provider will still list Tavi under your account until you disconnect it too.",
  );
  await press("Disconnect");
  expect(writes).toContainEqual({ action: "oauth-disconnect", workspaceId: "default", connectionId: "inbox-1" });
  expect(host.textContent).toContain("Google Calendar keeps its sign-in.");
});

/** A room of the group channel, as the operator listed it. */
const room = (conversationId: string, label: string, over: Record<string, unknown> = {}) => ({
  connectionId: "huddle-1",
  conversationId,
  workspaceId: "default",
  label,
  trigger: ["mention"],
  members: "bound",
  context: "off",
  introState: "sent",
  createdAt: "2026-10-18T09:00:00.000Z",
  updatedAt: "2026-10-18T09:00:00.000Z",
  ...over,
});
const inHuddle = { workspaceId: "default", connectionId: "huddle-1" };
const bob = { ...ana, connectionId: "huddle-1", externalSenderId: "u-bob", principalId: "bob", displayName: "Bob" };
/** The page of the channel's rooms. */
const mountRooms = (answers: Answers) => mount({ ...HUDDLE, ...answers }, grouped, { rooms: true });
const NO_ROOMS = { rooms: [], candidates: [], waiting: [], drops: {} };

it("opens the rooms of a group channel as a page of their own, which leads back to the app", async () => {
  await mount({ ...HUDDLE }, grouped);
  const link = rowIn(host, "Rooms");
  expect((link.closest("a") ?? link.querySelector("a"))?.getAttribute("href")).toBe("/settings/apps/huddle/rooms");
  await clickSettled(link.closest("a") ?? link.querySelector("a"));
  expect(opened).toEqual([JSON.stringify({ appId: "huddle", rooms: true })]);
  unmountAll();
  await mountRooms({ rooms: NO_ROOMS, grants: { grants: [] } });
  expect(host.querySelector("h1")?.textContent).toBe("Rooms");
  expect(rowNames(host)).toEqual(["No rooms yet", "Add a room", "Nothing differs", "Add an exception"]);
  // Nowhere to make an exception for yet.
  expect(rowIn(host, "Add an exception").querySelector("button")?.disabled).toBe(true);
  await clickSettled(host.querySelector(".back-link"));
  expect(opened).toEqual([JSON.stringify({ appId: "huddle" })]);
  unmountAll();
  await mount({}, letters, { rooms: true });
  expect(host.textContent).toContain("This channel has no rooms.");
});

it("turns a room's reading along on, and takes back what differs there, by the names a person knows", async () => {
  const grant = {
    grantId: "grant-1",
    workspaceId: "default",
    connectionId: "huddle-1",
    scopeKind: "room",
    scopeId: "room-7",
    toolId: "web_search",
    mode: "deny",
    createdBy: "operator",
    createdAt: "2026-10-18T09:00:00.000Z",
    inForce: true,
  };
  const writes = await mountRooms({
    people: { people: [bob], household: [] },
    rooms: { ...NO_ROOMS, rooms: [room("room-7", "Game night")] },
    grants: {
      grants: [
        grant,
        { ...grant, grantId: "grant-2", scopeKind: "contact", scopeId: "u-bob", toolId: "fs.write", mode: "allow" },
        {
          ...grant,
          grantId: "grant-3",
          scopeKind: "contact",
          scopeId: "u-gone",
          toolId: "x.y",
          inForce: false,
          revokedAt: grant.createdAt,
        },
      ],
    },
  });
  expect(rowIn(host, "Game night").textContent).toContain("reads only the message that addresses Tavi");
  await click("Read along in Game night");
  expect(writes).toContainEqual({ action: "rooms", ...inHuddle, op: "set", conversationId: "room-7", context: "recent" });
  const [denied, allowed, gone] = rowNames(groupOf(host, "What Tavi may do there"));
  expect(rowIn(host, denied!).textContent).toContain("In Game night");
  expect(rowIn(host, denied!).textContent).toContain("Never");
  expect(rowIn(host, allowed!).textContent).toContain("In the one-to-one chat with Bob");
  expect(rowIn(host, allowed!).textContent).toContain("Allowed, after it asks");
  // Neither the id of a tool nor of a person stands outside Details.
  expect([denied, allowed]).not.toContain("web_search");
  expect(rowIn(host, gone!).textContent).toContain("Taken back");
  expect(rowIn(host, gone!).textContent).toContain("somebody you no longer allow");
  await click(`Take back: ${denied!}`);
  expect(writes).toContainEqual({ action: "grants", ...inHuddle, op: "revoke", grantId: "grant-1" });
  expect(host.textContent).toContain("Taken back, from the chat's next turn.");
});

it("makes an exception for a room or a person, picked by name: a room is only ever refused something", async () => {
  const writes = await mountRooms({
    people: { people: [bob, ana], household: [] },
    rooms: { ...NO_ROOMS, rooms: [room("room-7", "Game night")] },
    grants: { grants: [] },
  });
  await click("Add… Add an exception");
  await open(field("Where"));
  // Whoever may write on another connection is not offered here.
  expect(offeredWords()).toEqual(["Choose a room or a person…", "The room Game night", "One-to-one with Bob"]);
  await close();
  await pick(field("Where"), "room:room-7");
  expect(field("Permission")).toBeNull();
  await pick(field("Where"), "contact:u-bob");
  expect(selected(field("Permission"))).toBe("deny");
  await pick(field("Permission"), "allow");
  await open(field("What it is about"));
  // Only what chats are held back from can be allowed.
  expect(offeredWords()).toHaveLength(1 + 5);
  await close();
  await pick(field("What it is about"), "fs.write");
  await submit(host.querySelector("dialog form")!);
  expect(writes).toContainEqual({
    action: "grants",
    ...inHuddle,
    op: "add",
    scopeKind: "contact",
    scopeId: "u-bob",
    toolId: "fs.write",
    mode: "allow",
  });
  expect(host.querySelector("dialog")).toBeNull();
  await click("Add… Add an exception");
  await pick(field("Where"), "room:room-7");
  await fillIn(
    [...host.querySelectorAll("dialog label")].find((label) => label.textContent?.startsWith("Tool"))?.querySelector("input") ??
      [...host.querySelectorAll<HTMLInputElement>("dialog input")].at(-1),
    "calendar.create",
  );
  await submit(host.querySelector("dialog form")!);
  expect(writes).toContainEqual({
    action: "grants",
    ...inHuddle,
    op: "add",
    scopeKind: "room",
    scopeId: "room-7",
    toolId: "calendar.create",
    mode: "deny",
  });
});

it("lists a group channel's rooms with their trigger and health, adds one from the platform's list or those waiting, and removes one", async () => {
  const writes = await mountRooms({
    rooms: {
      rooms: [room("room-7", "Game night", { trigger: ["mention", "reply"] }), room("room-8", "Old room", { introState: "pending" })],
      candidates: [
        { id: "room-7", name: "game-night" },
        { id: "room-9", name: "carpool", place: "School" },
      ],
      waiting: [{ conversationId: "room-10", by: "mark", how: "added", at: "2026-10-18T09:00:00.000Z", roomName: "lobby" }],
      drops: { "not-addressed": 3, bot: 1 },
      details: { "room-7": "the bot lacks a permission it needs in this room" },
    },
    grants: { grants: [] },
  });
  expect(rowIn(host, "Game night").textContent).toContain("Answers when they mention me or reply to one of my messages");
  expect(rowIn(host, "Game night").textContent).toContain("Its last message was refused: the bot lacks a permission it needs in this room");
  expect(rowIn(host, "Old room").textContent).toContain(
    "Its introduction was not sent: Tavi tries again the next time the room is listed with the connection open.",
  );
  expect(rowIn(host, "Messages left out").textContent).toContain("4");
  await openRow("Add a room");
  await open(field("Room"));
  // The picker offers only the platform's rooms not listed yet.
  expect(offeredWords()).toEqual(["Choose a room…", "carpool (School)"]);
  await close();
  await pick(field("Room"), "room-9");
  // It is called as the platform calls it, and never by its id.
  await submit(host.querySelector("dialog form")!);
  expect(writes).toContainEqual({ action: "rooms", ...inHuddle, op: "add", conversationId: "room-9", label: "carpool" });
  await click("Add lobby as a room");
  expect(field("Room")).toBeNull();
  const name = host.querySelector<HTMLInputElement>("dialog input");
  expect(name?.value).toBe("lobby");
  await fillIn(name!, "");
  await submit(host.querySelector("dialog form")!);
  expect(writes.some((write) => write["conversationId"] === "room-10")).toBe(false);
  await fillIn(name!, "The lobby");
  await submit(host.querySelector("dialog form")!);
  expect(writes).toContainEqual({ action: "rooms", ...inHuddle, op: "add", conversationId: "room-10", label: "The lobby" });
  await choose(host, "lobby", "Leave lobby");
  expect(writes).toContainEqual({ action: "rooms", ...inHuddle, op: "leave", conversationId: "room-10" });
  await choose(host, "Old room", "Remove room Old room");
  expect(writes).toContainEqual({ action: "rooms", ...inHuddle, op: "remove", conversationId: "room-8" });
});

it("says that the rooms or the people could not be read, and nothing false of them", async () => {
  const busy = { refusal: { code: "UNAVAILABLE", message: "the store is busy" } };
  const never = { grantId: "g1", scopeKind: "room", scopeId: "room-7", toolId: "reminders.create", mode: "deny", inForce: true };
  await mountRooms({ rooms: busy, grants: { grants: [never] } });
  expect(host.textContent).toContain("the store is busy");
  expect(host.textContent).not.toContain("Loading…");
  expect(host.textContent).not.toContain("a room no longer listed");
  await mountRooms({
    people: busy,
    rooms: { ...NO_ROOMS, rooms: [room("room-7", "Game night")] },
    grants: { grants: [{ ...never, scopeKind: "contact", scopeId: "42" }] },
  });
  expect(host.textContent).toContain("somebody whose name could not be read");
  expect(host.textContent).not.toContain("somebody you no longer allow");
});

it("adds a room by its id where the platform lists none, and keeps the dialog open on what was refused", async () => {
  let refuse = false;
  const writes = await mountRooms({
    rooms: () => (refuse ? { refusal: { code: "X", message: "no such room" } } : NO_ROOMS),
    grants: { grants: [] },
  });
  await openRow("Add a room");
  refuse = true;
  const [id, name] = [...host.querySelectorAll<HTMLInputElement>("dialog input")];
  await fillIn(id, "room-9");
  await fillIn(name, "Carpool");
  await submit(host.querySelector("dialog form")!);
  expect(host.querySelector("dialog")?.textContent).toContain("no such room");
  refuse = false;
  await submit(host.querySelector("dialog form")!);
  expect(host.querySelector("dialog")).toBeNull();
  expect(writes.filter((write) => write["op"] === "add").at(-1)).toEqual({
    action: "rooms",
    ...inHuddle,
    op: "add",
    conversationId: "room-9",
    label: "Carpool",
  });
});

it("removing a purging channel's connection says what goes in 24 hours, how to export first, and the targets that go too", async () => {
  const answers: Answers = {
    "remove-preview": {
      retention: "purge-on-remove",
      conversations: 2,
      messages: 9,
      files: 1,
      notes: 4,
      tasks: ["task-1"],
      moreTasks: 0,
      routineTargets: ["t-1"],
      heartbeats: 1,
    },
  };
  const writes = await mount(answers, pager);
  await choose(host, "Pager", "Remove…");
  expect(host.textContent).toContain(
    "In 24 hours Tavi erases what it brought in, as its channel's terms require: 2 conversations, 9 messages, 1 file and 4 chat notes its chats taught.",
  );
  expect(host.textContent).toContain("tavi tasks history task-1 export");
  expect(host.textContent).toContain("Delivery targets on it go too: routine target t-1 and 1 heartbeat target.");
  expect(writes.some((write) => write["action"] === "delete")).toBe(false);
  await press("Remove and erase");
  expect(writes).toContainEqual({ action: "delete", workspaceId: "default", connectionId: "pager-1" });
});

it("tests to a person allowed on the connection, remembers the last recipient, and offers to allow a sender id it reached", async () => {
  window.localStorage.clear();
  const elsewhere = { ...ana, connectionId: "letters-1", externalSenderId: "+15550111", principalId: "bo", displayName: "Bo" };
  let writes = await mount({ people: { people: [ana, elsewhere], household: [] } });
  await openRow("Test message");
  // Only the people allowed on this connection, the first chosen; the typed target is hidden until asked for.
  await open(field("Test person"));
  expect(offeredWords()).toEqual(["Ana · +15550100", "Another phone number…"]);
  await close();
  expect(field("Test recipient")).toBeNull();
  await submit(host.querySelector("dialog form")!);
  expect(writes).toContainEqual({ action: "test", workspaceId: "default", connectionId: "pager-1", to: "+15550100", direct: true });
  // A sender id typed in and reached: offered to be allowed, and remembered for the next test.
  await pick(field("Test person"), "");
  await fill("Test recipient", "+15550123");
  await submit(host.querySelector("dialog form")!);
  expect(writes).toContainEqual({ action: "test", workspaceId: "default", connectionId: "pager-1", to: "+15550123" });
  expect(host.textContent).toContain("+15550123 is a Phone number too");
  await fillIn(host.querySelector("dialog form:nth-of-type(2) input"), "Cy");
  await submit(host.querySelectorAll("dialog form")[1]!);
  expect(writes).toContainEqual({
    action: "allow",
    workspaceId: "default",
    connectionId: "pager-1",
    sender: "+15550123",
    principalId: "cy",
    name: "Cy",
  });
  expect(host.textContent).toContain("Cy is allowed");
  unmountAll();
  writes = await mount({ people: { people: [ana], household: [] } });
  await openRow("Test message");
  expect(selected(field("Test person"))).toBe("");
  expect(field("Test recipient").value).toBe("+15550123");
});

it("says a refused test and a failed people load, offering no one to allow", async () => {
  window.localStorage.clear();
  await mount({
    people: { refusal: { code: "UNAVAILABLE", message: "the store is busy" } },
    test: { status: "refused", detail: "chat not found" },
  });
  await openRow("Test message");
  expect(host.textContent).toContain("the store is busy");
  expect(field("Test person")).toBeNull();
  await fill("Test recipient", "+15550123");
  await submit(host.querySelector("dialog form")!);
  expect(host.textContent).toContain("The test was refused: chat not found");
  expect(host.textContent).not.toContain("is a Phone number too");
});

it("reads the connections again while the page is open, so a connection's last message stays current (Mac mini tests)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const writes = await mount();
    const lists = () => writes.filter((write) => write["action"] === "list").length;
    const before = lists();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(lists()).toBeGreaterThan(before);
    // Quietly: the page does not flash a loading line over what it shows.
    expect(host.textContent).not.toContain("Loading…");
  } finally {
    vi.useRealTimers();
  }
});

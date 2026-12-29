// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ChannelDescriptor, ChannelsListAnswer } from "@tavi/contracts";
import { newPersonId } from "../../../src/features/settings/ChannelPeople.js";
import { PeopleOnChannels } from "../../../src/features/settings/People.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { close, offeredWords, open, pick, selected } from "../../pick.js";
import { button, clickSettled, fill, mountSettled, pageOf } from "../../support/dom.js";
import { choose, rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** People where nobody signs in: those who may write to Tavi on a channel, and letting one more in by a code. */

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

const PAIRING = "00000000-0000-4000-8000-000000000001";
const writer = (principalId: string, over: Record<string, unknown> = {}) => ({
  connectionId: "pager-1",
  externalSenderId: `+1555${principalId}`,
  workspaceId: "default",
  principalId,
  approvedBy: "local settings operator",
  createdAt: "2026-10-09T10:00:00.000Z",
  ...over,
});
const HOUSEHOLD = [
  { principalId: "operator", name: "Maya" },
  { principalId: "person-1", name: "Sam" },
];

/** The page, whose people are `people`; every request but its reads is kept. A `refusal` is answered until a password is given. */
async function peoplePage(people: Record<string, unknown> = {}, answers: Record<string, unknown> = {}, connections = list.connections) {
  const writes: Record<string, unknown>[] = [];
  const opened: string[] = [];
  const all: Record<string, unknown> = {
    catalog: { channels: [pager, letters] },
    list: { ...list, connections },
    people: { people: [], household: [], ...people },
    pair: { pairingId: PAIRING, code: "ABCDEFGH", expiresAt: "2026-10-09T10:10:00.000Z" },
    pairing: { state: "waiting", connectionId: "pager-1", principalId: "bo" },
    ...answers,
  };
  const client: SettingsClient = {
    request: async (_command, payload) => {
      const input = payload as Record<string, unknown>;
      const action = input["action"] as string;
      if (!["catalog", "list", "people", "pairing"].includes(action)) writes.push(input);
      const answer = all[action] as { readonly refusal?: unknown } | undefined;
      if (answer?.refusal !== undefined && input["password"] === undefined) return { ok: false, error: answer.refusal } as never;
      return { ok: true, result: answer === undefined || answer.refusal !== undefined ? { ok: true } : answer } as never;
    },
  };
  const view = await mountSettled(
    <InWorkspace client={client}>
      <PeopleOnChannels onOpen={(view, sub) => opened.push([view, sub].filter((part) => part !== undefined).join("/"))} />
    </InWorkspace>,
  );
  const page = pageOf(view);
  /** The field of the open dialog called `label`. */
  const field = (label: string): HTMLInputElement | null => {
    const named = [...page.dialog().querySelectorAll("label")].find((one) => one.textContent === label);
    return named === undefined ? null : page.dialog().querySelector(`[id="${named.htmlFor}"]`);
  };
  return {
    view,
    writes,
    opened,
    ...page,
    field,
    pair: async () => await page.press("Pair with a code…: Somebody else"),
    type: async (label: string, text: string) => await fill(field(label), text),
  };
}

describe("People, where nobody signs in", () => {
  it("lists who writes and on which channel, you among them, with what a channel calls them folded away", async () => {
    const { view } = await peoplePage({
      me: "operator",
      people: [
        writer("operator", { displayName: "Maya" }),
        writer("bo"),
        writer("ana", { connectionId: "letters-1", externalSenderId: "ana@example.com" }),
      ],
    });
    expect(rowNames(view)).toEqual(["Maya", "bo", "ana", "Somebody else"]);
    expect(rowIn(view, "Maya").textContent).toContain("You, on Pager");
    expect(rowIn(view, "ana").textContent).toContain("Letters");
    expect(rowIn(view, "ana").querySelector("details")?.textContent).toContain(
      "On Letters they are ana@example.com. Here their ID is ana.",
    );
  });

  it("unlinks somebody once that is sure, saying what it ends", async () => {
    const { view, writes, press, dialog, inDialog } = await peoplePage({ people: [writer("bo", { displayName: "Bo" })] });
    await press("Unlink…: Bo, Pager");
    expect(dialog().textContent).toContain("Stop answering Bo on Pager?");
    await inDialog("Cancel");
    expect(writes).toEqual([]);
    await press("Unlink…: Bo, Pager");
    await inDialog("Unlink…");
    expect(writes).toEqual([{ action: "revoke", workspaceId: "default", connectionId: "pager-1", sender: "+1555bo" }]);
    expect(view.textContent).toContain("Bo is unlinked: new messages there no longer reach Tavi.");
  });

  it("stops trusting a person's unverified messages from their row", async () => {
    const trusted = writer("ana", {
      connectionId: "letters-1",
      externalSenderId: "ana@example.com",
      trustUnverified: { setBy: "local settings operator", setAt: "2026-10-09T00:00:00.000Z" },
    });
    const { view, writes } = await peoplePage({ people: [trusted] });
    expect(rowIn(view, "ana").textContent).toContain("Messages that fail the channel's checks are let through");
    await choose(view, "ana", "Stop trusting unverified");
    expect(writes).toEqual([
      {
        action: "allow",
        workspaceId: "default",
        connectionId: "letters-1",
        sender: "ana@example.com",
        principalId: "ana",
        trustUnverified: false,
      },
    ]);
  });

  it("leads to the catalog while no channel is connected", async () => {
    const { view, opened } = await peoplePage({}, {}, []);
    await clickSettled(rowIn(view, "Somebody else"));
    expect(opened).toEqual(["apps/discover"]);
    expect(view.querySelector("dialog")).toBeNull();
  });
});

describe("letting somebody write by a code", () => {
  it("shows the code to send, then who sent it, and allows them once that is confirmed", async () => {
    const { view, writes, pair, type, dialog, inDialog, field } = await peoplePage(
      {},
      { pairing: { state: "claimed", sender: "+15550123", connectionId: "pager-1", principalId: "bo" } },
    );
    await pair();
    expect(button(dialog(), "Get a code")?.disabled).toBe(true);
    await type("Their name", "Bo");
    expect(field("ID")?.value).toBe("bo");
    await inDialog("Get a code");
    expect(writes).toEqual([{ action: "pair", workspaceId: "default", connectionId: "pager-1", principalId: "bo", name: "Bo" }]);
    expect(dialog().querySelector("code[data-pairing-code]")?.textContent).toBe("ABCD-EFGH");
    expect(dialog().textContent).toContain("/link ABCD-EFGH");
    expect(dialog().querySelector('svg[role="img"]')).toBeNull();
    await inDialog("Check now");
    expect(document.activeElement?.textContent).toContain("A message from +15550123 on Pager carried the code. Allow them as Bo?");
    await inDialog("Allow them");
    expect(writes.at(-1)).toEqual({ action: "confirm-pair", workspaceId: "default", pairingId: PAIRING });
    expect(view.querySelector("dialog")).toBeNull();
    expect(view.textContent).toContain("Bo is paired: their messages on this channel now reach Tavi.");
  });

  it("takes the first to write for the reader, and asks whether it was them (QA 1832)", async () => {
    const { view, writes, pair, dialog, inDialog, field } = await peoplePage(
      { me: "operator", household: HOUSEHOLD },
      { pairing: { state: "claimed", sender: "+15550123", connectionId: "pager-1", principalId: "operator" } },
    );
    await pair();
    expect(field("Their name")).toBeNull();
    expect(dialog().textContent).toContain("These chats join yours, and you approve what Tavi asks right there.");
    await inDialog("Get a code");
    expect(writes).toEqual([{ action: "pair", workspaceId: "default", connectionId: "pager-1", principalId: "operator" }]);
    expect(dialog().textContent).toContain("Send this code to the agent on Pager from your own account");
    await inDialog("Check now");
    expect(dialog().textContent).toContain("Is this you?");
    expect([...dialog().querySelectorAll(".actions button")].map((one) => one.textContent)).toEqual(["Not me", "Yes, it's me"]);
    await inDialog("Yes, it's me");
    expect(view.textContent).toContain("You're paired: your messages on this channel now reach Tavi.");
  });

  it("asks whose it is once somebody writes: you, one Tavi knows, or somebody new", async () => {
    const { writes, pair, field, inDialog } = await peoplePage({ me: "operator", household: HOUSEHOLD, people: [writer("operator")] });
    await pair();
    await open(field("Who is this?"));
    expect(offeredWords()).toEqual(["Me", "Sam", "Someone new"]);
    await close();
    expect(selected(field("Who is this?"))).toBe("");
    await pick(field("Who is this?"), "person-1");
    // They have an id and a name already.
    expect(field("Their name")).toBeNull();
    expect(field("ID")).toBeNull();
    await inDialog("Get a code");
    expect(writes).toEqual([{ action: "pair", workspaceId: "default", connectionId: "pager-1", principalId: "person-1" }]);
  });

  it("allows somebody by their id on the channel instead, and trusts unverified messages only where each is checked", async () => {
    const { view, writes, pair, type, field, dialog, inDialog } = await peoplePage();
    await pair();
    expect(dialog().querySelector('[role="switch"]')).toBeNull();
    await type("Their name", "  Alice Smith ");
    expect(button(dialog(), "Allow without a code")?.disabled).toBe(true);
    await type("Phone number", "+15550100");
    // Another channel: what was typed was an id on the first.
    await pick(field("Where they write"), "letters-1");
    expect(field("Phone number")).toBeNull();
    expect(field("Address")?.value).toBe("");
    await type("Address", "alice@example.com");
    await clickSettled(dialog().querySelector('[role="switch"]'));
    await inDialog("Allow without a code");
    expect(writes).toEqual([
      {
        action: "allow",
        workspaceId: "default",
        connectionId: "letters-1",
        sender: "alice@example.com",
        principalId: "alice-smith",
        name: "Alice Smith",
        trustUnverified: true,
      },
    ]);
    expect(view.querySelector("dialog")).toBeNull();
    expect(view.querySelector(".page-note")?.textContent).toBe("Alice Smith may write now: their messages on this channel reach Tavi.");
  });

  it("asks for the admin's password when a sender would speak as somebody's account, and allows them with it", async () => {
    const refusal = { code: "PASSWORD_NEEDED", message: "type it again" };
    const { writes, view, pair, type, field, dialog, inDialog } = await peoplePage(
      { me: "operator", household: HOUSEHOLD, people: [writer("operator")] },
      { allow: { refusal } },
    );
    await pair();
    await pick(field("Who is this?"), "person-1");
    await type("Phone number", "+15550100");
    await inDialog("Allow without a code");
    expect(view.querySelector("form form")).toBeNull();
    // Closed, nothing is allowed.
    await clickSettled(dialog().querySelector('button[aria-label="Close dialog"]'));
    expect(dialog().textContent).toContain("Nothing was changed.");
    await inDialog("Allow without a code");
    await fill(dialog().querySelector('input[type="password"]'), "right");
    await inDialog("Go on");
    expect(writes.at(-1)).toMatchObject({ action: "allow", principalId: "person-1", password: "right" });
  });

  it("closes a pairing in a browser whose scrollIntoView returns a promise, without taking the page down", async () => {
    // Newer Chrome returns a promise from the scroll methods; an effect that returned it handed React a cleanup that is
    // not a function, and cancelling a pairing showed "This page could not be shown".
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = (() => Promise.resolve()) as unknown as typeof before;
    try {
      const { view, writes, pair, type, inDialog } = await peoplePage();
      await pair();
      await type("Their name", "Bo");
      await inDialog("Get a code");
      await inDialog("Cancel");
      expect(writes.at(-1)).toMatchObject({ action: "cancel-pair" });
      expect(view.querySelector("dialog")).toBeNull();
      expect(view.textContent).not.toContain("could not be shown");
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it("says a code can't reach a connection that isn't running in the canvas's words, linking to Apps (QA 2033)", async () => {
    const message =
      "Pager isn't running: Pager getMe failed for connection pager-1: Unauthorized. Fix it in Settings → Apps (or `tavi channels list`) first: a code sent to it could not arrive.";
    const { pair, type, inDialog, dialog } = await peoplePage(
      {},
      { pair: { refusal: { code: "NOT_CONFIGURED", message, details: { notListening: true, label: "Pager" } } } },
    );
    await pair();
    await type("Their name", "Bo");
    await inDialog("Get a code");
    const alert = dialog().querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(
      "Pager isn't running, so a code sent to it could not arrive. Fix it in Settings → Apps, which says why.",
    );
    expect(alert?.querySelector('a[href="/settings/apps"]')?.textContent).toBe("Settings → Apps");
    expect(dialog().textContent).not.toContain("getMe");
  });

  it("warns of a linked account only when one is, and keeps the check time out of the live region", async () => {
    const start = async (people: Record<string, unknown>) => {
      const page = await peoplePage(people);
      await page.pair();
      await page.type("Their name", "Bo");
      await page.inDialog("Get a code");
      return page;
    };
    const { dialog, inDialog } = await start({});
    expect(dialog().textContent).toContain("Ask Bo to send this code to the agent on Pager");
    expect(dialog().textContent).not.toContain("already linked");
    await inDialog("Check now");
    expect(dialog().querySelector('p[role="status"]')?.textContent).toBe("No message with the code yet.");
    // On the 24-hour clock the code's expiry is on.
    expect(dialog().textContent).toMatch(/Last checked \d{2}:\d{2}:\d{2}\./);
    // Someone already allowed on the connection: their own messages are never read as a code, so the panel says so.
    const other = await start({ people: [writer("alice")] });
    expect(other.dialog().textContent).toContain("Someone already allowed on Pager is already linked");
  });

  it("shows a chat app's QR code and deep link, names the sender who claimed it, and gives a new code for one that ran out", async () => {
    const pairing = {
      pairingId: PAIRING,
      code: "4KX9QM2P",
      expiresAt: "2026-10-09T10:10:00.000Z",
      account: "tavi_test_bot",
      linkUrl: "https://t.me/tavi_test_bot?start=4KX9-QM2P",
      openLabel: "Open in Telegram",
    };
    const claimed = { state: "claimed", sender: "99887766", senderName: "Alice (@alice)", connectionId: "pager-1", principalId: "alice" };
    const { pair, type, inDialog, dialog } = await peoplePage({}, { pair: pairing, pairing: claimed });
    await pair();
    await type("Their name", "Alice");
    await inDialog("Get a code");
    expect(dialog().querySelector("code[data-pairing-code]")?.textContent).toBe("4KX9-QM2P");
    expect(dialog().querySelector('svg[role="img"]')?.getAttribute("aria-label")).toContain("QR code to link");
    expect(dialog().querySelector(".pairing-links a")?.getAttribute("href")).toBe("https://t.me/tavi_test_bot?start=4KX9-QM2P");
    expect(dialog().querySelector(".pairing-command code")?.textContent).toBe("/link 4KX9-QM2P");
    await inDialog("Check now");
    expect(dialog().textContent).toContain("A message from Alice (@alice) (99887766)");

    const late = await peoplePage({}, { pairing: { state: "expired", connectionId: "pager-1", principalId: "alice" } });
    await late.pair();
    await late.type("Their name", "Alice");
    await late.inDialog("Get a code");
    await late.inDialog("Check now");
    expect(late.dialog().textContent).toContain("The code expired before anyone sent it. Pair again for a new one.");
    await late.inDialog("Get a new code");
    expect(late.writes.filter(({ action }) => action === "pair")).toHaveLength(2);
  });

  it("keeps an id that was typed when the name changes after it", async () => {
    const { pair, type, field } = await peoplePage();
    await pair();
    await type("Their name", "Alice");
    expect(field("ID")?.value).toBe("alice");
    await type("ID", "al");
    await type("Their name", "Alice Smith");
    expect(field("ID")?.value).toBe("al");
  });
});

describe("the id made from a name", () => {
  it("is the name in small letters, in any alphabet, and one nobody here has", () => {
    expect(newPersonId("Alice Smith", [])).toBe("alice-smith");
    expect(newPersonId(" Мария-Луиза! ", [])).toBe("мария-луиза");
    expect(newPersonId("…", [])).toBe("");
    const known = [
      { principalId: "sam", name: "Sam" },
      { principalId: "sam-2", name: "Sam" },
    ];
    expect(newPersonId("Sam", known)).toBe("sam-3");
  });
});

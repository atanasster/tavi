// @vitest-environment jsdom
import type { ChannelsPeopleAnswer, InviteForPerson, PeopleListResult, PeoplePayload, Person, SignIn } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { linkAddresses, surestFirst } from "../../../src/features/settings/link-addresses.js";
import { People } from "../../../src/features/settings/People.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { pick, selected } from "../../pick.js";
import { button, clickSettled, fill, mountSettled, pageOf, unmountAll } from "../../support/dom.js";
import { choiceOf, groupOf, rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "k".repeat(43);
const AT = "2026-03-01T08:00:00.000Z";
const HOME = "http://192.168.1.20:8790";
const TAILNET = "http://100.101.102.103:8790";

const person = (principalId: string, name: string, over: Partial<Person> = {}): Person => ({
  principalId,
  name,
  role: "member",
  primary: false,
  state: "active",
  language: null,
  timezone: null,
  createdAt: AT,
  removedAt: null,
  ...over,
});
const device = (id: string, principalId: string, label: string): SignIn => ({
  id,
  principalId,
  label,
  via: "lan",
  keep: true,
  createdAt: AT,
  lastSeenAt: AT,
  expiresAt: AT,
  endedAt: null,
});
const invite: InviteForPerson = {
  id: "i1",
  kind: "invite",
  principalId: null,
  name: "Nana",
  role: "member",
  createdBy: "operator",
  createdAt: AT,
  expiresAt: "2026-12-30T08:00:00.000Z",
  usedAt: null,
};
const MAYA = {
  person: person("operator", "Maya", { role: "admin", primary: true }),
  signIns: [device("s1", "operator", "Chrome on macOS")],
};
const SAM = { person: person("p-sam", "Sam"), signIns: [device("s2", "p-sam", "Safari on iPhone")] };

type Refusals = Partial<Record<PeoplePayload["action"], (payload: PeoplePayload) => { code: string; message: string } | undefined>>;

/** Sam, who also writes on the one channel there is. */
const SENDER: ChannelsPeopleAnswer["people"][number] = {
  connectionId: "chat-1",
  externalSenderId: "5551234",
  workspaceId: "default",
  principalId: "p-sam",
  displayName: "Sam",
  approvedBy: "local settings operator",
  createdAt: AT,
};

/** The page of everyone, or `of` one person. */
async function household(
  list: Partial<PeopleListResult> = {},
  {
    refuse = {},
    urls = [HOME],
    of,
    writers = [],
    noChannels = false,
    add,
  }: { refuse?: Refusals; urls?: string[]; of?: string; writers?: (typeof SENDER)[]; noChannels?: boolean; add?: number } = {},
) {
  const asked: PeoplePayload[] = [];
  const sent: unknown[] = [];
  const opened: string[] = [];
  const channels: Readonly<Record<string, unknown>> = {
    catalog: { channels: [{ providerId: "chat", label: "Chat", settings: [], sender: { label: "User ID" } }] },
    list: { connections: [{ connectionId: "chat-1", providerId: "chat", label: "Chat" }] },
    people: { people: writers, me: "operator", household: [] },
    pair: { pairingId: "p1", code: "ABCDEFGH", expiresAt: invite.expiresAt },
    pairing: { state: "waiting" },
  };
  const request = async (command: string, given?: unknown) => {
    // What everyone starts with: at the end of the page, and its own tests' matter.
    if (command === "workspace-settings")
      return {
        ok: true,
        result: { workspaceId: "default", revision: 1, settings: {}, effective: { timezone: "UTC" }, hostTimezone: "UTC" },
      };
    if (command === "channels" && noChannels) return { ok: false, error: { code: "UNAVAILABLE", message: "The channels cannot be read." } };
    if (command === "channels") {
      const { action } = given as { readonly action: string };
      if (!["catalog", "list", "people", "pairing"].includes(action)) sent.push(given);
      return { ok: true, result: channels[action] ?? {} };
    }
    const payload = given as PeoplePayload;
    const error = refuse[payload.action]?.(payload);
    if (error !== undefined) {
      asked.push(payload);
      return { ok: false, error };
    }
    if (payload.action === "list") return { ok: true, result: { people: [MAYA, SAM], invites: [], removed: [], current: "s1", ...list } };
    asked.push(payload);
    if (payload.action !== "invite" && payload.action !== "reset-link") return { ok: true, result: {} };
    const kind = payload.action === "invite" ? "invite" : "reset";
    const name = payload.action === "invite" ? payload.name : "Sam";
    return { ok: true, result: { id: "i2", kind, name, expiresAt: invite.expiresAt, token: TOKEN, urls } };
  };
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} timeZone="UTC">
      <People
        onOpen={(view, sub) => opened.push([view, sub].filter((part) => part !== undefined).join("/"))}
        account={{ signOut: async () => ({ ok: true, value: undefined }) }}
        origin={HOME}
        personId={of}
        add={add}
      />
    </InWorkspace>,
  );
  const { press, dialog, inDialog } = pageOf(view);
  return {
    view,
    asked,
    sent,
    opened,
    press,
    dialog,
    inDialog,
    rows: (title: string) => [...groupOf(view, title).querySelectorAll(".setting-row")].map((row) => row.textContent),
  };
}

describe("Settings → People", () => {
  it("says on which channel somebody writes who does not sign in", async () => {
    const leo = { person: person("p-leo", "Leo", { state: "no-sign-in" }), signIns: [] };
    const { view } = await household({ people: [MAYA, leo] }, { writers: [{ ...SENDER, principalId: "p-leo" }] });
    expect(rowIn(view, "Leo").querySelector(".setting-value")?.textContent).toBe("Chat");
  });

  it("lists who signs in, who is invited and who only writes on a channel, each with a page", async () => {
    const leo = { person: person("p-leo", "Leo", { state: "no-sign-in" }), signIns: [] };
    const nana = { person: person("p-nana", "Nana", { state: "no-sign-in" }), signIns: [] };
    const { rows, view, opened } = await household({
      people: [MAYA, SAM, leo, nana],
      invites: [{ ...invite, principalId: "p-nana" }],
    });
    expect(rows("At home")).toEqual([
      expect.stringMatching(/MayaMain admin · last here/u),
      expect.stringMatching(/SamMember · last here/u),
      expect.stringMatching(/NanaInvited\. The link ends on .*30 Dec/u),
    ]);
    expect(rowNames(groupOf(view, "Only on a channel"))).toEqual(["Leo"]);
    await clickSettled(rowIn(view, "Leo"));
    expect(opened).toEqual(["people/p-leo"]);
    // One admin alone has nobody to help them back in.
    expect(view.textContent).toContain("Name a second one");
    const two = await household({ people: [MAYA, { ...SAM, person: { ...SAM.person, role: "admin" } }] });
    expect(two.view.textContent).not.toContain("Name a second one");
    expect(two.view.textContent).not.toContain("Only on a channel");
  });

  it("says when what somebody taken out left here is erased", async () => {
    const leo = person("p-leo", "Leo", { state: "removed", removedAt: AT });
    const { rows } = await household({ removed: [{ person: leo, erasedAt: "2026-12-30T08:00:00.000Z" }] });
    expect(rows("At home").at(-1)).toMatch(/LeoRemoved · everything of theirs is erased on .*30 Dec/u);
  });

  it("invites someone with a link to copy or to scan, which can be withdrawn at once", async () => {
    const { asked, press, dialog, inDialog, view } = await household();
    await press("Invite…");
    await fill(dialog().querySelector('input[name="person"]'), " Nana ");
    await inDialog("Make the link");
    expect(asked).toEqual([{ action: "invite", name: "Nana", role: "member" }]);
    expect(dialog().textContent).toContain("Nana's invite is ready");
    expect(dialog().querySelector("code")?.textContent).toBe(`${HOME}/#join=${TOKEN}`);
    expect(dialog().querySelector('svg[role="img"]')?.getAttribute("aria-label")).toBe("QR code of Nana's invite");
    // One address: nothing to choose, and whom it works for is said.
    expect(dialog().textContent).toContain("a device in your home network");
    await inDialog("Cancel this invite");
    expect(asked.at(-1)).toEqual({ action: "cancel-invite", inviteId: "i2" });
    expect(view.querySelector("dialog")).toBeNull();
  });

  it("opens the invitation at once where it was asked to add a person", async () => {
    const { view } = await household({}, { add: 1 });
    expect(pageOf(view).dialog().querySelector('input[name="person"]')).not.toBeNull();
    unmountAll();
    const plain = await household();
    expect(plain.view.ownerDocument.querySelector('input[name="person"]')).toBeNull();
  });

  it("offers the address each device can open, when there is one at home and one over Tailscale", async () => {
    const { press, dialog, inDialog } = await household({}, { urls: [HOME, TAILNET] });
    await press("Invite…");
    await fill(dialog().querySelector('input[name="person"]'), "Nana");
    await inDialog("Make the link");
    expect(dialog().querySelector("code")?.textContent).toContain(HOME);
    await pick(dialog().querySelector('[role="combobox"]'), "tailscale");
    expect(dialog().querySelector("code")?.textContent).toBe(`${TAILNET}/#join=${TOKEN}`);
    expect(dialog().textContent).toContain("On Nana's phone without Tailscale it opens nothing");
  });

  it("makes a new link in place of one that was lost, and says so when it could not", async () => {
    const { asked, press, dialog } = await household({ invites: [invite] });
    await press("Make a new link for Nana");
    expect(asked).toEqual([{ action: "invite", name: "Nana", role: "member", replaces: "i1" }]);
    expect(dialog().querySelector("code")?.textContent).toContain(TOKEN);
    const failing = await household({ invites: [invite] }, { refuse: { invite: () => ({ code: "CONFLICT", message: "no" }) } });
    await failing.press("Make a new link for Nana");
    expect(failing.view.textContent).toContain("no");
    const known = await household({ invites: [{ ...invite, principalId: "ana" }] });
    await known.press("Make a new link for Nana");
    expect(known.asked).toEqual([{ action: "invite", name: "Nana", role: "member", personId: "ana", replaces: "i1" }]);
  });

  it("invites somebody a channel knows as the person they are, from their page", async () => {
    const ana = { person: person("ana", "Ana", { state: "no-sign-in" }), signIns: [] };
    const { asked, view, press, inDialog } = await household({ people: [MAYA, ana] }, { of: "ana" });
    // No account: nothing to sign out, no role to change and nothing to remove.
    expect(rowNames(view)).toEqual(["No account here", "Another channel"]);
    await press("Invite Ana");
    await inDialog("Make the link");
    expect(asked).toEqual([{ action: "invite", name: "Ana", role: "member", personId: "ana" }]);
  });

  it("keeps an admin's old invite until the password a new one takes was given", async () => {
    const refuse: Refusals = {
      invite: (payload) =>
        (payload as { password?: string }).password === undefined ? { code: "PASSWORD_NEEDED", message: "type it again" } : undefined,
    };
    const { asked, press, dialog, inDialog, view } = await household({ invites: [{ ...invite, role: "admin" }] }, { refuse });
    await press("Make a new link for Nana");
    await clickSettled(dialog().querySelector('button[aria-label="Close dialog"]'));
    expect(asked.map(({ action }) => action)).toEqual(["invite"]);
    expect(view.textContent).toContain("Nothing was changed.");

    await press("Make a new link for Nana");
    await fill(dialog().querySelector('input[type="password"]'), "right");
    await inDialog("Go on");
    expect(dialog().querySelector("code")?.textContent).toContain(TOKEN);
    expect(asked.map(({ action }) => action)).toEqual(["invite", "invite", "invite"]);
    expect(asked.at(-1)).toMatchObject({ replaces: "i1", password: "right" });
  });

  it("signs a person's device out, changes their role and removes them, each once it is sure", async () => {
    const { asked, press, inDialog, view, opened } = await household({}, { of: "p-sam" });
    await press("Sign out Safari on iPhone");
    expect(asked).toEqual([{ action: "end-sign-in", signInId: "s2" }]);
    expect(view.textContent).toContain("Sam is signed out on Safari on iPhone.");

    await pick(choiceOf(view, "Role"), "admin");
    expect(asked).toHaveLength(1);
    // Until it is answered the row shows the role they have.
    expect(selected(choiceOf(view, "Role"))).toBe("member");
    await inDialog("Make an admin");
    expect(asked.at(-1)).toEqual({ action: "role", personId: "p-sam", role: "admin" });
    await press("Send a reset link…");
    expect(view.querySelector("dialog code")?.textContent).toBe(`${HOME}/#reset=${TOKEN}`);
    await inDialog("Done");
    await press("Remove…");
    await inDialog("Cancel");
    await press("Remove…");
    await inDialog("Remove Sam");
    expect(asked.filter(({ action }) => action === "remove")).toEqual([{ action: "remove", personId: "p-sam" }]);
    // Their page is gone with them.
    expect(opened).toEqual(["people"]);
  });

  it("shows the channels a person writes on, and ends one once that is sure", async () => {
    const { sent, view, press, dialog, inDialog } = await household(
      {},
      { of: "p-sam", writers: [SENDER, { ...SENDER, principalId: "x" }] },
    );
    const group = groupOf(view, "How they reach Tavi");
    expect(rowNames(group)).toEqual(["Safari on iPhone", "Chat", "Another channel"]);
    expect(rowIn(group, "Chat").textContent).toContain("On Chat they are 5551234. Here their ID is p-sam.");
    await press("Unlink…: Sam, Chat");
    expect(dialog().textContent).toContain("Stop answering Sam on Chat?");
    expect(sent).toEqual([]);
    await inDialog("Unlink…");
    expect(sent).toEqual([{ action: "revoke", workspaceId: "default", connectionId: "chat-1", sender: "5551234" }]);
    expect(view.textContent).toContain("Sam is unlinked: new messages there no longer reach Tavi.");
  });

  it("links another channel to the person whose page it is, asking nothing of who they are", async () => {
    const { sent, press, dialog, inDialog } = await household({}, { of: "p-sam" });
    await press("Pair with a code…: Another channel");
    expect(dialog().querySelector('[role="combobox"]')).toBeNull();
    await inDialog("Get a code");
    expect(sent).toEqual([{ action: "pair", workspaceId: "default", connectionId: "chat-1", principalId: "p-sam" }]);
  });

  it("says why the channels are missing when they could not be read, for everyone and on a person's page", async () => {
    for (const of of [undefined, "p-sam"]) {
      const { view } = await household({}, { noChannels: true, ...(of === undefined ? {} : { of }) });
      expect(view.textContent).toContain("The channels cannot be read.");
    }
  });

  it("says nobody is there for an address that names nobody", async () => {
    const { view } = await household({}, { of: "p-nobody" });
    expect(view.textContent).toContain("Nobody of that name is here any more.");
    expect(rowNames(view)).toEqual([]);
  });

  it("lets nobody change the main admin", async () => {
    const { view } = await household({}, { of: "operator" });
    expect(view.textContent).toContain("Chrome on macOS");
    expect(rowIn(view, "Role").textContent).toContain("Main admin");
    expect(choiceOf(view, "Role")).toBeNull();
    for (const label of ["Remove…", "Send a reset link…"]) expect(button(view, label)).toBeUndefined();
    expect((await household()).view.textContent).toContain("A speaker or a screen beside Tavi answers as the household");
  });

  it("asks an admin's own password again when the owner wants it, and does nothing without it", async () => {
    const refuse: Refusals = {
      remove: (payload) => {
        const { password } = payload as { password?: string };
        if (password === undefined) return { code: "PASSWORD_NEEDED", message: "type it again" };
        if (password === "busy") return { code: "BUDGET_EXCEEDED", message: "Try again in a moment" };
        return password === "right" ? undefined : { code: "NOT_AUTHORIZED", message: "That is not your present password" };
      },
    };
    const { asked, press, dialog, inDialog, view, opened } = await household({}, { refuse, of: "p-sam" });
    await press("Remove…");
    await inDialog("Remove Sam");
    expect(dialog().textContent).toContain("Your password again");
    await fill(dialog().querySelector('input[type="password"]'), "wrong");
    await inDialog("Go on");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("That is not your present password");
    await fill(dialog().querySelector('input[type="password"]'), "busy");
    await inDialog("Go on");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Try again in a moment");
    await fill(dialog().querySelector('input[type="password"]'), "right");
    await inDialog("Go on");
    expect(asked.at(-1)).toEqual({ action: "remove", personId: "p-sam", password: "right" });
    expect(view.querySelector("dialog")).toBeNull();
    expect(opened).toEqual(["people"]);

    await press("Remove…");
    await inDialog("Remove Sam");
    await clickSettled(dialog().querySelector('button[aria-label="Close dialog"]'));
    expect(view.textContent).toContain("Nothing was changed.");
  });
});

describe("the addresses a link can carry", () => {
  it("are one for each place it opens, https first and then the page's own", () => {
    expect(linkAddresses(HOME, ["http://192.168.1.21:8790", TAILNET, "http://study.local:8790"])).toEqual([
      { reach: "home", url: HOME },
      { reach: "tailscale", url: TAILNET },
    ]);
    expect(linkAddresses("https://study.tail1234.ts.net", [HOME]).map(({ reach }) => reach)).toEqual(["tailscale", "home"]);
    // Over https it opens in more places, wherever the page itself is.
    const [ownProxy, serve] = ["https://tavi.example.com", "https://study.tail1234.ts.net"];
    expect(linkAddresses(HOME, [serve, ownProxy, "http://study.local:8790"])).toEqual([
      { reach: "own", url: ownProxy },
      { reach: "tailscale", url: serve },
      { reach: "home", url: HOME },
    ]);
    // A page opened by the computer's name: a phone that cannot look it up opens the address in numbers.
    const byName = "http://study.local:8790";
    expect(linkAddresses(byName, [HOME, byName])).toEqual([{ reach: "home", url: HOME }]);
    expect(linkAddresses(byName, [HOME, TAILNET, byName]).map(({ url }) => url)).toEqual([HOME, TAILNET]);
    expect(linkAddresses(byName, [byName])).toEqual([{ reach: "home", url: byName }]);
    // What is scanned at home is the number at home, whatever the owner named first.
    expect(surestFirst([byName, serve, TAILNET, HOME, ownProxy])).toEqual([ownProxy, HOME, serve, TAILNET, byName]);
    // The computer's own address is no use to another device, unless there is no other.
    expect(linkAddresses("http://127.0.0.1:8787", [HOME])).toEqual([{ reach: "home", url: HOME }]);
    expect(linkAddresses("http://127.0.0.1:8787", [])).toEqual([{ reach: "here", url: "http://127.0.0.1:8787" }]);
    for (const [url, reach] of [
      ["http://100.64.0.1:1", "tailscale"],
      ["http://100.127.255.254:1", "tailscale"],
      ["http://100.128.0.1:1", "home"],
      ["http://100.63.0.1:1", "home"],
      ["http://[fd7a:115c:a1e0::1]:1", "tailscale"],
      ["http://[fd00::7]:1", "home"],
    ] as const)
      expect(linkAddresses(url, []), url).toEqual([{ reach, url }]);
  });
});

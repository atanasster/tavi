// @vitest-environment jsdom
import type { ConnectableApp } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsOverview } from "../../../src/features/settings/SettingsOverview.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { calendarAccount, calendarReach } from "../../support/apps.js";
import { clickSettled, mountSettled, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

/** Settings' first page: what needs an admin, how things are, and on a phone the list of the pages. */

afterEach(() => {
  unmountAll();
  vi.unstubAllGlobals();
});

const NOTES: ConnectableApp = {
  appId: "notes",
  name: "Notes",
  summary: "Reads your notes.",
  category: "notes",
  publisher: "Example",
  source: { kind: "mcp", pluginIds: ["mcp.notes"], preset: "notes", verified: "tavi-preset", isolation: "remote" },
  auth: { kind: "none" },
  tools: [],
  ...calendarReach,
  accounts: [calendarAccount],
  health: "ready",
  repairs: [],
  warnings: [],
};
const MAIL: ConnectableApp = {
  ...NOTES,
  appId: "mail",
  name: "Mail",
  health: "needs-sign-in",
  repairs: [{ kind: "sign-in", title: "Sign in to Mail again", detail: "Its sign-in ended.", cli: "tavi apps connect mail" }],
};
const ANSWERS: Readonly<Record<string, unknown>> = {
  "models/roles": { workspaceDefault: { target: { connectionId: "local", model: "a" } }, resolved: [] },
  "apps/list": { apps: [MAIL, NOTES] },
  "hardware/list": { devices: [] },
  "hardware/units": { units: [] },
  "things/list": { things: [] },
  "people/list": {
    people: [
      { person: { principalId: "p1", name: "Ana", role: "admin", primary: true, state: "active" } },
      { person: { principalId: "p2", name: "Sam", role: "member", primary: false, state: "active" } },
    ],
  },
  "hub/status": {
    mode: "hub",
    chosen: true,
    port: 8790,
    listen: "auto",
    urls: [],
    open: [],
    followed: true,
    admin: { name: "Ana", hasPassword: true },
  },
};

async function overview({ admin = true, accounts = true, asking = 0, answers = ANSWERS, isUnknown = false } = {}) {
  let running = 0;
  let most = 0;
  const asked: string[] = [];
  const client: SettingsClient = {
    request: async (command, payload) => {
      const key = `${command}/${(payload as { action?: string }).action ?? ""}`;
      asked.push(key);
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      const result = answers[key];
      return (result === undefined ? { ok: false, error: { code: "NOT_FOUND", message: "no" } } : { ok: true, result }) as never;
    },
  };
  const opened: unknown[][] = [];
  const draw = async () =>
    await mountSettled(
      <InWorkspace client={client} workspaceId="default" admin={admin}>
        <SettingsOverview
          offer={{ admin, accounts, ideas: true }}
          hardware
          isUnknown={isUnknown}
          asking={asking}
          onOpen={(...where) => opened.push(where)}
          onApp={(appId) => opened.push(["app", appId])}
        />
      </InWorkspace>,
    );
  const rows = (page: HTMLElement) => [...page.querySelectorAll(".setting-row")].map((row) => row.textContent ?? "");
  return { page: await draw(), draw, rows, asked, opened, most: () => most };
}

describe("Settings' overview", () => {
  it("puts what needs an admin first, then how things are, having read one thing after another", async () => {
    const { page, rows, most, opened } = await overview({ asking: 1 });
    expect(page.querySelector("h1")?.textContent).toBe("Settings");
    expect([...page.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["2 things need you", "At a glance"]);
    const [app, device, models, apps, devices, people, access] = rows(page);
    expect(app).toContain("Sign in to Mail again");
    expect(device).toContain("1 device asks to be added.");
    expect(models).toContain("Models");
    expect(apps).toContain("1 connected");
    expect(devices).toContain("None yet");
    expect(people).toContain("Ana and Sam");
    expect(access).toContain("2 places");
    expect(most()).toBe(1);
    await clickSettled(page.querySelector('a[href="/settings/apps/mail"]'));
    await clickSettled(page.querySelector('a[href="/settings/hardware"]'));
    expect(opened).toEqual([
      ["app", "mail"],
      ["hardware", undefined],
    ]);
  });

  it("counts the home's lights and plugs beside its devices, several that are one as one", async () => {
    const lamp = (id: string, name: string) => ({
      id,
      kind: "light",
      name,
      room: "Hall",
      state: "there",
      has: [{ part: "1", trait: "onOff", value: true }],
    });
    const things = { things: [lamp("a", "Ceiling"), lamp("b", "Ceiling"), lamp("c", "Lamp")] };
    const { page, rows } = await overview({ answers: { ...ANSWERS, "things/list": things } });
    const line = rows(page).find((row) => row.includes("lights and plugs"));
    expect(line).toContain("2 lights and plugs");
    expect(line).not.toContain("None yet");
    unmountAll();
    // Nothing is said of none while the lights could not be read.
    const { "things/list": _things, ...unread } = ANSWERS;
    const second = await overview({ answers: unread });
    expect(second.page.textContent).not.toContain("None yet");
  });

  it("says so where its address named a page that there is not, and nowhere else", async () => {
    const words = "Settings has no page at that address";
    expect((await overview({ isUnknown: true })).page.textContent).toContain(words);
    unmountAll();
    expect((await overview()).page.textContent).not.toContain(words);
  });

  it("says who writes to it where nobody signs in", async () => {
    const people = [
      { connectionId: "c1", externalSenderId: "1", principalId: "operator" },
      { connectionId: "c1", externalSenderId: "2", principalId: "leo", displayName: "Leo" },
      { connectionId: "c2", externalSenderId: "3", principalId: "leo", displayName: "Leo" },
    ];
    const others = await overview({ accounts: false, answers: { ...ANSWERS, "channels/people": { people, me: "operator" } } });
    const line = (rows: string[]) => rows.find((row) => row.startsWith("People"));
    expect(line(others.rows(others.page))).toContain("You and Leo");
    unmountAll();
    const alone = await overview({ accounts: false, answers: { ...ANSWERS, "channels/people": { people: [], me: "operator" } } });
    expect(line(alone.rows(alone.page))).toContain("You");
  });

  it("leaves out what could not be read, and shows what it had when it opens again", async () => {
    const { page, rows, draw } = await overview({ answers: { "apps/list": ANSWERS["apps/list"] } });
    expect(rows(page).some((row) => row.includes("1 connected"))).toBe(true);
    expect(page.querySelector('[role="alert"]')).toBeNull();
    page.querySelector(".settings")!.scrollTop = 40;
    page.querySelector(".settings")!.dispatchEvent(new Event("scroll"));
    unmountAll();
    const again = await draw();
    expect(rows(again).some((row) => row.includes("1 connected"))).toBe(true);
    expect(again.querySelector(".settings")?.scrollTop).toBe(40);
  });

  it("leaves out what it had where it cannot be read again: a repaired app does not go on needing somebody", async () => {
    const answers: Record<string, unknown> = { "apps/list": ANSWERS["apps/list"] };
    const { page, draw } = await overview({ answers });
    expect(page.textContent).toContain("Sign in to Mail again");
    delete answers["apps/list"];
    unmountAll();
    expect((await draw()).textContent).not.toContain("Sign in to Mail again");
  });

  it("shows a member their own pages, and reads nothing of the household's", async () => {
    const { page, rows, asked } = await overview({ admin: false, asking: 1 });
    expect(rows(page)).toEqual([
      expect.stringMatching(/^Account/u),
      expect.stringMatching(/^Memory/u),
      "Home devicesLights and plugs at home",
      expect.stringMatching(/^Permissions/u),
    ]);
    expect(asked).toEqual([]);
  });

  it("is the list of pages on a phone, under what needs one", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const { page, opened } = await overview();
    expect([...page.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["1 thing needs you"]);
    expect(page.querySelectorAll(".settings-item")).toHaveLength(11);
    await clickSettled(page.querySelector('a[href="/settings/memory"]'));
    expect(opened).toEqual([["memory"]]);
  });
});

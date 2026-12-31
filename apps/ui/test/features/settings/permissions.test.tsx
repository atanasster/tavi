// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import {
  MEMBER_HELD_TOOLS,
  MESSAGING_HELD_TOOLS,
  REMINDER_ALLOW_RULE_NOTE,
  SHIPPED_TOOL_RULES,
  type ListedSessionGrant,
  type NamedTools,
  type ToolRule,
  type WorkspaceSettingsAnswer,
} from "@tavi/contracts";

import { PermissionsSettings } from "../../../src/features/settings/PermissionsSettings.js";
import { setLocale } from "../../../src/lib/i18n.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { close, offered, open, pick, selected } from "../../pick.js";
import { button, click, mountSettled, unmountAll } from "../../support/dom.js";
import { choiceOf, groupOf, rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";

/** Settings → Permissions: each rule and grant a sentence, what a page may take back, and what it says is done elsewhere. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  unmountAll();
  await setLocale("en");
});

const ALWAYS = "You always allow";
const FOR_NOW = "For one chat, or until tomorrow";
const HELD = "Always asked, or never done";

const rule = (ruleId: string, over: Partial<ToolRule> = {}): ToolRule => ({
  ruleId,
  workspaceId: "default",
  toolPattern: "reminders.create",
  decision: "allow",
  source: "operator",
  createdBy: "operator",
  createdVia: "bridge",
  createdAt: "2026-12-03T10:00:00.000Z",
  ...over,
});
const grant = (grantId: string, over: Partial<ListedSessionGrant> = {}): ListedSessionGrant => ({
  grantId,
  taskId: "task-1",
  workspaceId: "default",
  toolId: "fs.write",
  approvalId: `approval-${grantId}`,
  createdBy: "operator",
  createdAt: "2026-12-03T10:00:00.000Z",
  ...over,
});

/** A rule Tavi comes with for tasks started from a chat app. */
const CHAT_APP_RULE = rule("m1", {
  source: "shipped",
  workspaceId: "*",
  toolPattern: "fs.write",
  decision: "deny",
  origin: "messaging",
  note: "messaging profile: allow with serve --messaging-allow-tool",
});

async function permissions({
  rules = [],
  grants = [],
  tools,
  settings,
  admin = true,
  people,
  refuse,
  failsLater,
}: {
  readonly rules?: readonly ToolRule[];
  readonly grants?: readonly ListedSessionGrant[];
  readonly tools?: NamedTools;
  readonly settings?: Partial<WorkspaceSettingsAnswer>;
  readonly admin?: boolean;
  readonly people?: Readonly<Record<string, string>>;
  /** Why the owner refuses to take back a rule. */
  readonly refuse?: string;
  /** Why the rules cannot be read again, after the first time. */
  readonly failsLater?: string;
} = {}) {
  const sent: Record<string, unknown>[] = [];
  let kept = rules;
  let read = false;
  const client = {
    request: async (command: string, given: unknown) => {
      const payload = given as Record<string, unknown>;
      if (command === "workspace-settings") {
        if (payload["action"] !== "get") sent.push(payload);
        return {
          ok: true,
          result: { workspaceId: "default", revision: 1, settings: {}, effective: { timezone: "UTC" }, hostTimezone: "UTC", ...settings },
        };
      }
      const names = tools === undefined ? {} : { tools };
      if (payload["action"] === "rules") {
        if (read && failsLater !== undefined) return { ok: false, error: { code: "UNAVAILABLE", message: failsLater } };
        read = true;
        return { ok: true, result: { rules: kept, ...names } };
      }
      if (payload["action"] === "grants") return { ok: true, result: { grants, ...names } };
      sent.push(payload);
      if (refuse !== undefined) return { ok: false, error: { code: "NOT_AUTHORIZED", message: refuse } };
      kept = kept.filter(({ ruleId }) => ruleId !== payload["ruleId"]);
      return { ok: true, result: { removed: true, revoked: true } };
    },
  } as unknown as SettingsClient;
  const view = await mountSettled(
    <InWorkspace client={client} admin={admin} timeZone="UTC" {...(people === undefined ? {} : { people })}>
      <PermissionsSettings />
    </InWorkspace>,
  );
  return { view, sent };
}

const helpOf = (row: HTMLElement) => row.querySelector(".setting-help")?.textContent;
const valueOf = (row: HTMLElement) => row.querySelector(".setting-value")?.textContent;

describe("what is always allowed", () => {
  it("says each as a sentence with its pattern under Details, and asks again once that is pressed", async () => {
    const { view, sent } = await permissions({
      rules: [rule("a1", { fromApproval: true, principalId: "operator" }), rule("a2", { toolPattern: "todos.*" })],
    });
    expect(rowNames(groupOf(view, ALWAYS))).toEqual(["Set a reminder", "Keep your to-do list"]);
    const row = rowIn(view, "Set a reminder");
    expect(helpOf(row)).toMatch(/^Since .*3 Dec/u);
    expect(row.querySelector("details code")?.textContent).toBe("reminders.create");
    await click(button(row, "Ask again"));
    expect(sent).toEqual([{ action: "remove", workspaceId: "default", ruleId: "a1" }]);
    expect(rowNames(groupOf(view, ALWAYS))).toEqual(["Keep your to-do list"]);
  });

  it("names a connected app's tool by the app and the tool, and one it knows nothing of by its pattern", async () => {
    const { view } = await permissions({
      rules: [
        rule("a1", { toolPattern: "mcp.calendar.create_event" }),
        rule("a2", { toolPattern: "mcp.calendar.*" }),
        rule("a3", { toolPattern: "acme.units.convert" }),
      ],
      tools: { "mcp.calendar.create_event": { app: "Calendar", title: "Create an event" }, "mcp.calendar.*": { app: "Calendar" } },
    });
    expect(rowNames(groupOf(view, ALWAYS))).toEqual(["Calendar: Create an event", "Use Calendar", "acme.units.convert"]);
  });

  it("shows a command it is narrowed to as it is, with what would be hidden in it marked, and keeps an id under Details", async () => {
    const { view } = await permissions({
      rules: [
        rule("a1", { toolPattern: "sandbox.run", argMatcher: `ls ${String.fromCodePoint(0x202e)}gpj.exe` }),
        rule("a2", { toolPattern: "messaging.send_to", argMatcher: "chat-1:5551234" }),
      ],
    });
    expect(helpOf(rowIn(view, "Run programs in its folders"))).toBe("Only ls ⟨U+202E⟩gpj.exe");
    const message = rowIn(view, "Send a message to somebody else");
    expect(helpOf(message)).toBe("Only some calls");
    expect(message.querySelector("details")?.textContent).toContain("chat-1:5551234");
  });

  it("says a file of a chat's folder by its name there, and a stored key in words", async () => {
    const { view } = await permissions({
      rules: [
        rule("a1", { toolPattern: "fs.write", argMatcher: "chat:task-1/lists/notes.txt" }),
        rule("a2", { toolPattern: "http.request", argMatcher: "credential:*" }),
      ],
    });
    const file = rowIn(view, "Write files in its folders");
    expect(helpOf(file)).toBe("Only lists/notes.txt in a chat's folder");
    expect(file.querySelector("details")?.textContent).toContain("chat:task-1/lists/notes.txt");
    const request = rowIn(view, "Send and fetch data on the web");
    expect(helpOf(request)).toBe("Only with a stored key");
    expect(request.querySelector("details")?.textContent).toContain("credential:*");
  });

  it("says only of what came from a request that it is for calls like the one approved", async () => {
    const chat = { toolPattern: "messaging.send_to", argMatcher: "chat-1:5551234" };
    const { view } = await permissions({
      rules: [rule("a1", { ...chat, fromApproval: true }), rule("d1", { ...chat, decision: "deny" })],
    });
    const helpIn = (group: string) => helpOf(rowIn(groupOf(view, group), "Send a message to somebody else"));
    expect(helpIn(ALWAYS)).toMatch(/^Only calls like the one approved · since/u);
    expect(helpIn(HELD)).toBe("Only some calls · Loosened only on Tavi's computer.");
  });

  it("offers nothing on one allowed as Tavi was started, saying where it is changed", async () => {
    const { view } = await permissions({ rules: [rule("f1", { source: "flag", toolPattern: "web_search", note: "serve --allow" })] });
    const row = rowIn(view, "Search the web");
    expect(helpOf(row)).toBeUndefined();
    expect(valueOf(row)).toBe("Changed on Tavi's computer");
    expect(row.querySelector("button")).toBeNull();
    expect(row.querySelector("details")?.textContent).toContain("Tavi was started with serve --allow.");
  });

  it("lets a member take back what is theirs alone, and tells them no commands", async () => {
    const { view } = await permissions({
      admin: false,
      rules: [
        rule("own", { principalId: "operator" }),
        rule("shared", { toolPattern: "todos.*" }),
        rule("flag", { source: "flag", toolPattern: "web_search", note: "serve --allow" }),
        rule("chats", { ...CHAT_APP_RULE, ruleId: "chats" }),
      ],
    });
    expect(helpOf(rowIn(view, "Set a reminder"))).toBe("Your chats");
    expect(button(rowIn(view, "Set a reminder"), "Ask again")).toBeDefined();
    const shared = rowIn(view, "Keep your to-do list");
    expect([helpOf(shared), valueOf(shared), shared.querySelector("button")]).toEqual(["Everyone's chats", "Set for everyone", null]);
    expect(rowNames(groupOf(view, HELD))).toEqual(["Nothing yet"]);
    for (const command of ["tavi permissions", "serve", "--messaging-allow-tool"]) expect(view.textContent).not.toContain(command);
  });

  it("says whose chats a rule holds in where others live too", async () => {
    const { view } = await permissions({ people: { "p-sam": "Sam" }, rules: [rule("a1", { principalId: "p-sam" })] });
    expect(helpOf(rowIn(view, "Set a reminder"))).toBe("Sam's chats");
  });

  it("says nothing of whose they are to somebody who lives alone, once they have a chat of their own", async () => {
    const { view } = await permissions({ people: { operator: "operator" }, rules: [rule("a1", { principalId: "operator" })] });
    expect(helpOf(rowIn(view, "Set a reminder"))).toBeUndefined();
  });

  it("says beside the list it still has that it could not be read again", async () => {
    const { view } = await permissions({ rules: [rule("a1")], failsLater: "Tavi is busy." });
    await click(button(rowIn(view, "Set a reminder"), "Ask again"));
    const group = groupOf(view, ALWAYS);
    expect(group.textContent).toContain("Tavi is busy.");
    expect(rowNames(group)).toEqual(["Set a reminder"]);
  });

  it("says in the owner's words why something could not be taken back, and keeps it", async () => {
    const { view } = await permissions({ rules: [rule("a1")], refuse: "A page may remove only an allow rule." });
    await click(button(rowIn(view, "Set a reminder"), "Ask again"));
    expect(view.textContent).toContain("A page may remove only an allow rule.");
    expect(rowNames(groupOf(view, ALWAYS))).toEqual(["Set a reminder"]);
  });

  it("says nothing is allowed yet rather than showing an empty list", async () => {
    const { view } = await permissions();
    expect(rowNames(groupOf(view, ALWAYS))).toEqual(["Nothing yet"]);
    expect(rowNames(groupOf(view, FOR_NOW))).toEqual(["Nothing now"]);
  });
});

describe("what is allowed for one chat", () => {
  it("is one row for one approval: the browser once, the site it is for and the chat it is in", async () => {
    const site = { argMatcher: "shop.example.com", approvalId: "one", taskTitle: "Shopping notes" };
    const { view, sent } = await permissions({
      grants: [
        grant("g1", { ...site, toolId: "browser.act" }),
        grant("g2", { ...site, toolId: "browser.navigate" }),
        grant("g3", { expiresAt: "2126-12-04T10:00:00.000Z" }),
      ],
    });
    expect(rowNames(groupOf(view, FOR_NOW))).toEqual(["Use the web browser", "Write files in its folders"]);
    const row = rowIn(view, "Use the web browser");
    expect(helpOf(row)).toBe("Only shop.example.com · in Shopping notes");
    expect(row.querySelector("a")?.getAttribute("href")).toContain("task-1");
    expect(row.querySelector("details")?.textContent).toContain("browser.act, browser.navigate");
    // A chat with no title yet is named by its id.
    expect(helpOf(rowIn(view, "Write files in its folders"))).toMatch(/^In task-1 · until .*10:00$/u);
    await click(button(row, "Ask again"));
    expect(sent).toEqual([{ action: "revoke", workspaceId: "default", grantId: "g1" }]);
  });
});

it("says every call one approval allows, once each, and nothing of them when one is for any call", async () => {
  const command = { toolId: "sandbox.run", approvalId: "one" };
  const site = { toolId: "browser.navigate", approvalId: "two" };
  const { view } = await permissions({
    grants: [
      grant("g1", { ...command, argMatcher: "npm test", taskTitle: `Build ${String.fromCodePoint(0x202e)}it` }),
      grant("g2", { ...command, argMatcher: "npm test *" }),
      grant("g3", { ...site, argMatcher: "a.example.com" }),
      grant("g4", { ...site, argMatcher: "b.example.com" }),
      grant("g5", { approvalId: "three", argMatcher: "chat:task-1/notes.txt" }),
      grant("g6", { approvalId: "three" }),
    ],
  });
  const program = rowIn(view, "Run programs in its folders");
  expect(helpOf(program)).toBe("Only npm test, npm test * · in Build ⟨U+202E⟩it");
  expect(program.querySelector("details")?.textContent).toContain("sandbox.run · npm test, npm test *");
  expect(helpOf(rowIn(view, "Use the web browser"))).toBe("Only a.example.com, b.example.com · in task-1");
  expect(helpOf(rowIn(view, "Write files in its folders"))).toBe("In task-1");
});

describe("what a page may not loosen", () => {
  it("lists what is asked or never done with no button, and the command that changes it under Details", async () => {
    const { view } = await permissions({
      rules: [
        rule("d1", { decision: "deny", toolPattern: "sandbox.run", origin: "ipc" }),
        rule("q1", { decision: "ask", toolPattern: "browser.*", note: "before every step", origin: "web" }),
      ],
    });
    const group = groupOf(view, HELD);
    expect(rowNames(group)).toEqual(["Run programs in its folders", "Use the web browser", "A rule of your own"]);
    expect(group.querySelector("button")).toBeNull();
    const denied = rowIn(group, "Run programs in its folders");
    expect([valueOf(denied), helpOf(denied)]).toEqual([
      "Never",
      "Only tasks started in a terminal or on the web · Loosened only on Tavi's computer.",
    ]);
    expect(denied.querySelector("details")?.textContent).toContain("tavi permissions rm d1");
    const asked = rowIn(group, "Use the web browser");
    expect([valueOf(asked), helpOf(asked)]).toEqual([
      "Always asks",
      "Only tasks started on the web · before every step · Loosened only on Tavi's computer.",
    ]);
    expect(valueOf(rowIn(group, "A rule of your own"))).toBe("Changed on Tavi's computer");
  });

  it("sends the reader to an app's page for what that page set", async () => {
    const { view } = await permissions({
      rules: [rule("apps-1", { workspaceId: "*", decision: "deny", toolPattern: "mcp.calendar.remove" })],
    });
    const details = rowIn(view, "mcp.calendar.remove").querySelector("details")?.textContent;
    expect(details).toContain("Set on the page of its app, and changed there.");
    expect(details).toContain("all workspaces");
    expect(details).not.toContain("tavi permissions rm");
  });

  it("shows the strictest protection as it is, and where it is loosened", async () => {
    const { view } = await permissions({ settings: { effective: { timezone: "UTC", securityTaint: "enforce" } } });
    const row = rowIn(groupOf(view, "Protection"), "Orders hidden in pages, mail and files");
    expect(valueOf(row)).toBe("Asks you");
    expect(row.querySelector('[role="combobox"]')).toBeNull();
    expect(row.querySelector("details")?.textContent).toContain("tavi permissions taint observe");
  });

  it("offers only what is stricter than the protection there is, and saves it as it is picked", async () => {
    const { view, sent } = await permissions({
      settings: { settings: { securityTaint: "observe" }, effective: { timezone: "UTC", securityTaint: "observe" } },
    });
    const choice = choiceOf(view, "Orders hidden in pages, mail and files");
    expect(selected(choice)).toBe("observe");
    await open(choice);
    expect(offered().map(([value]) => value)).toEqual(["observe", "enforce"]);
    await close();
    await pick(choice, "enforce");
    expect(sent).toEqual([{ action: "set", workspaceId: "default", key: "securityTaint", value: "enforce", expectedRevision: 1 }]);
  });

  it("names what Tavi was started with when that holds over the setting", async () => {
    const { view } = await permissions({
      settings: { settings: { securityTaint: "off" }, effective: { timezone: "UTC", securityTaint: "enforce" }, taintPolicy: "enforce" },
    });
    const row = rowIn(view, "Orders hidden in pages, mail and files");
    expect(valueOf(row)).toBe("Asks you");
    expect(row.querySelector("details")?.textContent).toContain("serve --taint-policy enforce");
  });

  it("changes what it looks for tricks with as it is picked", async () => {
    const { view, sent } = await permissions({ settings: { effective: { timezone: "UTC", securityInjectionDetector: "patterns" } } });
    await pick(choiceOf(view, "Looks for tricks with"), "model");
    expect(sent).toEqual([
      { action: "set", workspaceId: "default", key: "securityInjectionDetector", value: "model", expectedRevision: 1 },
    ]);
  });
});

describe("the rules Tavi comes with", () => {
  it("are folded under their count, each a sentence with what it decides and why", async () => {
    // Tavi's own, with those that hold in chat apps and for a member.
    const ofMember = [...MEMBER_HELD_TOOLS, "home.power", "home.sensors"].map((toolPattern) => ({ toolPattern }));
    const held = [...MESSAGING_HELD_TOOLS, ...ofMember].map((of, index) =>
      rule(`held-${String(index)}`, { source: "shipped", workspaceId: "*", decision: "deny", ...of }),
    );
    const { view } = await permissions({ rules: [...SHIPPED_TOOL_RULES, ...held] });
    const fold = view.querySelector("details.setting-fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toContain(String(SHIPPED_TOOL_RULES.length + held.length));
    // None is without a sentence.
    for (const name of rowNames(fold)) expect(name).not.toMatch(/^[a-z_]+\./u);
    const upload = rowIn(fold, "Upload a file to a web page");
    expect(valueOf(upload)).toBe("Always asks");
    expect(helpOf(upload)).toContain("asked about each time");
    expect(fold.querySelector("button")).toBeNull();
  });
});

it("says of a rule for chat apps alone that it is, with the command that lifts it under Details", async () => {
  const { view } = await permissions({ rules: [CHAT_APP_RULE] });
  const row = rowIn(view, "Write files in its folders");
  expect([valueOf(row), helpOf(row)]).toEqual(["Never", "Only tasks started from a chat app"]);
  expect(row.querySelector("details")?.textContent).toContain("--messaging-allow-tool");
});

describe("in Bulgarian", () => {
  it("says what Tavi does in its own voice, and the owner's own note as it was written", async () => {
    await setLocale("bg");
    const { view } = await permissions({
      rules: [
        rule("r1", { toolPattern: "reminders.*", note: REMINDER_ALLOW_RULE_NOTE }),
        rule("r2", { toolPattern: "sandbox.run", decision: "deny", note: "my own words" }),
      ],
    });
    const allowed = rowIn(view, "Да създавам и променям напомнянията ти");
    expect(button(allowed, "Питай пак")).toBeDefined();
    expect(allowed.querySelector("details")?.textContent).toContain("Напомнянията не искат одобрение");
    expect(view.textContent).not.toContain("Reminders need no approval");
    const denied = rowIn(view, "Да пускам програми в папките си");
    expect([valueOf(denied), helpOf(denied)]).toEqual(["Никога", "my own words · Разхлабва се само на компютъра на Tavi."]);
  });
});

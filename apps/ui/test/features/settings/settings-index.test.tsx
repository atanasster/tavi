// @vitest-environment jsdom
import { IDEA_DEFAULT_SETTINGS, SHIPPED_TOOL_RULES } from "@tavi/contracts";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  findSettings,
  offeredSettings,
  offersSub,
  SETTINGS_INDEX,
  settingNames,
  type SettingsOffer,
} from "../../../src/features/settings/settings-index.js";
import { Settings } from "../../../src/features/settings/SettingsPage.js";
import { SETTINGS_SUBS, type SettingsView } from "../../../src/features/shell/route.js";
import { setLocale, translateNow } from "../../../src/lib/i18n.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { calendarReach } from "../../support/apps.js";
import { mountSettled, unmountAll } from "../../support/dom.js";
import { HALL } from "../../support/hardware.js";
import { InWorkspace } from "../../support/workspace.js";

/** Search in Settings: what it finds, for whom, and that what it lists is what the pages show. */

afterEach(async () => {
  unmountAll();
  await setLocale("en");
});

const ADMIN: SettingsOffer = { admin: true, accounts: true, ideas: true };
const SOLO: SettingsOffer = { admin: true, accounts: false, ideas: true };
const MEMBER: SettingsOffer = { admin: false, accounts: true, ideas: true };

const PERSON = { principalId: "p1", name: "Ana", role: "admin", primary: true, state: "active", signInName: "ana" };

/** An app whose tools a server gives: what "Pause every app" stops. */
const NOTES = {
  appId: "mcp.notes",
  name: "Notes",
  summary: "Notes.",
  category: "notes",
  source: { kind: "mcp", pluginIds: ["mcp.notes"], verified: "tavi-preset", isolation: "remote" },
  auth: { kind: "none" },
  tools: [],
  ...calendarReach,
  accounts: [],
  health: "ready",
  repairs: [],
  warnings: [],
};

/** An owner with everything, so that each page shows every setting it can. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  "workspace-settings": {
    workspaceId: "default",
    revision: 1,
    settings: {},
    effective: {
      locale: "en",
      timezone: "UTC",
      activitySummaries: true,
      skillSuggestions: true,
      tasksHome: "tavi",
      toolDeferral: "auto",
      travelFlightSearch: true,
      travelGoogleFlights: true,
      videoEnabled: true,
      browserNoThumbnailHosts: [],
      redactToolResults: true,
      securityTaint: "enforce",
      securityInjectionDetector: "off",
    },
    hostTimezone: "UTC",
  },
  "people/me": { person: PERSON, preferences: {} },
  "people/list": { people: [], invites: [], removed: [], current: "s1" },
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
  "apps/list": { apps: [NOTES] },
  "channels/catalog": { channels: [] },
  "channels/list": { connections: [], ingress: { host: "127.0.0.1", port: 8025 } },
  "channels/people": { people: [], household: [] },
  "credentials/list": { credentials: [], unusable: [], uses: {}, encryption: { kept: "file" } },
  "plugins/list": {
    plugins: ["tavi.reminders", "tavi.clock"].map((id) => ({
      ...{ id, kind: "builtin", name: id, description: "", enabled: true, core: id === "tavi.clock", runsOwnerCode: true },
      ...{ versions: [], tools: [], configFields: {}, config: {} },
    })),
  },
  "plugins/ui": { entries: [] },
  "mcp/list": { servers: { enabled: true, workspaceId: "default", servers: [] } },
  "models/list": [
    {
      connectionId: "local",
      label: "Local",
      kind: "openai-compatible",
      baseUrl: "http://localhost:1/v1",
      credentialRef: "local.apiKey",
      localOnly: true,
      defaultModel: null,
    },
  ],
  "models/roles": {
    workspaceDefault: { target: { connectionId: "local", model: "a" } },
    warnings: [],
    resolved: [],
  },
  "models/show": { catalog: [] },
  "models/lifecycle": { checkedAt: null, warnings: [], unread: [] },
  "browser/recipes": { recipes: [] },
  "ideas/list": { ideas: [], mutedCategories: [], excludedBasis: [], provider: "tavi.ideasagent", providers: [] },
  "ideas/settings": { settings: IDEA_DEFAULT_SETTINGS },
  "ideas/brief": { text: "" },
  "memory/provider": {
    workspaceId: "default",
    revision: 1,
    selected: "tavi.memoryprovider",
    serving: "tavi.memoryprovider",
    egress: { records: false, conversation: false, includePersonal: false },
    personalDisclosure: "",
    providers: [{ id: "tavi.memoryprovider", kind: "builtin", index: "host", capabilities: [], receives: [] }],
    pendingRemovals: 0,
  },
  "hardware/list": { devices: [HALL], door: "on" },
  "hardware/units": { units: [] },
  "hardware/asking": { units: [] },
  "hardware/server": { name: "Tavi 0123", given: false, door: "on", port: 9443, addresses: ["192.168.1.5"] },
  "hardware/home": { device: HALL, readings: [], rooms: [], comfortable: {}, otherwise: [], screens: [], reads: true },
  "permissions/rules": { rules: SHIPPED_TOOL_RULES },
  "permissions/grants": { grants: [] },
};
const client: SettingsClient = {
  request: (command, payload) => {
    const key = `${command}/${(payload as { action?: string } | undefined)?.action ?? ""}`;
    const answer = ANSWERS[key] ?? ANSWERS[command];
    return answer === undefined ? new Promise<never>(() => undefined) : Promise.resolve({ ok: true, result: answer } as never);
  },
};
const account = { signOut: () => Promise.resolve({ ok: true, value: undefined } as const) };

const show = async (offer: SettingsOffer, view: SettingsView, sub?: string, find?: string): Promise<HTMLElement> => {
  const page: ReactNode = (
    <InWorkspace client={client} workspaceId="default" admin={offer.admin} timeZone="UTC">
      <Settings
        view={view}
        sub={sub}
        find={find === undefined ? undefined : { name: find }}
        ideas={offer.ideas}
        onRunSetup={() => undefined}
        account={offer.accounts ? account : undefined}
      />
    </InWorkspace>
  );
  return await mountSettled(page);
};

describe("the index of Settings", () => {
  it.each([
    ["an admin", ADMIN],
    ["one person alone", SOLO],
    ["a member", MEMBER],
  ])("holds each setting that its page shows to %s, and none that it does not", async (_who, offer) => {
    const pages = offeredSettings(offer).flatMap((view) => [
      `${view}/`,
      ...((SETTINGS_SUBS as Partial<Record<SettingsView, readonly { value: string }[]>>)[view] ?? [])
        .filter(({ value }) => offersSub(view, value, offer))
        .map(({ value }) => `${view}/${value}`),
    ]);
    for (const page of pages) {
      const [view, sub] = page.split("/") as [SettingsView, string];
      const shown = settingNames(await show(offer, view, sub === "" ? undefined : sub)).map(({ name }) => name);
      const listed = SETTINGS_INDEX.filter(
        (entry) =>
          entry.view === view &&
          (entry.sub ?? "") === sub &&
          (entry.admin !== true || offer.admin) &&
          (entry.where === undefined || (entry.where === "accounts") === offer.accounts),
      ).map(({ label }) => translateNow(label));
      expect.soft([...new Set(shown)].sort(), page).toEqual([...listed].sort());
      unmountAll();
    }
  });
});

describe("a search in Settings", () => {
  const first = (typed: string, offer: SettingsOffer = ADMIN) => {
    const found = findSettings(typed, offer)[0];
    return found === undefined ? undefined : [found.view, found.sub, found.label];
  };

  it("finds a page or a setting by its name, or by what else people call it", () => {
    expect(first("api key")).toEqual(["advanced", "keys", "Stored keys"]);
    expect(first("telegram bot")?.[0]).toBe("apps");
    expect(first("system prompt")).toEqual(["instructions", undefined, "Instructions"]);
    expect(first("flights")).toEqual(["abilities", "flights", "Flights"]);
    expect(first("time zone")?.[2]).toBe("Timezone");
    expect(first("humidity")).toEqual(["hardware", undefined, "Remember readings"]);
    expect(first("wipe")).toEqual(["advanced", undefined, "Delete everything"]);
    expect(findSettings("  ", ADMIN)).toEqual([]);
    expect(findSettings("zzz", ADMIN)).toEqual([]);
  });

  it("finds them in the page's language", async () => {
    await setLocale("bg");
    expect(first("api ключ")).toEqual(["advanced", "keys", "Запазени ключове"]);
    expect(first("парола")?.[0]).toBe("account");
  });

  it("finds a member none of an admin's pages, nor an admin's part of a page of theirs", () => {
    for (const typed of ["key", "telegram", "models", "secrets", "reset", "invite", "e"])
      for (const { view } of findSettings(typed, MEMBER)) expect(["account", "memory", "permissions"]).toContain(view);
    expect(findSettings("secrets mask", MEMBER)).toEqual([]);
    expect(findSettings("ideas", { ...ADMIN, ideas: false }).some(({ sub }) => sub === "ideas")).toBe(false);
  });

  it("opens the page on the setting, marked and with the keyboard on it", async () => {
    const page = await show(ADMIN, "abilities", undefined, "Skill suggestions");
    const marked = page.querySelector(".setting-found");
    expect(marked?.textContent).toContain("Skill suggestions");
    expect(document.activeElement).toBe(marked);
  });
});

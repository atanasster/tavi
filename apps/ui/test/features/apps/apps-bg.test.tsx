// @vitest-environment jsdom
import type { ClientResponse } from "@tavi/client/browser";
import type { AppsCatalogAnswer, ConnectableApp } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { ConnectedApps, type AppsWhere } from "../../../src/features/apps/ConnectedApps.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { mountSettled as mount } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";
import { inBulgarian } from "../../support/bulgarian.js";
import { calendarAccount, calendarReach } from "../../support/apps.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Apps in Bulgarian: the list's groups and health, and the catalog's kinds. App names and summaries are the owner's. */

inBulgarian();

const app: ConnectableApp = {
  appId: "calendar-app",
  name: "Calendar",
  summary: "Read your schedule.",
  category: "calendar",
  publisher: "Example",
  source: { kind: "mcp", pluginIds: ["mcp.cal"], preset: "calendar-preset", verified: "tavi-preset", isolation: "remote" },
  auth: { kind: "oauth", client: "shared-provider", provider: "example", scopes: [], stepUp: [] },
  tools: [],
  ...calendarReach,
  accounts: [calendarAccount],
  health: "ready",
  repairs: [],
  warnings: [],
};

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
          badges: ["tavi-preset", "remote"],
          installed: false,
          options: [],
        },
      ],
    },
    { section: "installed", entries: [] },
  ],
};

const client: SettingsClient = {
  request: async (command, payload) => {
    const action = (payload as Record<string, unknown>)["action"];
    if (command === "apps" && action === "list") return { ok: true, result: { apps: [app] } } as ClientResponse;
    if (command === "apps" && action === "catalog") return { ok: true, result: { catalog: CATALOG } } as ClientResponse;
    if (command === "apps" && action === "discover")
      return { ok: true, result: { discover: { registry: "https://registry.example", entries: [] } } } as ClientResponse;
    return { ok: true, result: {} } as ClientResponse;
  },
};

const page = (where: AppsWhere) =>
  mount(
    <InWorkspace client={client} workspaceId="default">
      <ConnectedApps onOpen={() => undefined} where={where} onWhere={() => undefined} />
    </InWorkspace>,
  );

describe("Apps in Bulgarian", () => {
  it("heads the page and its groups, and offers the catalog and the pause", async () => {
    const view = await page({});
    const text = view.textContent ?? "";
    for (const word of ["Приложения", "Свързани", "Намери приложение", "Адрес за входящи съобщения", "Само ти"])
      expect(text).toContain(word);
    for (const word of ["Apps", "Find an app", "Connected", "Pause", "Only you"]) expect(text).not.toContain(word);
  });

  it("says what is wrong and its fix in Bulgarian from their keys", async () => {
    const lapsed: ConnectableApp = {
      ...app,
      health: "needs-sign-in",
      accounts: app.accounts.map((account) => ({ ...account, health: "needs-sign-in" as const })),
      repairs: [
        {
          kind: "sign-in",
          accountId: "mcp.cal",
          title: "Sign in to Calendar again",
          titleRef: { key: "app.repair.signInAgain", params: { app: "Calendar" } },
          detail: "its sign-in expired or was revoked",
          detailRef: { key: "app.repair.signInLapsed" },
          cli: "tavi mcp login mcp.cal",
        },
      ],
    };
    const repairing: SettingsClient = {
      request: async (command, payload) => {
        const action = (payload as Record<string, unknown>)["action"];
        if (command === "apps" && action === "list") return { ok: true, result: { apps: [lapsed] } } as ClientResponse;
        if (command === "apps" && action === "show") return { ok: true, result: { app: lapsed } } as ClientResponse;
        return await client.request(command, payload);
      },
    };
    for (const where of [{}, { appId: "calendar-app" }]) {
      const view = await mount(
        <InWorkspace client={repairing} workspaceId="default">
          <ConnectedApps onOpen={() => undefined} where={where} onWhere={() => undefined} />
        </InWorkspace>,
      );
      const text = view.textContent ?? "";
      expect(text).toContain("Входът изтече или беше отменен.");
      expect(text.includes("Влез отново в Calendar")).toBe("appId" in where);
      expect(text).not.toContain("Sign in to Calendar again");
    }
  });

  it("names the catalog's kinds", async () => {
    const view = await page({ discover: true });
    const text = view.textContent ?? "";
    expect(text).toContain("Задачи");
    expect(text).toContain("Добави MCP сървър по адрес или npm пакет");
    for (const word of ["Tasks", "Find an app", "Add an MCP server"]) expect(text).not.toContain(word);
  });
});

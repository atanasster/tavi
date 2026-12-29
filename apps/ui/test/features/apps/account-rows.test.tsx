// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { AppAccountViewSchema, type AppAccountView, type ConnectableApp } from "@tavi/contracts";

import { AccountRows } from "../../../src/features/apps/AccountRows.js";
import { calendarReach } from "../../support/apps.js";
import { mount } from "../../support/dom.js";
import { rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";

/** An account's rows: how it is, what is offered on it, and what it says of a channel's own. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const account = AppAccountViewSchema.parse({
  accountId: "maps-1",
  label: "Maps",
  owner: { kind: "owner" },
  health: "not-set-up",
  workspaces: ["default"],
  people: false,
  sharing: "personal",
});

async function rows(over: Partial<AppAccountView>, app: Partial<ConnectableApp> = {}): Promise<HTMLElement> {
  return await mount(
    <InWorkspace>
      <AccountRows
        app={{
          appId: "maps",
          name: "Maps",
          summary: "Places and routes.",
          category: "other",
          publisher: "Example",
          source: { kind: "mcp", pluginIds: ["mcp.maps"], verified: "tavi-preset", isolation: "remote" },
          auth: { kind: "api-key", fields: [] },
          tools: [],
          ...calendarReach,
          accounts: [],
          health: "ready",
          repairs: [],
          warnings: [],
          ...app,
        }}
        account={{ ...account, ...over }}
        busy={false}
        onReconnect={() => undefined}
        onLend={() => undefined}
        reload={() => undefined}
      />
    </InWorkspace>,
  );
}
const offered = (view: HTMLElement) => [...rowIn(view, "Maps").querySelectorAll("button")].map((button) => button.textContent);
const signsIn: Partial<ConnectableApp> = { auth: { kind: "oauth", client: "registration", scopes: [], stepUp: [] } };

describe("an account's rows", () => {
  it("offers to finish the setup of one with a key, to sign in to one never signed in, and else to connect it again", async () => {
    expect(offered(await rows({}))).toEqual(["Finish setting up"]);
    expect(offered(await rows({}, signsIn))).toEqual(["Sign in"]);
    expect(offered(await rows({ signedInAt: "2026-10-16T09:00:00.000Z" }, signsIn))).toEqual(["Reconnect"]);
    expect(offered(await rows({ health: "ready" }, signsIn))).toEqual(["Reconnect"]);
  });

  it("says how it is, and where it is used only for an app Tavi calls", async () => {
    const view = await rows({ health: "ready" });
    expect(rowIn(view, "Maps").textContent).toContain("Connected");
    // The page's own workspace goes without saying: it is named once there is another.
    expect(rowIn(view, "Maps").textContent).not.toContain("default");
    expect(rowIn(await rows({ health: "ready", people: true }), "Maps").textContent).toContain("People you allowed use it too.");
    const two = await rows({ health: "ready", workspaces: ["default", "work"] });
    expect(rowIn(two, "Maps").textContent).toContain("Used in your chats in default, work.");
    const channel: Partial<ConnectableApp> = { source: { kind: "channel", pluginIds: [], verified: "built-in", isolation: "in-process" } };
    expect(rowIn(await rows({ health: "ready", workspaces: ["default", "work"] }, channel), "Maps").textContent).not.toContain(
      "Used in your chats",
    );
  });

  it("asks nothing about who may use an account that is only shown here", async () => {
    expect(rowNames(await rows({}))).toEqual(["Maps", "Who may use it"]);
    expect(rowNames(await rows({ readOnly: true }))).toEqual(["Maps"]);
  });
});

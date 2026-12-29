// @vitest-environment jsdom
import type { PluginUiEntry } from "@tavi/contracts";
import { act } from "react";
import { describe, expect, it } from "vitest";

import { reportFlood } from "../../../src/features/plugin-host/floods.js";
import { CanvasPluginsSettings } from "../../../src/features/settings/CanvasPluginsSettings.js";
import { close, offeredWords, open, pick as choose, selected } from "../../pick.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { InWorkspace } from "../../support/workspace.js";
import { flush, mountSettled, pageOf } from "../../support/dom.js";
import { rowIn } from "../../support/setting-rows.js";

/**
 * Settings → Advanced → Plugins → Where plugins show: the Browser
 * view picker, its disclosure confirmation, the fallback warning and
 * placement overrides, all written to the workspace's settings document.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = (): Promise<void> => flush(6, 1);

const contribution = (pluginId: string) => ({
  id: "live",
  role: "browser-view" as const,
  title: pluginId === "tavi.browserview" ? "Browser" : "Acme browser",
  document: "live.html",
  channels: ["browser.live" as const],
  placements: [{ slot: "chat.panel.top" as const, show: "while-active" as const, height: { min: 140, default: 220, max: 480 } }],
  disclosure: pluginId === "tavi.browserview" ? "Built in." : "Sees every page the agent opens.",
});
const entry = (pluginId: string): PluginUiEntry => ({
  pluginId,
  kind: pluginId.startsWith("tavi.") ? "builtin" : "external",
  contentHash: "a".repeat(64),
  ui: { abi: "tavi.ui/1", contributions: [contribution(pluginId)] },
});

function fakeOwner(entries: PluginUiEntry[], settings: Record<string, unknown> = {}) {
  const state = { settings, revision: 1, conflictNext: false, reads: 0 };
  const writes: Record<string, unknown>[] = [];
  const client: SettingsClient = {
    request: async (command, payload) => {
      const body = payload as Record<string, unknown>;
      if (command === "plugins") return { ok: true, result: { entries } };
      if (body["action"] === "get") state.reads += 1;
      const writing = body["action"] === "set" || body["action"] === "unset";
      // As the owner does: a change against another revision than the one it holds is refused.
      if (writing && (state.conflictNext || body["expectedRevision"] !== state.revision)) {
        if (state.conflictNext) state.revision += 1;
        state.conflictNext = false;
        return { ok: false, error: { code: "CONFLICT", message: "stale revision" } };
      }
      if (writing) {
        writes.push(body);
        const key = body["key"] as string;
        const next = { ...state.settings };
        if (body["action"] === "set") next[key] = JSON.parse(body["value"] as string);
        else delete next[key];
        state.settings = next;
        state.revision += 1;
      }
      return {
        ok: true,
        result: {
          workspaceId: "default",
          revision: state.revision,
          settings: state.settings,
          effective: { timezone: "UTC" },
          hostTimezone: "UTC",
        },
      };
    },
  };
  return { client, writes, state };
}

/** The canvas plugin settings, read through `client`, and their first reads answered. */
const settings = (client: SettingsClient): Promise<HTMLElement> =>
  mountSettled(
    <InWorkspace client={client}>
      <CanvasPluginsSettings
        workspaceId="default"
        names={
          new Map([
            ["acme.view", "Acme view"],
            ["tavi.browserview", "Live browser view"],
          ])
        }
      />
    </InWorkspace>,
    settle,
  );

const pick = async (select: Element | null, value: string): Promise<void> => {
  await choose(select, value);
  await settle();
};

const ROLE = '[aria-label="Browser view"]';

describe("Settings → Advanced → Plugins → Where plugins show", () => {
  it("saves two changes made one right after the other, each on top of the last", async () => {
    const { client, state } = fakeOwner([entry("tavi.browserview"), entry("acme.view")]);
    const page = await settings(client);
    await choose(page.querySelector('[aria-label="Browser"]'), "hidden");
    await choose(page.querySelector('[aria-label="Acme browser"]'), "tab");
    await choose(page.querySelector('[aria-label="Browser"]'), "top");
    await settle();
    await settle();
    expect(state.settings["uiPlacements"]).toEqual({
      "tavi.browserview/live": { slots: [expect.objectContaining({ slot: "chat.panel.top" })] },
      "acme.view/live": { slots: [expect.objectContaining({ slot: "chat.panel.tab" })] },
    });
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });

  it("asks again, with the disclosure, before another plugin may watch the browser, and writes the role once confirmed", async () => {
    const { client, writes } = fakeOwner([entry("tavi.browserview"), entry("acme.view")]);
    const page = await settings(client);
    await open(page.querySelector(ROLE));
    expect(offeredWords()).toEqual(["Built-in", "Acme view", "Off"]);
    await close();
    await pick(page.querySelector(ROLE), "acme.view");
    expect(writes).toEqual([]);
    const { dialog, inDialog } = pageOf(page);
    expect(dialog().textContent).toContain("Let Acme view see the browser?");
    expect(dialog().textContent).toContain("Sees every page the agent opens.");
    // Until it is answered, the view is the one from before.
    expect(selected(page.querySelector(ROLE))).toBe("tavi.browserview");
    await inDialog("Allow");
    await settle();
    expect(page.querySelector("dialog")).toBeNull();
    expect(writes).toEqual([
      {
        action: "set",
        workspaceId: "default",
        key: "uiRoles",
        value: JSON.stringify({ "browser-view": "acme.view" }),
        expectedRevision: 1,
      },
    ]);
    await pick(page.querySelector(ROLE), "tavi.browserview");
    expect(writes.at(-1)).toEqual({ action: "unset", workspaceId: "default", key: "uiRoles", expectedRevision: 2 });
  });

  it("re-confirms a plugin that asks for browser.control, saying Tavi's own takeover surface is used instead", async () => {
    const controlling: PluginUiEntry = {
      ...entry("acme.view"),
      ui: { abi: "tavi.ui/1", contributions: [{ ...contribution("acme.view"), channels: ["browser.live", "browser.control"] }] },
    };
    const { client, writes } = fakeOwner([entry("tavi.browserview"), controlling]);
    const page = await settings(client);
    await pick(page.querySelector(ROLE), "acme.view");
    expect(writes).toEqual([]);
    expect(pageOf(page).dialog().textContent).toContain(
      "It also asks to see and type into pages you take over, sign-in pages included; Tavi draws its own takeover surface, so it is not given them.",
    );
  });

  it("warns when the chosen plugin can no longer fill the role", async () => {
    const { client } = fakeOwner([entry("tavi.browserview")], { uiRoles: { "browser-view": "acme.view" } });
    const page = await settings(client);
    expect(page.textContent).toContain("Acme view can no longer show the browser");
    expect(selected(page.querySelector(ROLE))).toBe("acme.view");
  });

  it("says which contribution this page paused for flooding it with messages", async () => {
    const { client } = fakeOwner([entry("tavi.browserview"), entry("acme.view")]);
    const page = await settings(client);
    expect(page.textContent).not.toContain("Paused on this page");
    await act(async () => reportFlood(`acme.view/${contribution("acme.view").id}`));
    expect(rowIn(page, "Acme browser").textContent).toContain("Paused on this page: it sent more than 200 messages a second.");
  });

  it("places a contribution, keeping its manifest's height, or hides it", async () => {
    const { client, writes } = fakeOwner([entry("tavi.browserview")]);
    const page = await settings(client);
    await pick(page.querySelector('[aria-label="Browser"]'), "both");
    expect(JSON.parse(writes.at(-1)?.["value"] as string)).toEqual({
      "tavi.browserview/live": {
        slots: [{ slot: "chat.panel.top", show: "while-active", height: { min: 140, default: 220, max: 480 } }, { slot: "chat.panel.tab" }],
      },
    });
    await pick(page.querySelector('[aria-label="Browser"]'), "heartbeat");
    expect(JSON.parse(writes.at(-1)?.["value"] as string)).toEqual({ "tavi.browserview/live": { slots: [{ slot: "center.heartbeat" }] } });
    await pick(page.querySelector('[aria-label="Browser"]'), "hidden");
    expect(JSON.parse(writes.at(-1)?.["value"] as string)).toEqual({ "tavi.browserview/live": "hidden" });
    expect(selected(page.querySelector('[aria-label="Browser"]'))).toBe("hidden");
  });

  it("turns the view off, and says so and reads again when the settings changed elsewhere meanwhile", async () => {
    const owner = fakeOwner([entry("tavi.browserview")]);
    const page = await settings(owner.client);
    await pick(page.querySelector(ROLE), "off");
    expect(owner.writes.at(-1)).toMatchObject({ action: "set", key: "uiRoles", value: JSON.stringify({ "browser-view": "off" }) });
    expect(selected(page.querySelector(ROLE))).toBe("off");
    expect(rowIn(page, "Browser view").querySelector(".setting-saved")?.textContent).toContain("Saved");
    owner.state.conflictNext = true;
    const reads = owner.state.reads;
    await pick(page.querySelector(ROLE), "tavi.browserview");
    expect(rowIn(page, "Browser view").querySelector('[role="alert"]')?.textContent).toContain("changed elsewhere meanwhile");
    expect(owner.state.reads).toBeGreaterThan(reads);
  });

  it("shows a placement set elsewhere as such, and the built-in as unavailable when it is", async () => {
    const owner = fakeOwner([entry("acme.view")], { uiPlacements: { "acme.view/live": { slots: [{ slot: "center.browser" }] } } });
    const page = await settings(owner.client);
    // The Center's Browser is one of the places offered, as are the heartbeat and Welcome.
    expect(selected(page.querySelector('[aria-label="Acme browser"]'))).toBe("browser");
    expect(selected(page.querySelector(ROLE))).toBe("tavi.browserview");
    await open(page.querySelector(ROLE));
    expect(offeredWords()).toContain("Built-in (unavailable)");
  });
});

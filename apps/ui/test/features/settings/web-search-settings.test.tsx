// @vitest-environment jsdom
import type { SearchOrder, SearchProviderConfig } from "@tavi/contracts";
import axe from "axe-core";
import { describe, expect, it } from "vitest";

import { WebSearchSettings } from "../../../src/features/settings/WebSearchSettings.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, mountSettled as mount, pageOf } from "../../support/dom.js";
import { groupOf, rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";

/** Settings → Abilities → Web search: the services a search asks, in their order, those it does not ask, and those off. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = "2026-11-19T00:00:00.000Z";
const TAVILY: SearchProviderConfig = { providerId: "tavily", kind: "tavily", enabled: true, createdAt: at, updatedAt: at };
const BRAVE: SearchProviderConfig = { ...TAVILY, providerId: "brave", kind: "brave", credentialRef: "search.brave" };
const HOME: SearchProviderConfig = { ...TAVILY, providerId: "home", kind: "searxng", baseUrl: "http://127.0.0.1:8888" };
const off = (provider: SearchProviderConfig): SearchProviderConfig => ({ ...provider, enabled: false });

interface Listed {
  readonly providers: readonly SearchProviderConfig[];
  readonly order?: SearchOrder;
  readonly fromPlugins?: readonly string[];
  readonly truncated?: boolean;
  readonly unreadable?: readonly string[];
}

/** An owner that lists `state`, and takes an order; everything else it was asked is in `sent`. */
function owner(state: Listed) {
  let now = state;
  const sent: Record<string, unknown>[] = [];
  const client: SettingsClient = {
    request: (_command, payload) => {
      const body = payload as Record<string, unknown>;
      if (body["action"] === "list") return Promise.resolve({ ok: true, result: now } as never);
      sent.push(body);
      if (body["action"] === "order") now = { ...now, order: { asked: body["providers"] as string[], chosen: true } };
      const result = body["action"] === "test" ? { sources: [{ url: "https://a.example" }], truncated: false } : { restartRequired: false };
      return Promise.resolve({ ok: true, result } as never);
    },
  };
  return { client, sent };
}
const show = (client: SettingsClient) =>
  mount(
    <InWorkspace client={client}>
      <WebSearchSettings />
    </InWorkspace>,
  );
const order = (...providers: string[]) => ({ action: "order", workspaceId: "default", providers });

describe("Settings → Abilities → Web search", () => {
  it("shows the services in the order they are asked, and moves them", async () => {
    const { client, sent } = owner({ providers: [TAVILY, BRAVE, HOME], order: { asked: ["brave", "tavily", "home"], chosen: true } });
    const view = await show(client);
    const asked = () => rowNames(groupOf(view, "Asked, in this order"));
    const { press } = pageOf(view);
    expect(asked()).toEqual(["Brave Search", "Tavily", "SearXNG (home)"]);
    expect(["Brave Search", "Tavily"].map((name) => rowIn(view, name).querySelector(".setting-help")?.textContent)).toEqual([
      "Asked first",
      "Asked when Brave Search does not answer",
    ]);
    expect(view.querySelector('button[aria-label="Move up: Brave Search"]')).toBeNull();

    await press("Move up: SearXNG (home)");
    expect(sent.at(-1)).toEqual(order("brave", "home", "tavily"));
    expect(asked()).toEqual(["Brave Search", "SearXNG (home)", "Tavily"]);
    expect(view.textContent).toContain("Asked in this order: Brave Search, SearXNG (home), Tavily.");
    await press("More for Brave Search");
    await press("Move down");
    expect(sent.at(-1)).toEqual(order("home", "brave", "tavily"));
    await press("More for Brave Search");
    await press("Stop asking it");
    expect(sent.at(-1)).toEqual(order("home", "tavily"));
    expect(rowNames(groupOf(view, "On, but not asked"))).toEqual(["Brave Search"]);
    await press("Ask it: Brave Search");
    expect(sent.at(-1)).toEqual(order("home", "tavily", "brave"));
  });

  it("says that nothing is asked while several are on and none was chosen, and takes them as they stand", async () => {
    const { client, sent } = owner({ providers: [TAVILY, BRAVE], order: { asked: [], chosen: false } });
    const view = await show(client);
    expect(rowNames(view)).toEqual(["Nothing is asked yet", "Tavily", "Brave Search"]);
    await pageOf(view).press("Ask them in this order");
    expect(sent).toEqual([order("tavily", "brave")]);
    expect(rowNames(groupOf(view, "Asked, in this order"))).toEqual(["Tavily", "Brave Search"]);
  });

  it("tests, turns on and off, and removes a service after a yes", async () => {
    const { client, sent } = owner({ providers: [BRAVE, off(HOME)], order: { asked: ["brave"], chosen: false } });
    const view = await show(client);
    const { press, inDialog } = pageOf(view);
    expect(rowNames(groupOf(view, "In use"))).toEqual(["Brave Search"]);
    expect(rowNames(groupOf(view, "Off"))).toEqual(["SearXNG (home)"]);
    // Alone, there is no order to change.
    await press("More for Brave Search");
    expect([...view.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(["Turn off", "Remove…"]);
    await press("Turn off");
    expect(sent).toEqual([{ action: "disable", providerId: "brave" }]);
    await press("Test: Brave Search");
    expect(view.textContent).toContain("Brave Search answered with 1 result.");
    // Turned on beside the only one asked, it is asked after it.
    await press("Turn on: SearXNG (home)");
    expect(sent.slice(2)).toEqual([{ action: "enable", providerId: "home" }, order("brave", "home")]);
    await press("More for Brave Search");
    await press("Remove…");
    expect(view.querySelector("dialog")?.textContent).toContain("Its key search.brave stays stored.");
    expect(sent).toHaveLength(4);
    await inDialog("Remove");
    expect(sent.at(-1)).toEqual({ action: "remove", providerId: "brave" });
  });

  it("keeps a service's own name, address and key behind Details, and a plugin's service with its plugin", async () => {
    const { client } = owner({ providers: [BRAVE, HOME], order: { asked: ["home", "acme"], chosen: true }, fromPlugins: ["acme"] });
    const view = await show(client);
    const details = (name: string) => rowIn(view, name).querySelector("details")?.textContent;
    expect(details("SearXNG (home)")).toContain("Address: http://127.0.0.1:8888");
    expect(details("SearXNG (home)")).toContain("Works without a key");
    expect(details("Brave Search")).toContain("Key: search.brave");
    expect(details("acme")).toContain("From a plugin");
    await pageOf(view).press("More for acme");
    expect([...view.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(["Stop asking it"]);
    const result = await axe.run(view, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id }) => id)).toEqual([]);
  });

  it("says that a chosen service is off or gone, and has what is on asked in its place", async () => {
    const one = owner({ providers: [TAVILY, off(BRAVE)], order: { asked: [], chosen: true, missing: ["brave"] } });
    const view = await show(one.client);
    expect(rowIn(view, "Nothing is asked yet").textContent).toContain("Chosen, but turned off or gone: Brave Search.");
    expect(rowNames(view)).toEqual(["Nothing is asked yet", "Tavily", "Brave Search"]);
    expect(view.textContent).not.toContain("In use");
    await pageOf(view).press("Ask it: Tavily");
    expect(one.sent).toEqual([order("tavily")]);
    expect(rowNames(groupOf(view, "In use"))).toEqual(["Tavily"]);

    // A plugin's service that went away, from a chain: the others keep their order.
    const chain = owner({ providers: [TAVILY, HOME], order: { asked: ["home", "tavily"], chosen: true, missing: ["acme"] } });
    await pageOf(await show(chain.client)).press("Ask them in this order");
    expect(chain.sent).toEqual([order("home", "tavily")]);
  });

  it("asks for no order from an older owner, which has none to say", async () => {
    const view = await show(owner({ providers: [TAVILY, BRAVE] }).client);
    expect(rowNames(view)).toEqual(["Tavily", "Brave Search"]);
    expect(view.textContent).not.toContain("Move up");
  });

  it("says when there is none, and offers to add one", async () => {
    const view = await show(owner({ providers: [], order: { asked: [], chosen: false } }).client);
    expect(view.textContent).toContain("No service is set up, so Tavi cannot search the web.");
    expect(button(view, "Add service")).toBeDefined();
  });

  it("sets the commands of a long or partly unreadable list as code, not literal backticks", async () => {
    const view = await show(owner({ providers: [TAVILY], truncated: true, unreadable: ["broken"] }).client);
    expect(view.textContent).not.toContain("`");
    const codes = [...view.querySelectorAll("code")].map((code) => code.textContent);
    expect(codes).toContain("tavi search list");
    expect(codes).toContain("tavi search remove");
  });
});

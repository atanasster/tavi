// @vitest-environment jsdom
import { IDEA_DEFAULT_SETTINGS } from "@tavi/contracts";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { Abilities } from "../../../src/features/settings/Abilities.js";
import { FlightsSettings } from "../../../src/features/settings/FlightsSettings.js";
import { PricesSettings } from "../../../src/features/settings/PricesSettings.js";
import { VideoSettings } from "../../../src/features/settings/VideoSettings.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { close, offeredWords, open, pick, selected } from "../../pick.js";
import { button, clickSettled as click, fill, mountSettled as mount, pageOf } from "../../support/dom.js";
import { choiceOf, isOn, rowIn, rowNames, switchOf } from "../../support/setting-rows.js";
import { settingsOwner } from "../../support/workspace-settings.js";
import { InWorkspace } from "../../support/workspace.js";

/**
 * Settings → Abilities and its pages for flights, share prices and video: each row writes its workspace setting with
 * the revision the page read, and the default clears the key.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVERS = [
  { pluginId: "mcp.todoist", name: "Todoist", enabled: true, allowed: true },
  // Not allowed in this workspace, or not enabled: not offered.
  { pluginId: "mcp.linear", name: "Linear", enabled: true, allowed: false },
  { pluginId: "mcp.notion", name: "Notion", enabled: false, allowed: true },
].map((server) => ({
  ...server,
  state: "running",
  transport: "http",
  exposure: "auto",
  pendingVersions: [],
  waitingTools: 0,
  people: false,
  openNotices: [],
}));

/** A model, a few task apps, and Tavily to search with. */
const others = (command: string, { action }: Record<string, unknown>): unknown => {
  switch (`${command}/${String(action)}`) {
    case "models/list":
      return [{ connectionId: "ollama", label: "Ollama" }];
    case "models/roles":
      return { workspaceDefault: null, resolved: [] };
    case "models/show":
      return { catalog: [{ connectionId: "ollama", modelId: "llama3", provenance: "live", state: "available", capabilities: [] }] };
    case "mcp/list":
      return { servers: { enabled: true, workspaceId: "default", servers: SERVERS } };
    case "search/list":
      return { providers: [{ providerId: "tavily", kind: "tavily", enabled: true }], order: { asked: ["tavily"], chosen: false } };
    case "ideas/settings":
      return { settings: { ...IDEA_DEFAULT_SETTINGS, enabled: false } };
    default:
      return undefined;
  }
};
const show = (client: SettingsClient, page: ReactNode = <Abilities ideas onOpen={() => undefined} />) =>
  mount(
    <InWorkspace client={client} workspaceId="default">
      {page}
    </InWorkspace>,
  );
const set = (key: string, value: string, expectedRevision = 1) => ({
  action: "set",
  workspaceId: "default",
  key,
  value,
  expectedRevision,
});
const unset = (key: string, expectedRevision: number) => ({ action: "unset", workspaceId: "default", key, expectedRevision });

describe("Settings → Abilities", () => {
  it("says on each page's row how it is now", async () => {
    const page = await show(settingsOwner({ travelFlightSearch: false }, { answer: others }).client);
    const value = (name: string) => rowIn(page, name).querySelector(".setting-value")?.textContent;
    expect(["Web search", "Web browser", "Flights", "Share prices", "Video", "Ideas"].map((name) => [name, value(name)])).toEqual([
      ["Web search", "Tavily"],
      ["Web browser", undefined],
      ["Flights", "Off"],
      ["Share prices", "Not set up"],
      ["Video", "On"],
      ["Ideas", "Off"],
    ]);
    expect(rowIn(page, "Flights").getAttribute("href")).toBe("/settings/abilities/flights");
  });

  it("names a task and sums it up until that is turned off, by the model that is chosen", async () => {
    const { client, writes } = settingsOwner({}, { answer: others });
    const page = await show(client);
    const model = () => choiceOf(page, "Who writes them");
    expect(isOn(page, "Titles and summaries")).toBe(true);
    // The default is the fast role's model when bound, else the task's own, as the summarizer chooses it.
    expect(model()?.textContent).toContain("The Fast model, else each task’s own");
    await pick(model(), "ollama/llama3");
    expect(writes).toEqual([set("activitySummaryModel", "ollama/llama3")]);
    expect(model()?.textContent).toContain("llama3 (Ollama)");

    await click(switchOf(page, "Titles and summaries"));
    expect(writes[1]).toEqual(set("activitySummaries", "off", 2));
    expect(rowIn(page, "Titles and summaries").textContent).toContain("Saved");
    expect(rowIn(page, "Titles and summaries").textContent).toContain("called by the first line of what you asked");
    expect(model()?.hasAttribute("disabled")).toBe(true);
    // On is the default: turning them on clears the key.
    await click(switchOf(page, "Titles and summaries"));
    expect(writes[2]).toEqual(unset("activitySummaries", 3));
  });

  it("offers skills unasked until that is turned off", async () => {
    const { client, writes } = settingsOwner({}, { answer: others });
    const page = await show(client);
    await click(switchOf(page, "Skill suggestions"));
    expect(writes).toEqual([set("skillSuggestions", "off")]);
    expect(rowIn(page, "Skill suggestions").textContent).toContain("only when you ask for one");
    await click(switchOf(page, "Skill suggestions"));
    expect(writes[1]).toEqual(unset("skillSuggestions", 2));
  });

  it("offers the to-do list Tavi and the task apps that this workspace allows and has turned on", async () => {
    const { client, writes } = settingsOwner({}, { answer: others });
    const page = await show(client);
    const list = () => choiceOf(page, "Your to-do list");
    expect(selected(list())).toBe("tavi");
    await open(list());
    expect(offeredWords()).toEqual(["Tavi", "Todoist"]);
    await close();
    await pick(list(), "mcp:todoist");
    expect(writes).toEqual([set("tasksHome", "mcp:todoist")]);
    await pick(list(), "tavi");
    expect(writes[1]).toEqual(unset("tasksHome", 2));
  });

  it("still shows a saved app and a saved model that are no longer listed", async () => {
    const saved = { tasksHome: "mcp:things", activitySummaryModel: { connectionId: "gone", model: "old" } } as const;
    const page = await show(settingsOwner(saved, { answer: others }).client);
    expect(choiceOf(page, "Who writes them")?.textContent).toContain("gone/old");
    expect(selected(choiceOf(page, "Your to-do list"))).toBe("mcp:things");
    await open(choiceOf(page, "Your to-do list"));
    expect(offeredWords()).toEqual(["Tavi", "things", "Todoist"]);
    await close();
  });

  it("puts a refused change back, and says why on its row", async () => {
    const page = await show(settingsOwner({}, { answer: others, refuse: "stale revision" }).client);
    await click(switchOf(page, "Skill suggestions"));
    expect(isOn(page, "Skill suggestions")).toBe(true);
    expect(rowIn(page, "Skill suggestions").querySelector('[role="alert"]')?.textContent).toBe("stale revision");
  });

  it("leaves out what an older owner does not answer for", async () => {
    const page = await show(settingsOwner({}, { older: true }).client, <Abilities ideas={false} onOpen={() => undefined} />);
    expect(rowNames(page)).toEqual(["Web search", "Web browser", "Share prices"]);
    // No card with nothing in it.
    expect(page.textContent).not.toContain("In your chats");
  });

  it("does not call web search set up while a service it is to ask is gone", async () => {
    const gone = (command: string, payload: Record<string, unknown>): unknown =>
      command === "search" ? { providers: [], order: { asked: ["home"], chosen: true, missing: ["tavily"] } } : others(command, payload);
    const page = await show(settingsOwner({}, { answer: gone }).client);
    expect(rowIn(page, "Web search").querySelector(".setting-value")?.textContent).toBe("Not set up");
  });

  it("leaves out a page whose plugin is turned off, which says so itself", async () => {
    const { client } = settingsOwner({}, { answer: others, disabledPlugins: ["tavi.browser", "tavi.flights", "tavi.video"] });
    const names = rowNames(await show(client));
    for (const gone of ["Web browser", "Flights", "Video"]) expect(names).not.toContain(gone);
    for (const own of [<FlightsSettings key="flights" />, <VideoSettings key="video" />]) {
      const page = await show(client, own);
      expect(page.textContent).toContain("This is turned off under Plugins.");
      expect(rowNames(page)).toEqual([]);
    }
  });

  it("names where the weather comes from, with links", async () => {
    const page = await show(settingsOwner().client);
    expect(page.textContent).toContain("Weather data by Open-Meteo.com (CC BY 4.0)");
    expect(page.querySelector('a[href="https://open-meteo.com/"]')?.textContent).toBe("Open-Meteo.com");
  });
});

describe("Settings → Abilities → Flights", () => {
  it("turns the search off, and Google Flights beside it, each on its own", async () => {
    const { client, writes } = settingsOwner();
    const page = await show(client, <FlightsSettings />);
    await click(switchOf(page, "Google Flights too"));
    expect(writes).toEqual([set("travelGoogleFlights", "off")]);
    expect(isOn(page, "Search for flights")).toBe(true);
    // Google Flights off, no key is asked for.
    expect(rowNames(page)).not.toContain("SerpApi key");
    await click(switchOf(page, "Search for flights"));
    expect(writes[1]).toEqual(set("travelFlightSearch", "off", 2));
    // With no search there is nothing for Google Flights to be beside.
    expect(switchOf(page, "Google Flights too").hasAttribute("disabled")).toBe(true);
  });

  it("stores a SerpApi key for return trips, says it is stored, and removes it", async () => {
    const { client, writes } = settingsOwner();
    const page = await show(client, <FlightsSettings />);
    const { press, dialog, inDialog } = pageOf(page);
    expect(rowIn(page, "Google Flights too").textContent).toContain("one-way trips only");
    await press("Add key…");
    const store = button(dialog(), "Store key");
    expect(store?.disabled).toBe(true);
    await fill(dialog().querySelector("input"), " sk-test ");
    await inDialog("Store key");
    expect(writes).toEqual([{ command: "credentials", action: "set", reference: "serpapi", value: "sk-test" }]);
    expect(page.querySelector("dialog")).toBeNull();
    expect(rowIn(page, "SerpApi key").querySelector(".setting-value")?.textContent).toBe("Stored");
    expect(rowIn(page, "Google Flights too").textContent).toContain("return trips included");
    await press("More for SerpApi key");
    await press("Remove key");
    expect(writes[1]).toEqual({ command: "credentials", action: "delete", reference: "serpapi" });
    expect(button(page, "Add key…")).toBeDefined();
  });
});

describe("Settings → Abilities, when the stored keys cannot be read", () => {
  it.each([
    ["Share prices", <PricesSettings key="prices" />],
    ["Flights", <FlightsSettings key="flights" />],
  ])("says so under %s, and reads them again", async (_page, own) => {
    const { client } = settingsOwner();
    let refused = true;
    const page = await show(
      {
        request: (command, payload) =>
          refused && command === "credentials"
            ? Promise.resolve({ ok: false, error: { code: "UNAVAILABLE", message: "keychain locked" } } as never)
            : client.request(command, payload),
      },
      own,
    );
    expect(page.querySelector('[role="alert"]')?.textContent).toContain("keychain locked");
    refused = false;
    await pageOf(page).press("Retry");
    expect(button(page, "Add key…")).toBeDefined();
  });
});

describe("Settings → Abilities → Share prices", () => {
  it("stores the Finnhub key, and replaces it", async () => {
    const { client, writes } = settingsOwner();
    const page = await show(client, <PricesSettings />);
    const { press, dialog, inDialog } = pageOf(page);
    await press("Add key…");
    await fill(dialog().querySelector("input"), "key-test");
    await inDialog("Store key");
    expect(writes).toEqual([{ command: "credentials", action: "set", reference: "finnhub", value: "key-test" }]);
    expect(rowIn(page, "Finnhub key").textContent).toContain("Prices come from Finnhub");
    await press("Replace…");
    expect(dialog().querySelector("input")?.value).toBe("");
    await inDialog("Cancel");
    expect(writes).toHaveLength(1);
  });

  it("keeps the dialog open on a key that the owner refuses", async () => {
    const { client } = settingsOwner();
    const refusing: SettingsClient = {
      request: (command, payload) =>
        (payload as Record<string, unknown>)["action"] === "set"
          ? Promise.resolve({ ok: false, error: { code: "INVALID_INPUT", message: "no such key" } } as never)
          : client.request(command, payload),
    };
    const page = await show(refusing, <PricesSettings />);
    const { press, dialog, inDialog } = pageOf(page);
    await press("Add key…");
    await fill(dialog().querySelector("input"), "key-test");
    await inDialog("Store key");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("no such key");
  });
});

describe("Settings → Abilities → Video", () => {
  it("turns reading videos off, and keeps them for as many days as are typed", async () => {
    const { client, writes } = settingsOwner();
    const page = await show(client, <VideoSettings />);
    await click(switchOf(page, "Read videos"));
    expect(writes).toEqual([set("videoEnabled", "off")]);
    expect(rowIn(page, "Read videos").textContent).toContain("Tavi does not open videos.");
    const days = () => rowIn(page, "Days a video is kept");
    expect(days().querySelector("input")?.value).toBe("30");
    for (const bad of ["0", "3651", "7.5", "a week"]) {
      await fill(days().querySelector("input"), bad);
      expect([bad, button(days(), "Save")?.disabled]).toEqual([bad, true]);
    }
    await fill(days().querySelector("input"), "7");
    await click(button(days(), "Save"));
    expect(writes[1]).toEqual(set("videoKeepDays", "7", 2));
    expect(days().querySelector("input")?.value).toBe("7");
  });
});

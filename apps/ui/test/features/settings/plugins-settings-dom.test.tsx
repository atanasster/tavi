// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientResponse } from "@tavi/client/browser";
import type { PluginView } from "@tavi/contracts";
import { describeDisplayDeclaration } from "@tavi/contracts";

import type { SettingsClient } from "../../../src/lib/ipc.js";
import { PluginsSettings } from "../../../src/features/settings/PluginsSettings.js";
import { setLocale } from "../../../src/lib/i18n.js";
import { announced, freshAnnouncer } from "../../announced.js";
import { onDay } from "../../support/day.js";
import { InWorkspace } from "../../support/workspace.js";
import { button, click, clickSettled, fill as type, mountSettled, pageOf, unmountAll } from "../../support/dom.js";
import { choose, groupOf, isOn, rowIn, rowNames, switchOf } from "../../support/setting-rows.js";

onDay("2026-11-02T10:00:00.000Z");

beforeEach(() => void freshAnnouncer());

/** The Plugins settings page: what each control asks the owner, and what it says back. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page over `client`, its list read. */
const plugins = (client: SettingsClient, props: { readonly onPluginOff?: (pluginId: string) => void; readonly timeZone?: string } = {}) =>
  mountSettled(
    <InWorkspace client={client} {...(props.timeZone === undefined ? {} : { timeZone: props.timeZone })}>
      <PluginsSettings onOpen={() => {}} onPluginOff={props.onPluginOff} />
    </InWorkspace>,
  );
/** The page over an owner that lists `listed` and accepts everything. */
const listing = (...listed: PluginView[]): SettingsClient => ({
  request: async () => ({ ok: true, result: { plugins: listed } }) as ClientResponse,
});
const rowOf = (view: HTMLElement, id: string): HTMLElement => {
  const row = view.querySelector<HTMLElement>(`[id="plugin-row-${id}"]`);
  if (row === null) throw new Error(`no row for ${id}`);
  return row;
};
const badgesOf = (row: HTMLElement) => [...row.querySelectorAll(".badge")].map((badge) => badge.textContent);
const foldOf = (view: HTMLElement, title: string) => groupOf(view, title) as HTMLDetailsElement;
const words = (name: string, does: string, stops?: string) => ({ words: { name, does, ...(stops === undefined ? {} : { stops }) } });

const byAria = (container: HTMLElement, label: string) => container.querySelector(`[aria-label="${label}"]`);

const base = { versions: [], tools: [], configFields: {}, config: {}, description: "" } as const;
const PLUGINS: PluginView[] = [
  {
    ...base,
    id: "tavi.persistence",
    kind: "builtin",
    runsOwnerCode: true,
    name: "tavi.persistence",
    ...words("Storage", "Keeps everything in Tavi's folder."),
    enabled: true,
    core: true,
    phase: "ready",
  },
  {
    ...base,
    id: "tavi.schedules",
    kind: "builtin",
    runsOwnerCode: true,
    name: "tavi.schedules",
    ...words("Schedules", "Does what you asked for at set times.", "Nothing that you scheduled runs."),
    enabled: true,
    core: false,
    phase: "ready",
  },
  {
    ...base,
    id: "tavi.router",
    kind: "builtin",
    runsOwnerCode: true,
    name: "tavi.router",
    ...words("Routing by Jev", "Suggests the tools for a task.", "Jev no longer suggests tools."),
    description: "Jev (TypeSafe) routing provider.",
    enabled: true,
    core: false,
    phase: "ready",
  },
  {
    ...base,
    id: "acme.router",
    kind: "external",
    runsOwnerCode: true,
    name: "Acme router",
    enabled: false,
    core: false,
    versions: [
      {
        version: "1.0.0",
        reviewState: "proposed",
        contentHash: "b".repeat(64),
        installedAt: "2026-09-26T12:00:00.000Z",
        runsOwnerCode: true,
        tools: [],
        configFields: {},
        router: { features: ["tools"], batch: false, pricing: { connectionId: "plugin:acme.router", model: "acme-1" } },
      },
    ],
  },
  {
    ...base,
    id: "acme.weather",
    kind: "external",
    runsOwnerCode: true,
    name: "Weather",
    description: "Forecasts",
    enabled: false,
    // As the owner reports a plugin it has not loaded.
    phase: "not_composed",
    core: false,
    versions: [
      {
        version: "1.0.0",
        reviewState: "proposed",
        contentHash: "a".repeat(64),
        installedAt: "2026-09-26T12:00:00.000Z",
        runsOwnerCode: true,
        tools: [{ id: "acme.weather.forecast", effect: "external", description: "Get a forecast" }],
        configFields: { city: { type: "string", required: true } },
      },
    ],
    directory: "/data/plugins/acme.weather",
    tools: [{ id: "acme.weather.forecast", effect: "external", description: "Get a forecast" }],
    configFields: { city: { type: "string", required: true }, days: { type: "number" } },
    config: { days: 3 },
  },
];

/** A version somebody approved, that declares nothing. */
const APPROVED: PluginView["versions"][number] = {
  version: "1.0.0",
  reviewState: "approved",
  contentHash: "c".repeat(64),
  installedAt: "2026-09-26T12:00:00.000Z",
  runsOwnerCode: true,
  isolation: "process",
  tools: [],
  configFields: {},
};

function owner(answers: Partial<Record<string, ClientResponse>> = {}) {
  const sent: { readonly command: string; readonly payload: Record<string, unknown> }[] = [];
  const client: SettingsClient = {
    request: async (command, payload) => {
      sent.push({ command, payload: payload as Record<string, unknown> });
      const action = (payload as { action: string }).action;
      if (action === "list") return { ok: true, result: { plugins: PLUGINS } } as ClientResponse;
      return (
        answers[action] ??
        ({
          ok: true,
          result: {
            result: { pluginId: "acme.weather", name: "Weather", version: "1.0.0", created: true },
            restartRequired: action === "enable" || action === "disable",
          },
        } as ClientResponse)
      );
    },
  };
  return { client, sent };
}

describe("Plugins settings", () => {
  it("leads with what waits for a review, then what a person added, and folds Tavi's own by their names", async () => {
    const { client } = owner();
    const view = await plugins(client);
    expect(view.querySelector("h1")?.textContent).toBe("Plugins");
    expect([...view.querySelectorAll(".setting-group > h2, .setting-group summary h2")].map((title) => title.textContent)).toEqual([
      "To review",
      "You added",
      "Add more",
      "Built in",
      "Always on",
    ]);
    expect(rowNames(groupOf(view, "To review"))).toEqual(["Acme router 1.0.0", "Weather 1.0.0"]);
    expect(rowNames(groupOf(view, "You added"))).toEqual(["Acme router", "Weather"]);
    // Tavi's own are called what they are to a person; their ids are under Details.
    expect(rowNames(foldOf(view, "Built in"))).toEqual(["Routing by Jev", "Schedules"]);
    expect(isOn(view, "Schedules")).toBe(true);
    expect(rowOf(view, "tavi.schedules").querySelector(".setting-help")?.textContent).toBe("Does what you asked for at set times.");
    expect(rowOf(view, "tavi.schedules").querySelector(".setting-details code")?.textContent).toBe("tavi.schedules");
    expect(foldOf(view, "Always on").open).toBe(false);
    expect(rowOf(view, "tavi.persistence").querySelector('[role="switch"]')).toBeNull();
    // One nobody has approved has nothing to switch on, and says one thing of where it stands.
    expect(rowOf(view, "acme.weather").querySelector('[role="switch"]')).toBeNull();
    expect(rowOf(view, "acme.weather").textContent).toContain("Waits for your review");
    expect(badgesOf(rowOf(view, "acme.weather"))).toEqual([]);
  });

  it("shows a built-in whose package is not installed as such, with how to install it, and offers nothing to switch or set", async () => {
    const pdf: PluginView = {
      ...base,
      id: "tavi.pdf",
      kind: "builtin",
      runsOwnerCode: true,
      name: "tavi.pdf",
      ...words("PDF", "Reads PDF files."),
      enabled: true,
      installed: false,
      core: false,
      phase: "not_composed",
      configFields: { language: { type: "string" } },
    };
    // From an owner before the field: installed, as before; and before the words: by its id.
    const older: PluginView = {
      ...base,
      id: "tavi.video",
      kind: "builtin",
      runsOwnerCode: true,
      name: "tavi.video",
      enabled: true,
      core: false,
    };
    const view = await plugins(listing(pdf, older));
    const row = rowOf(view, "tavi.pdf");
    expect(row.querySelector(".setting-value")?.textContent).toBe("Not installed");
    expect(row.querySelector("code.command")?.textContent).toBe("tavi plugins install tavi.pdf");
    expect(row.querySelector('[role="switch"], [aria-haspopup="menu"]')).toBeNull();
    expect(isOn(view, "tavi.video")).toBe(true);
    // It is not one that a person turned off.
    expect(foldOf(view, "Built in").textContent).not.toContain("is off");
  });

  it("says which outside services a built-in reaches, on its row (SER8 UI-28)", async () => {
    const flights: PluginView = {
      ...base,
      id: "tavi.flights",
      kind: "builtin",
      runsOwnerCode: true,
      name: "tavi.flights",
      ...words("Flights", "Searches flights."),
      enabled: false,
      core: false,
      reaches: ["kiwi.com", "google.com"],
    };
    const view = await plugins(listing(flights));
    expect(rowOf(view, "tavi.flights").querySelector(".setting-help")?.textContent).toBe(
      "Searches flights. It sends what it is asked to kiwi.com, google.com.",
    );
    expect(foldOf(view, "Built in").querySelector(":scope > .setting-help")?.textContent).toContain("1 is off.");
  });

  it("says an enabled plugin not loaded yet starts with Tavi's next start, and nothing of the kind of a disabled one", async () => {
    const weather = PLUGINS.find((plugin) => plugin.id === "acme.weather")!;
    const approved = weather.versions.map((version) => ({ ...version, reviewState: "approved" as const }));
    const badges = async (enabled: boolean) => {
      unmountAll();
      const view = await plugins(listing({ ...weather, enabled, versions: approved, activeVersion: "1.0.0", isolation: "process" }));
      expect(isOn(view, "Weather")).toBe(enabled);
      return badgesOf(rowOf(view, "acme.weather"));
    };
    expect(await badges(true)).toEqual(["starts with Tavi's next start"]);
    expect(await badges(false)).toEqual([]);
  });

  it("gives a plugin that only adds to the canvas no word of a restart, and says its declaration once, with one full stop", async () => {
    const ui: NonNullable<PluginView["ui"]> = {
      abi: "tavi.ui/1",
      contributions: [
        {
          id: "live",
          title: "Browser",
          document: "index.html",
          role: "browser-view",
          placements: [{ slot: "chat.panel.top" }],
          channels: ["browser.live"],
          disclosure: "Receives live images of each page.",
        },
      ],
    };
    const view = {
      ...base,
      id: "my.browserview",
      kind: "external" as const,
      name: "My browser view",
      core: false,
      ui,
      uiOnly: true as const,
    };
    const proposed = {
      version: "1.0.0",
      reviewState: "proposed" as const,
      contentHash: "c".repeat(64),
      installedAt: "2026-09-26T12:00:00.000Z",
      runsOwnerCode: false,
      tools: [],
      configFields: {},
      ui,
    };
    const builtin = {
      ...base,
      id: "tavi.browserview",
      kind: "builtin" as const,
      name: "tavi.browserview",
      core: false,
      enabled: true,
      ui,
      uiOnly: true as const,
    };
    const mountWith = async (...listed: PluginView[]) => {
      unmountAll();
      return await plugins(listing(...listed));
    };
    const waiting = await mountWith({ ...view, runsOwnerCode: false, enabled: false, versions: [proposed] });
    await clickSettled(byAria(waiting, "Review… My browser view 1.0.0"));
    const review = pageOf(waiting).dialog().textContent ?? "";
    expect(review).toContain("Receives live images of each page.");
    expect(review).not.toContain("..");
    expect(review.split("Receives live images").length - 1).toBe(1);
    expect(rowOf(waiting, "my.browserview").textContent).not.toContain("Receives live images");
    const on = await mountWith(
      {
        ...view,
        runsOwnerCode: false,
        enabled: true,
        activeVersion: "1.0.0",
        phase: "not_composed",
        versions: [{ ...proposed, reviewState: "approved" }],
      },
      { ...builtin, runsOwnerCode: false, phase: "not_composed" },
    );
    expect(on.textContent).not.toContain("next start");
  });

  it("opens the fold of one that is not as it should be, so its state is not hidden", async () => {
    const failing = PLUGINS.map((plugin) => (plugin.core ? { ...plugin, phase: "failed" as const, error: "no disk" } : plugin));
    const view = await plugins(listing(...failing));
    expect(foldOf(view, "Always on").open).toBe(true);
    expect(foldOf(view, "Built in").open).toBe(false);
    expect(badgesOf(rowOf(view, "tavi.persistence"))).toEqual(["failed"]);
    expect(rowOf(view, "tavi.persistence").querySelector(".setting-details .failure")?.textContent).toBe("no disk");
  });

  it("reviews a proposed version by all that it declares, and approves it as a confined worker", async () => {
    const { client, sent } = owner();
    const view = await plugins(client);
    const { inDialog, dialog } = pageOf(view);
    // Its name begins with the words it shows, so saying them reaches it (WCAG 2.5.3).
    await clickSettled(byAria(view, "Review… Weather 1.0.0"));
    expect(dialog().querySelector("h2")?.textContent).toBe("Review Weather 1.0.0");
    expect([...dialog().querySelectorAll("h3")].map((title) => title.textContent)).toEqual([
      "What it adds",
      "How it runs",
      "What it asks you to set",
    ]);
    expect(dialog().textContent).toContain("acme.weather.forecast (external)");
    expect(dialog().textContent).toContain("It runs apart from Tavi, with no access to the network.");
    expect(dialog().textContent).toContain("/data/plugins/acme.weather/1.0.0");
    await inDialog("Approve 1.0.0");
    expect(sent.at(-2)).toEqual({ command: "plugins", payload: { action: "approve", pluginId: "acme.weather", version: "1.0.0" } });
    expect(view.querySelector("dialog")).toBeNull();
    expect(announced()).toBe("Approved Weather 1.0.0.");
  });

  it("says in a routing provider's review what it would receive, and how it is priced", async () => {
    const { client, sent } = owner();
    const view = await plugins(client);
    await clickSettled(byAria(view, "Review… Acme router 1.0.0"));
    const { inDialog, dialog } = pageOf(view);
    expect(dialog().textContent).toContain("Routing provider: receives task text and tool descriptions when router egress allows it.");
    expect(dialog().textContent).toContain("priced as plugin:acme.router / acme-1");
    await inDialog("Reject");
    expect(sent.at(-2)?.payload).toEqual({ action: "reject", pluginId: "acme.router", version: "1.0.0" });
    expect(announced()).toBe("Rejected Acme router 1.0.0.");
  });

  it("asks before turning one off, saying what stops, and says when a change waits for a start", async () => {
    const off: string[] = [];
    const { client, sent } = owner();
    const view = await plugins(client, { onPluginOff: (pluginId) => off.push(pluginId) });
    const { inDialog, dialog } = pageOf(view);
    await clickSettled(switchOf(view, "Schedules"));
    expect(dialog().querySelector("h2")?.textContent).toBe("Turn off Schedules?");
    // Read out as the dialog opens, not only shown in it.
    const described = document.getElementById(dialog().getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("While it is off:Nothing that you scheduled runs.");
    expect(sent.some(({ payload }) => payload["action"] === "disable")).toBe(false);
    await inDialog("Cancel");
    expect(isOn(view, "Schedules")).toBe(true);
    await clickSettled(switchOf(view, "Schedules"));
    await inDialog("Turn off");
    expect(sent.at(-2)).toEqual({ command: "plugins", payload: { action: "disable", pluginId: "tavi.schedules" } });
    expect(announced()).toBe("Turned off Schedules. This takes effect when Tavi starts again.");
    // Its status lines are taken off the chats.
    expect(off).toEqual(["tavi.schedules"]);
  });

  it("leaves a plugin's status lines on the chats when the owner refused to turn it off", async () => {
    const off: string[] = [];
    const { client } = owner({ disable: { ok: false, error: { code: "CONFLICT", message: "busy" } } as ClientResponse });
    const view = await plugins(client, { onPluginOff: (pluginId) => off.push(pluginId) });
    await clickSettled(switchOf(view, "Schedules"));
    await pageOf(view).inDialog("Turn off");
    expect(off).toEqual([]);
    expect(view.textContent).toContain("busy");
  });

  it("says a routing provider's routing stopped at once when it is turned off", async () => {
    const { client } = owner({
      disable: {
        ok: true,
        result: { result: { pluginId: "tavi.router", enabled: false }, restartRequired: true, routingStopped: true },
      } as ClientResponse,
    });
    const view = await plugins(client);
    await clickSettled(switchOf(view, "Routing by Jev"));
    await pageOf(view).inDialog("Turn off");
    expect(announced()).toBe("Turned off Routing by Jev. It stopped at once. Its code is gone when Tavi starts again.");
  });

  it("installs from an absolute path and edits settings, sending only what changed", async () => {
    const { client, sent } = owner();
    const view = await plugins(client);
    const { inDialog, dialog } = pageOf(view);
    await clickSettled(byAria(view, "Install… a plugin from a folder"));
    const path = () => dialog().querySelector("input");
    await type(path(), "relative/dir");
    await inDialog("Install");
    expect(dialog().textContent).toContain("Give the whole path");
    await type(path(), "/opt/plugins/weather");
    await inDialog("Install");
    expect(sent.find((entry) => entry.payload["action"] === "install")?.payload).toEqual({
      action: "install",
      path: "/opt/plugins/weather",
    });
    expect(announced()).toContain("Weather 1.0.0 is added.");

    await choose(groupOf(view, "You added"), "Weather", "Settings…");
    const inputs = [...dialog().querySelectorAll("input")];
    await type(inputs[0], "Sofia");
    await type(inputs[1], "");
    await inDialog("Save");
    expect(sent.find((entry) => entry.payload["action"] === "config")?.payload).toEqual({
      action: "config",
      pluginId: "acme.weather",
      set: { city: "Sofia" },
      unset: ["days"],
    });
    expect(announced()).toContain("Saved the settings of Weather.");
  });

  it("turns one that is on off before it removes it, having said what stops", async () => {
    const weather = PLUGINS.find((plugin) => plugin.id === "acme.weather")!;
    const running: PluginView = {
      ...weather,
      enabled: true,
      activeVersion: "1.0.0",
      isolation: "process",
      phase: "ready",
      commands: [{ name: "rain", description: "Says if it rains." }],
      versions: weather.versions.map((version) => ({ ...version, reviewState: "approved" as const })),
    };
    const sent: Record<string, unknown>[] = [];
    const client: SettingsClient = {
      request: async (_command, payload) => {
        sent.push(payload as Record<string, unknown>);
        return { ok: true, result: { plugins: [running], result: {}, restartRequired: false } } as ClientResponse;
      },
    };
    const view = await plugins(client);
    const { inDialog, dialog } = pageOf(view);
    await choose(view, "Weather", "Remove…");
    expect(dialog().textContent).toContain("These stop:Get a forecastIts commands: /rain.");
    await inDialog("Remove");
    expect(sent.filter(({ action }) => action !== "list")).toEqual([
      { action: "disable", pluginId: "acme.weather" },
      { action: "remove", pluginId: "acme.weather", yes: true },
    ]);
    expect(announced()).toBe("Turned off Weather. Removed Weather.");
  });

  it("says that a plugin is off now when its removal was refused, and keeps the word on the next start", async () => {
    const weather = PLUGINS.find((plugin) => plugin.id === "acme.weather")!;
    const running: PluginView = { ...weather, enabled: true, activeVersion: "1.0.0", isolation: "process", versions: [APPROVED] };
    const refusing = (refused: boolean): SettingsClient => ({
      request: async (_command, payload) => {
        const { action } = payload as { action: string };
        if (action === "remove" && refused)
          return { ok: false, error: { code: "CONFLICT", message: "it still owes a purge" } } as ClientResponse;
        return { ok: true, result: { plugins: [running], result: {}, restartRequired: action === "disable" } } as ClientResponse;
      },
    });
    for (const [refused, said] of [
      [true, "Turned off Weather. This takes effect when Tavi starts again. it still owes a purge"],
      [false, "Turned off Weather. This takes effect when Tavi starts again. Removed Weather."],
    ] as const) {
      unmountAll();
      const view = await plugins(refusing(refused));
      await choose(view, "Weather", "Remove…");
      await pageOf(view).inDialog("Remove");
      expect(view.textContent).toContain(said);
    }
  });

  it("shows a running plugin's commands and hooks under Details, and what they did from `show` once it is asked for", async () => {
    const tally: PluginView = {
      ...base,
      id: "acme.tally",
      kind: "external",
      runsOwnerCode: true,
      name: "Tally",
      enabled: true,
      core: false,
      activeVersion: "1.0.0",
      versions: [APPROVED],
      mods: [
        {
          event: "tool.check",
          onFailure: "ask",
          disclosure: "Counts tool calls.",
          reads: "Sees the input of `fs.write`, and can refuse the call.",
        },
        { event: "prompt.submit", onFailure: "skip", disclosure: "Adds the tally.", reads: "Every prompt.", contextTrusted: true },
      ],
      commands: [{ name: "tally", description: "Counts the tool calls." }],
    };
    const quiet: PluginView = {
      ...base,
      id: "acme.quiet",
      kind: "external",
      runsOwnerCode: true,
      name: "Quiet",
      enabled: true,
      core: false,
      activeVersion: "1.0.0",
      versions: [APPROVED],
      commands: [{ name: "hush", description: "Says nothing." }],
    };
    const sent: Record<string, unknown>[] = [];
    const client: SettingsClient = {
      request: async (_command, payload) => {
        const data = payload as Record<string, unknown>;
        sent.push(data);
        if (data["action"] === "list") return { ok: true, result: { plugins: [tally, quiet] } } as ClientResponse;
        const activity = {
          decisions: 2,
          failures: 1,
          pruned: true,
          recent: [
            {
              pluginId: "acme.tally",
              kind: "failure",
              event: "tool.check",
              tool: "fs.write",
              detail: "timeout: 1000 ms",
              at: "2026-10-01T12:00:00.000Z",
            },
          ],
        };
        const hookLatency = [
          { event: "tool.check", medianMs: 3, worstMs: 41, samples: 20 },
          { event: "prompt.submit", medianMs: 5, worstMs: 5, samples: 1 },
        ];
        return {
          ok: true,
          result: { plugin: data["pluginId"] === "acme.tally" ? { ...tally, hookActivity: activity, hookLatency } : quiet },
        } as ClientResponse;
      },
    };
    const view = await plugins(client, { timeZone: "Europe/Sofia" });
    const row = rowOf(view, "acme.tally");
    expect(row.textContent).toContain("Command /tally: Counts the tool calls.");
    // A tool the hook reads is code, not backticks.
    expect(row.textContent).toContain("Sees the input of fs.write, and can refuse the call.");
    expect([...row.querySelectorAll(".plugin-lines code")].map((code) => code.textContent)).toEqual(["fs.write"]);
    // A prompt.submit hook whose manifest declares its context trusted says so; the other hook does not.
    expect(row.textContent).toContain("Hook prompt.submit (trusted context) (fails: skip)");
    expect(row.textContent).toContain("Hook tool.check (fails: ask)");
    // Nothing is read until it is asked for.
    expect(sent.some((item) => item["action"] === "show")).toBe(false);
    const toggle = byAria(view, "What its hooks did: Tally");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await clickSettled(toggle);
    expect(sent.at(-1)).toEqual({ action: "show", pluginId: "acme.tally", workspaceId: "default" });
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(row.textContent).toContain(
      "2 decisions, 1 failure. Older rows were pruned: only the newest 10000 decisions and 500 failures are kept, and counted.",
    );
    // Each event's own hook time, as `tavi plugins show` says it.
    expect(byAria(view, "How long the hooks of Tally take")?.textContent).toBe(
      "tool.check: median 3 ms, worst 41 ms over its last 20 callsprompt.submit: median 5 ms, worst 5 ms over its last call",
    );
    // When, in the workspace's own zone, not an ISO timestamp.
    expect(byAria(view, "What the hooks of Tally did last")?.textContent).toBe(
      "Thu 1 Oct 15:00 failure tool.check fs.write: timeout: 1000 ms",
    );
    await clickSettled(byAria(view, "What its hooks did: Quiet"));
    expect(sent.at(-1)).toEqual({ action: "show", pluginId: "acme.quiet", workspaceId: "default" });
    expect(rowOf(view, "acme.quiet").textContent).toContain("Nothing yet.");
    // Closed, it is gone.
    await click(toggle);
    expect(row.textContent).not.toContain("2 decisions");
  });

  it("says in Bulgarian what a hook's failure does, never its rule id", async () => {
    const guard: PluginView = {
      ...base,
      id: "acme.guard",
      kind: "external",
      runsOwnerCode: true,
      name: "Guard",
      enabled: true,
      core: false,
      mods: [{ event: "tool.check", onFailure: "ask", disclosure: "Checks tool calls.", reads: "Every tool." }],
    };
    await setLocale("bg");
    try {
      const view = await plugins(listing(guard));
      expect(view.textContent).toContain("Кука tool.check (при грешка: пита)");
      expect(view.textContent).not.toContain("при грешка: ask");
    } finally {
      await setLocale("en");
    }
  });

  it("shows a tool's trusted output on the plugin and in a review, which begins with what the version changes", async () => {
    const lookup: PluginView = {
      ...base,
      id: "acme.lookup",
      kind: "external",
      runsOwnerCode: true,
      name: "Lookup",
      enabled: true,
      core: false,
      activeVersion: "1.0.0",
      isolation: "process",
      tools: [
        { id: "acme.lookup.order", effect: "read-only", description: "Look up an order", output: "trusted" },
        { id: "acme.lookup.own", effect: "read-only", description: "Its own data", output: "trusted" },
      ],
      versions: [
        {
          version: "1.0.0",
          reviewState: "approved",
          contentHash: "c".repeat(64),
          installedAt: "2026-09-26T12:00:00.000Z",
          runsOwnerCode: true,
          configFields: {},
          tools: [
            { id: "acme.lookup.order", effect: "read-only", description: "Look up an order", output: "trusted" },
            { id: "acme.lookup.own", effect: "read-only", description: "Its own data", output: "trusted" },
          ],
        },
        {
          version: "1.1.0",
          reviewState: "proposed",
          contentHash: "d".repeat(64),
          installedAt: "2026-10-14T12:00:00.000Z",
          runsOwnerCode: true,
          configFields: {},
          tools: [
            { id: "acme.lookup.order", effect: "read-only", description: "Look up an order" },
            { id: "acme.lookup.own", effect: "read-only", description: "Its own data", output: "trusted" },
          ],
        },
      ],
    };
    const view = await plugins(listing(lookup));
    expect(rowOf(view, "acme.lookup").textContent).toContain("acme.lookup.order (read-only, trusted output)");
    // The new version's order tool is no longer trusted: one thing changed.
    expect(rowIn(view, "Lookup 1.1.0").textContent).toContain("A new version with 1 change to what it may do.");
    await clickSettled(byAria(view, "Review… Lookup 1.1.0"));
    const [fresh, adds] = [...pageOf(view).dialog().querySelectorAll(".plugin-review-part")];
    expect(fresh?.textContent).toBe("New since 1.0.0acme.lookup.order (read-only)");
    expect(adds?.textContent).toBe("What it addsacme.lookup.order (read-only)acme.lookup.own (read-only, trusted output)");
  });

  it("counts a screen that a version newly has as something more, whatever its author calls a setting", async () => {
    const weather = PLUGINS.find((plugin) => plugin.id === "acme.weather")!;
    const [version] = weather.versions;
    const screen = { input: true, capabilities: { catalog: ["text"] } } as unknown as NonNullable<
      PluginView["versions"][number]["display"]
    >;
    const said = describeDisplayDeclaration(screen);
    const before = { ...version!, reviewState: "approved" as const, configFields: { city: { type: "string" as const, label: said } } };
    const view = await plugins(
      listing({
        ...weather,
        enabled: true,
        activeVersion: "1.0.0",
        isolation: "process",
        versions: [before, { ...before, reviewState: "proposed", version: "1.1.0", display: screen }],
      }),
    );
    expect(rowIn(view, "Weather 1.1.0").textContent).toContain("A new version with 1 change to what it may do.");
    await clickSettled(byAria(view, "Review… Weather 1.1.0"));
    expect(pageOf(view).dialog().querySelector(".plugin-review-part")?.textContent).toContain(said.replace(/\.$/, ""));
    // It is on: approving alone changes nothing that runs.
    expect(pageOf(view).dialog().textContent).toContain("1.0.0 goes on running until you switch to this one.");
  });

  it("offers to move a plugin that is on to a version approved since", async () => {
    const weather = PLUGINS.find((plugin) => plugin.id === "acme.weather")!;
    const [version] = weather.versions;
    const approved = { ...version!, reviewState: "approved" as const };
    const on: PluginView = {
      ...weather,
      enabled: true,
      activeVersion: "1.0.0",
      isolation: "process",
      phase: "ready",
      versions: [approved, { ...approved, version: "1.1.0" }],
    };
    const sent: Record<string, unknown>[] = [];
    const client: SettingsClient = {
      request: async (_command, payload) => {
        sent.push(payload as Record<string, unknown>);
        return { ok: true, result: { plugins: [on], result: {}, restartRequired: true } } as ClientResponse;
      },
    };
    const view = await plugins(client);
    expect(rowIn(view, "Weather 1.1.0").querySelector(".setting-help")?.textContent).toBe("You approved it. 1.0.0 runs until you switch.");
    await clickSettled(byAria(view, "Switch to Weather 1.1.0"));
    expect(sent.filter(({ action }) => action !== "list")).toEqual([{ action: "enable", pluginId: "acme.weather" }]);
    expect(announced()).toBe("Weather 1.1.0 is chosen. This takes effect when Tavi starts again.");
    // On the newest, or off, there is nothing to move to.
    for (const settled of [
      { ...on, activeVersion: "1.1.0" },
      { ...on, enabled: false },
    ]) {
      unmountAll();
      expect(rowNames(groupOf(await plugins(listing(settled)), "You added"))).toEqual(["Weather"]);
    }
  });

  it("says a new version that asks for nothing more does so", async () => {
    const weather = PLUGINS.find((plugin) => plugin.id === "acme.weather")!;
    const [version] = weather.versions;
    const view = await plugins(
      listing({
        ...weather,
        enabled: true,
        activeVersion: "1.0.0",
        isolation: "process",
        versions: [
          { ...version!, reviewState: "approved" },
          { ...version!, version: "1.0.1" },
        ],
      }),
    );
    expect(rowIn(view, "Weather 1.0.1").textContent).toContain("A new version that asks for nothing more.");
  });

  it("shows a version's apps block as its author's words, never as Tavi's", async () => {
    const notes: PluginView = {
      ...base,
      id: "acme.notes",
      kind: "external",
      runsOwnerCode: true,
      name: "Notes",
      enabled: false,
      core: false,
      versions: [
        {
          version: "1.0.0",
          reviewState: "proposed",
          contentHash: "f".repeat(64),
          installedAt: "2026-10-16T12:00:00.000Z",
          runsOwnerCode: true,
          configFields: {},
          tools: [],
          apps: {
            abi: "tavi.apps/1",
            apps: [
              {
                id: "acme-notes",
                name: "Notes",
                summary: "Keeps your notes safe",
                category: "notes",
                scopes: [{ scope: "notes.read", says: "Reads every note", access: "read", optional: false }],
                tools: { find: { title: "Find a note", says: "Searches all notes" } },
                dataClass: "personal",
                accountScope: "owner",
              },
            ],
          },
        },
      ],
    };
    const view = await plugins(listing(notes));
    await clickSettled(byAria(view, "Review… Notes 1.0.0"));
    const line = view.querySelector('[data-source="author"]');
    expect(line?.parentElement?.querySelector("h3")?.textContent).toBe("In its author's words");
    expect(line?.textContent).toBe(
      `App acme-notes (notes, personal data), in its author's words: name "Notes"; summary "Keeps your notes safe"; scope notes.read (read) "Reads every note"; tool find "Find a note" "Searches all notes".`,
    );
  });

  it("shows where each version would run, and leaves one with no sandbox to Tavi's computer", async () => {
    const proposed = {
      reviewState: "proposed",
      contentHash: "e".repeat(64),
      installedAt: "2026-10-14T12:00:00.000Z",
      runsOwnerCode: true,
      configFields: {},
      tools: [],
    } as const;
    const chat: PluginView = {
      ...base,
      id: "acme.chat",
      kind: "external",
      runsOwnerCode: true,
      name: "Chat",
      enabled: true,
      core: false,
      activeVersion: "1.0.0",
      isolation: "in-process",
      versions: [
        {
          ...proposed,
          version: "1.0.0",
          reviewState: "approved",
          isolation: "in-process",
          workerRefusal: "it supplies messaging channels, which the owner uses as live objects a worker cannot hand over",
        },
        {
          ...proposed,
          version: "1.1.0",
          workerRefusal: "it supplies messaging channels, which the owner uses as live objects a worker cannot hand over",
        },
      ],
    };
    const tool: PluginView = {
      ...base,
      id: "acme.tool",
      kind: "external",
      runsOwnerCode: true,
      name: "Tool",
      enabled: true,
      core: false,
      activeVersion: "1.0.0",
      isolation: "process",
      versions: [
        { ...proposed, version: "1.0.0", reviewState: "approved", isolation: "process" },
        { ...proposed, version: "2.0.0", networkDomains: ["api.acme.test"], rawSecrets: ["token"] },
      ],
    };
    const sent: Record<string, unknown>[] = [];
    const client: SettingsClient = {
      request: async (_command, payload) => {
        const data = payload as Record<string, unknown>;
        sent.push(data);
        return {
          ok: true,
          result:
            data["action"] === "list"
              ? { plugins: [chat, tool] }
              : {
                  result: { pluginId: data["pluginId"], version: data["version"], reviewState: "approved", isolation: "in-process" },
                  restartRequired: false,
                },
        } as ClientResponse;
      },
    };
    const view = await plugins(client);
    const { dialog, inDialog } = pageOf(view);
    // One that runs inside Tavi says so on its row, for as long as it does.
    expect(badgesOf(rowOf(view, "acme.chat"))).toEqual(["no sandbox"]);
    expect(badgesOf(rowOf(view, "acme.tool"))).toEqual([]);
    expect(rowOf(view, "acme.tool").textContent).toContain("It runs apart from Tavi, in the sandbox.");
    // The review says why it cannot run apart from Tavi, and offers no approval the owner would refuse: that is the terminal's.
    await clickSettled(byAria(view, "Review… Chat 1.1.0"));
    expect(dialog().textContent).toContain(
      "It cannot run apart from Tavi: it supplies messaging channels, which the owner uses as live objects a worker cannot hand over. Approved, it runs inside Tavi with NO SANDBOX, and may do all that Tavi may.",
    );
    expect(button(dialog(), "Approve 1.1.0")).toBeUndefined();
    expect(button(dialog(), "Reject")).toBeDefined();
    expect(dialog().querySelector("code.command")?.textContent).toBe("tavi plugins approve acme.chat 1.1.0 --in-process");
    // Approved in the terminal, the page reads the list again when the person comes back to it.
    const listed = sent.filter((item) => item["action"] === "list").length;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(sent.filter((item) => item["action"] === "list").length).toBeGreaterThan(listed));
    await inDialog("Cancel");
    // One that can run apart is approved so: it says what it reaches and which secrets it is given.
    await clickSettled(byAria(view, "Review… Tool 2.0.0"));
    expect(dialog().textContent).toContain("It runs apart from Tavi, and reaches only api.acme.test.");
    expect(dialog().textContent).toContain("It is given the real token, not a stand-in.");
    await inDialog("Approve 2.0.0");
    expect(sent.filter((item) => item["action"] === "approve").at(-1)).toEqual({
      action: "approve",
      pluginId: "acme.tool",
      version: "2.0.0",
    });
    expect(sent.some((item) => item["inProcess"] !== undefined)).toBe(false);
  });

  it("keeps a review open with the owner's refusal in words", async () => {
    const { client } = owner({
      approve: { ok: false, error: { code: "CONFLICT", message: "plugin acme.weather@1.0.0 was already rejected" } } as ClientResponse,
    });
    const view = await plugins(client);
    await clickSettled(byAria(view, "Review… Weather 1.0.0"));
    await pageOf(view).inDialog("Approve 1.0.0");
    expect(pageOf(view).dialog().querySelector('[role="alert"]')?.textContent).toContain("was already rejected");
  });
});

it("edits provider-only instances and sends validated credential references through IPC", async () => {
  const provider: PluginView = {
    ...base,
    id: "acme.models",
    kind: "external",
    runsOwnerCode: true,
    name: "Acme Models",
    enabled: true,
    core: false,
    versions: [
      {
        version: "0.1.0",
        reviewState: "approved",
        contentHash: "a".repeat(64),
        installedAt: "2026-09-28T00:00:00.000Z",
        runsOwnerCode: true,
        tools: [],
        configFields: {},
        capabilities: [
          {
            id: "model",
            kind: "model",
            settings: { model: { type: "string", required: true, description: "Model" } },
            credentials: ["apiKey"],
            disclosure: "Sends model history",
          },
        ],
      },
    ],
  };
  const sent: Record<string, unknown>[] = [];
  const client: SettingsClient = {
    request: async (_command, payload) => {
      const data = payload as Record<string, unknown>;
      sent.push(data);
      return {
        ok: true,
        result: data["action"] === "list" ? { plugins: [provider] } : { result: {}, restartRequired: true },
      } as ClientResponse;
    },
  };
  const view = await plugins(client);
  await choose(view, "Acme Models", "Settings…");
  await click(button(document.body, "Add an account"));
  const input = (label: string) => {
    const found = byAria(document.body, label);
    if (!(found instanceof HTMLInputElement)) throw new Error(label);
    return found;
  };
  await type(input("Account 1: its name here"), "home");
  await type(input("Account 1: account ID"), "home");
  await type(input("Account 1: model"), "model-one");
  await type(input("Account 1: name of the key for apiKey"), "wrong.namespace");
  await click(button(document.body, "Save"));
  expect(document.body.textContent).toContain("must use its instance namespace");
  expect(sent.some((item) => item["action"] === "config")).toBe(false);
  await type(input("Account 1: name of the key for apiKey"), "plugins.acme.models.home.key");
  await click(button(document.body, "Save"));
  expect(sent.find((item) => item["action"] === "config")).toEqual({
    action: "config",
    pluginId: "acme.models",
    set: {},
    unset: [],
    instances: [
      {
        id: "home",
        factory: "model",
        workspaceId: "default",
        accountId: "home",
        settings: { model: "model-one" },
        credentials: { apiKey: "plugins.acme.models.home.key" },
      },
    ],
  });
  expect(view.textContent).toContain("This takes effect when Tavi starts again.");
});

it("names a plugin's settings by their labels, each with one hint under its own field, and marks a row's state as a state", async () => {
  const places: PluginView = {
    ...base,
    id: "places.open",
    kind: "external",
    runsOwnerCode: true,
    name: "Places",
    description: "Configured with `tavi places`.",
    enabled: true,
    core: false,
    phase: "stopped",
    activeVersion: "0.1.0",
    versions: [{ ...APPROVED, version: "0.1.0" }],
    configFields: {
      contact: { type: "string", label: "Contact", description: "An email or URL OpenStreetMap can reach you at." },
      afdcKey: { type: "credential", description: "Your free api.data.gov key." },
    },
  };
  const client: SettingsClient = {
    request: async (_command, payload) =>
      (payload as { action: string }).action === "list"
        ? ({ ok: true, result: { plugins: [places] } } as ClientResponse)
        : ({ ok: true, result: {} } as ClientResponse),
  };
  const view = await plugins(client);
  const row = rowOf(view, "places.open");
  // Backticks in a description are code, not literal marks; its phase is a toned state.
  expect(row.querySelector(".setting-help code")?.textContent).toBe("tavi places");
  expect(row.textContent).not.toContain("`");
  expect(row.querySelector(".badge.badge-muted")?.textContent).toBe("stopped");

  await choose(view, "Places", "Settings…");
  const dialog = document.querySelector("dialog")!;
  const labels = [...dialog.querySelectorAll("label")].map((label) => label.textContent);
  expect(labels).toEqual(["Contact", "afdcKey"]);
  const hintOf = (label: string) => {
    const input = dialog.querySelector<HTMLInputElement>(
      `#${[...dialog.querySelectorAll("label")].find((l) => l.textContent === label)!.htmlFor}`,
    )!;
    return document.getElementById(input.getAttribute("aria-describedby")!)?.textContent;
  };
  expect(hintOf("Contact")).toBe("An email or URL OpenStreetMap can reach you at.");
  expect(hintOf("afdcKey")).toBe(
    "Your free api.data.gov key. A key's name, never the key: keep the key under Stored keys, by the same name.",
  );
});

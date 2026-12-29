import { resolve } from "node:path";

import { createFixtureModel } from "@tavi/test-support/fakes";
import { describe, expect, it, vi } from "vitest";

import type { ConnectableApp, PermissionsRulesResult } from "@tavi/contracts";

import { namedTools } from "../../src/features/apps/named-tools.js";
import { EXIT, main } from "../../src/main.js";
import { ATTACHED, useAttachedOwners } from "../support/attached-owner.js";

const app = (name: string, tools: readonly [toolId: string, title: string][]) =>
  ({ name, tools: tools.map(([toolId, title]) => ({ toolId, title })) }) as unknown as ConnectableApp;

const CALENDAR = app("Calendar", [
  ["mcp.calendar.list_events", "List events"],
  ["mcp.calendar.create_event", "Create an event"],
]);
const NOTES = app("Notes", [["mcp.notes.read_note", "Read a note"]]);

describe("what apps call their tools", () => {
  it("names one tool by its app and its title, and a whole app's by the app", () => {
    expect(namedTools([NOTES, CALENDAR], ["mcp.calendar.create_event", "mcp.calendar.*"])).toEqual({
      "mcp.calendar.create_event": { app: "Calendar", title: "Create an event" },
      "mcp.calendar.*": { app: "Calendar" },
    });
  });

  it("says nothing of a tool that no app has, one that only starts alike included", () => {
    expect(namedTools([NOTES, CALENDAR], ["web_search", "mcp.cal.*", "mcp.calendar.create", "mcp.gone.read"])).toEqual({});
    expect(namedTools([app("Empty", [])], ["mcp.empty.*"])).toEqual({});
  });

  it("does not give a rule for every tool to whichever app comes first", () => {
    expect(namedTools([NOTES], ["*", "mcp.*.*"])).toEqual({});
  });
});

describe("the rules an owner answers a page with", () => {
  const owners = useAttachedOwners("tavi-named-tools-");

  it("name a plugin's tool by its app, and are answered without it when the apps cannot be read", ATTACHED, async () => {
    const directory = owners.tempDirectory();
    const units = resolve(import.meta.dirname, "../../../../examples/plugins/acme-units");
    for (const argv of [
      ["plugins", "install", units],
      ["plugins", "approve", "acme.units", "0.1.0"],
      ["plugins", "enable", "acme.units"],
      ["permissions", "add", "--tool", "acme.units.convert", "--decision", "allow"],
    ])
      expect(
        await main([...argv, "--data-dir", directory], { io: { stdout: () => {}, stderr: () => {}, isTty: false } }),
        argv.join(" "),
      ).toBe(EXIT.ok);
    const { handle } = await owners.startOwner(createFixtureModel({ turns: [] }), { directory });
    const client = await owners.attach(handle);
    let asked = 0;
    const rules = async (): Promise<PermissionsRulesResult> => {
      const answer = await client.request("permissions", { action: "rules", workspaceId: "default" }, `rules-${String(++asked)}`);
      if (!answer.ok) throw new Error(answer.error?.message);
      return answer.result as PermissionsRulesResult;
    };
    expect((await rules()).tools).toEqual({ "acme.units.convert": { app: "Units", title: "convert" } });

    const { registry } = handle.runtime.plugins;
    vi.spyOn(registry, "list").mockRejectedValue(new Error("the plugins cannot be read"));
    const unnamed = await rules();
    expect(unnamed.rules.map(({ toolPattern }) => toolPattern)).toContain("acme.units.convert");
    expect(unnamed.tools).toEqual({});
  });
});

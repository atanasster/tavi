// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { Advanced } from "../../../src/features/settings/Advanced.js";
import { pick, selected } from "../../pick.js";
import { button, clickSettled as click, fill, mountSettled as mount, unmountAll } from "../../support/dom.js";
import { choiceOf, groupOf, rowIn, rowNames } from "../../support/setting-rows.js";
import { settingsOwner } from "../../support/workspace-settings.js";
import { InWorkspace } from "../../support/workspace.js";

/** Settings → Advanced: rarely used tools, setup again, and deleting everything. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;
/** An owner that can be deleted: `asked` holds how that was confirmed. */
function owner() {
  const asked: unknown[] = [];
  const answer = (command: string, body: Record<string, unknown>): unknown => {
    if (command !== "reset-instance") return undefined;
    asked.push(body);
    return { resetting: true };
  };
  return { ...settingsOwner({}, { answer }), asked };
}

describe("what Settings → Advanced leads to", () => {
  const listed = (answers: Readonly<Record<string, unknown>>) =>
    settingsOwner({}, { answer: (command, body) => (body["action"] === "list" ? answers[command] : undefined) }).client;
  const plugin = (id: string, kind: string, more: object = {}) => ({ id, kind, name: id, core: false, versions: [], ...more });

  it("says how many plugins and keys there are, and what waits for a review", async () => {
    const client = listed({
      plugins: {
        plugins: [
          plugin("acme.units", "external", { versions: [{ version: "1.3.0", reviewState: "proposed" }] }),
          plugin("acme.recipes", "external"),
          plugin("mcp.todoist", "mcp", { versions: [{ version: "1.0.0", reviewState: "proposed" }] }),
          plugin("tavi.reminders", "builtin"),
          plugin("tavi.clock", "builtin", { core: true }),
        ],
      },
    });
    for (const reference of ["openrouter", "serpapi"]) await client.request("credentials", { action: "set", reference, value: "x" });
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    const link = (name: string) => [...page.querySelectorAll(".setting-link")].find((row) => row.textContent?.startsWith(name));
    // An MCP server is an app, and a core plugin nothing to choose: neither is counted.
    expect(link("Plugins")?.querySelector(".setting-help")?.textContent).toBe("2 you added · 1 built in");
    expect(link("Plugins")?.querySelector(".setting-value")?.textContent).toBe("1 to review");
    expect(link("Stored keys")?.querySelector(".setting-value")?.textContent).toBe("2");
    // Deleting everything stands last on the page.
    expect(rowNames(groupOf(page, "Start over")).at(-1)).toBe("Delete everything");
    expect([...page.querySelectorAll(".setting-group")].at(-1)).toBe(groupOf(page, "Start over"));
  });

  it("leads to both without their numbers when the owner does not say them", async () => {
    const { client } = settingsOwner();
    const silent: typeof client = {
      request: (command, payload) => (command === "workspace-settings" ? client.request(command, payload) : new Promise<never>(() => {})),
    };
    const page = await mount(
      <InWorkspace client={silent} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    expect(page.querySelectorAll(".setting-link")).toHaveLength(2);
    expect(page.querySelector(".setting-link .setting-value")).toBeNull();
  });
});

describe("rarely used tools in Settings → Advanced", () => {
  it("are looked up automatically, always or never, and automatic clears the key", async () => {
    const { client, writes } = owner();
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    const choice = () => choiceOf(page, "Rarely used tools");
    expect(selected(choice())).toBe("auto");
    await pick(choice(), "off");
    expect(writes).toEqual([{ action: "set", workspaceId: "default", key: "toolDeferral", value: "off", expectedRevision: 1 }]);
    expect(selected(choice())).toBe("off");
    await pick(choice(), "auto");
    expect(writes[1]).toEqual({ action: "unset", workspaceId: "default", key: "toolDeferral", expectedRevision: 2 });
  });
});

describe("Delete everything in Settings → Advanced", () => {
  it("asks for the typed word, sends it, and hands the page over to start again", async () => {
    const { client, asked } = owner();
    let reset = 0;
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} onReset={() => (reset += 1)} />
      </InWorkspace>,
    );
    await click(button(page, "Delete…"));
    const confirm = () => button(page, "Delete everything") as HTMLButtonElement;
    const field = page.querySelector<HTMLInputElement>("dialog input");
    expect(page.querySelector("dialog label")?.textContent).toBe("Type reset to confirm");
    expect(confirm().disabled).toBe(true);
    await fill(field, "Reset");
    expect(confirm().disabled).toBe(true);
    await fill(field, "reset");
    expect(confirm().disabled).toBe(false);

    await click(confirm());
    expect(asked).toEqual([{ confirm: "reset" }]);
    expect(reset).toBe(1);
    expect(page.querySelector("dialog")).toBeNull();
    expect(page.textContent).toContain("This page starts over once Tavi is back.");
  });

  it("names the terminal's command where people sign in, and offers nothing to press", async () => {
    const { client } = owner();
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household onOpen={noop} />
      </InWorkspace>,
    );
    expect(button(page, "Delete…")).toBeUndefined();
    const row = rowIn(page, "Delete everything");
    expect(row.querySelector(".setting-value")?.textContent).toBe("Changed on Tavi's computer");
    expect(row.querySelector(".setting-details")?.textContent).toContain("tavi reset --yes");
  });

  it("sends nothing when cancelled", async () => {
    const { client, asked } = owner();
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    await click(button(page, "Delete…"));
    await click(button(page, "Cancel"));
    expect(page.querySelector("dialog")).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("Going through setup again in Settings → Advanced", () => {
  it("opens every setup step through onRunSetup, writing nothing, and is absent where the owner offers no setup", async () => {
    const { client, asked } = owner();
    let runs = 0;
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced
          household={false}
          onOpen={noop}
          onRunSetup={() => {
            runs += 1;
          }}
        />
      </InWorkspace>,
    );
    expect(page.textContent).toContain("Go through setup again");
    await click(button(page, "Start"));
    expect(runs).toBe(1);
    expect(asked).toEqual([]);
    unmountAll();
    const without = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    expect(button(without, "Start")).toBeUndefined();
    expect(without.textContent).not.toContain("Go through setup again");
  });
});

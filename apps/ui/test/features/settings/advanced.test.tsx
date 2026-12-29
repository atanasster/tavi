// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { Advanced } from "../../../src/features/settings/Advanced.js";
import { pick, selected } from "../../pick.js";
import { button, clickSettled as click, fill, mountSettled as mount, unmountAll } from "../../support/dom.js";
import { choiceOf } from "../../support/setting-rows.js";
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

describe("Reset instance in Settings → Advanced", () => {
  it("asks for the typed word, sends it, and hands the page over to start again", async () => {
    const { client, asked } = owner();
    let reset = 0;
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} onReset={() => (reset += 1)} />
      </InWorkspace>,
    );
    await click(button(page, "Reset instance…"));
    const confirm = () => button(page, "Reset instance") as HTMLButtonElement;
    const field = page.querySelector<HTMLInputElement>('input[aria-label="type reset to confirm"]') as HTMLInputElement;
    expect(confirm().disabled).toBe(true);
    await fill(field, "Reset");
    expect(confirm().disabled).toBe(true);
    await fill(field, "reset");
    expect(confirm().disabled).toBe(false);

    await click(confirm());
    expect(asked).toEqual([{ confirm: "reset" }]);
    expect(reset).toBe(1);
    expect(page.querySelector('input[aria-label="type reset to confirm"]')).toBeNull();
    expect(page.textContent).toContain("this page reloads when it is back");
  });

  it("names the terminal's command where people sign in, and offers nothing to press", async () => {
    const { client } = owner();
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household onOpen={noop} />
      </InWorkspace>,
    );
    expect(button(page, "Reset instance…")).toBeUndefined();
    expect(page.querySelector(".danger-zone")?.textContent).toContain("only a terminal can reset it: tavi reset --yes.");
  });

  it("sends nothing when cancelled", async () => {
    const { client, asked } = owner();
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    await click(button(page, "Reset instance…"));
    await click(button(page, "Cancel"));
    expect(page.querySelector('input[aria-label="type reset to confirm"]')).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("Run setup again in Settings → Advanced", () => {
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
    expect(page.textContent).toContain("Go through every setup step again");
    await click(button(page, "Run setup again"));
    expect(runs).toBe(1);
    expect(asked).toEqual([]);
    unmountAll();
    const without = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Advanced household={false} onOpen={noop} />
      </InWorkspace>,
    );
    expect(button(without, "Run setup again")).toBeUndefined();
    expect(without.textContent).not.toContain("Go through every setup step again");
  });
});

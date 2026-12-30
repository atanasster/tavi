// @vitest-environment jsdom
import { rowDeeds } from "../../support/menu.js";
import { describe, expect, it } from "vitest";

import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { Sidebar } from "../../../src/features/sessions/Sidebar.js";
import { inBulgarian } from "../../support/bulgarian.js";
import { mount } from "../../support/dom.js";
import { listing, taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The sidebar in Bulgarian: its sections, its search and what its rows say. */

inBulgarian();

const noop = () => undefined;

describe("the sidebar in Bulgarian", () => {
  it("names its sections, its search and what a row says", async () => {
    const rows = [
      row("chat", "Book the room", { needs: ["question"] }),
      row("group", "Family", { conversationHome: { kind: "group", epoch: 0 } }),
      row("run", "Digest", { chatKind: "run" }),
    ];
    const state: CanvasState = {
      connection: "ready",
      runs: [],
      directory: listing(rows, { devices: [{ id: "lamp", name: "Lamp", connected: false, batteryLow: true }] }),
    };
    const store = { getSnapshot: () => state } as unknown as CanvasStore;
    const page = await mount(
      <InWorkspace client={{ request: () => new Promise<never>(() => undefined) }} workspaceId="default" timeZone="UTC">
        <Sidebar
          state={state}
          store={store}
          onScreen={{}}
          onOpenChat={noop}
          onOpenDevice={noop}
          onChats={noop}
          deeds={rowDeeds()}
          begin={{ own: noop, unremembered: noop }}
        />
      </InWorkspace>,
    );
    expect([...page.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
      "Моите чатове 1",
      "Хора 1",
      "Устройства 1",
      "Автоматични 1",
    ]);
    expect(page.textContent).toContain("1 чака теб");
    expect(page.textContent).toContain("Слаба батерия");
    expect(page.querySelector("input")?.getAttribute("placeholder")).toBe("Търси чатове и устройства…");
    expect(page.querySelector('[aria-label="Още действия за Book the room"]')).not.toBeNull();
    for (const word of ["Needs you", "People", "Devices", "Automatic", "Workspace", "Search"]) expect(page.textContent).not.toContain(word);
  });
});

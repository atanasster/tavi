// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadChatPanel, saveChatPanel } from "../../../src/features/chat-panel/ChatPanel.js";
import { Setup, type SetupPart } from "../../../src/features/chat-panel/Setup.js";
import { CHAT_PANEL_TABS, formerPanelTab, setupSectionOf } from "../../../src/features/chat-panel/tabs.js";
import { click, mount, rerender, unmountAll } from "../../support/dom.js";

afterEach(() => {
  unmountAll();
  window.localStorage.clear();
});

describe("the panel's three tabs", () => {
  it("are Activity, Files and Setup, and a tab from before opens where its content is now", () => {
    expect(CHAT_PANEL_TABS).toEqual(["activity", "files", "setup"]);
    expect(formerPanelTab("schedule")).toEqual({ tab: "activity" });
    expect(formerPanelTab("memory")).toEqual({ tab: "setup", section: "memory" });
    expect(formerPanelTab("instructions")).toEqual({ tab: "setup", section: "instructions" });
    expect(formerPanelTab("details")).toEqual({ tab: "setup", section: "details" });
    // Not a name the panel ever had, nor one of an object's own.
    expect(formerPanelTab("telepathy")).toBeUndefined();
    expect(formerPanelTab("toString")).toBeUndefined();
    expect(formerPanelTab(undefined)).toBeUndefined();
  });

  it("reads a stored tab from before as its new place, and an unknown one as Activity", () => {
    const stored = (tab: string) => ({ getItem: (key: string) => (key.endsWith(".tab") ? tab : "true") });
    expect(loadChatPanel(stored("memory"))).toEqual({ open: true, tab: "setup", section: "memory" });
    expect(loadChatPanel(stored("schedule"))).toEqual({ open: true, tab: "activity" });
    expect(loadChatPanel(stored("setup"))).toEqual({ open: true, tab: "setup" });
    expect(loadChatPanel(stored("nonsense"))).toEqual({ open: true, tab: "activity" });
  });

  it("remembers which of Setup's sections the reader left open, or that they folded it", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    saveChatPanel({ open: true, tab: "setup", section: "details" }, storage);
    expect(loadChatPanel(storage)).toEqual({ open: true, tab: "setup", section: "details" });
    // Another tab picked, Setup untouched: its section stands.
    saveChatPanel({ open: true, tab: "files" }, storage);
    expect(loadChatPanel(storage)).toEqual({ open: true, tab: "files", section: "details" });
    saveChatPanel({ open: false, tab: "setup", section: null }, storage);
    expect(loadChatPanel(storage)).toEqual({ open: false, tab: "setup", section: null });
    kept.set("tavi.chatpanel.section", "telepathy");
    expect(loadChatPanel(storage)).toEqual({ open: false, tab: "setup" });
  });

  it("opens Setup on its first section unless one is named, and on none once the reader folded it", () => {
    expect(setupSectionOf(undefined)).toBe("instructions");
    expect(setupSectionOf("details")).toBe("details");
    expect(setupSectionOf(null)).toBeUndefined();
  });
});

describe("Setup", () => {
  const parts = (drawn: string[]): SetupPart[] => [
    {
      section: "instructions",
      label: "Instructions",
      badge: "dot",
      render: () => {
        drawn.push("instructions");
        return <p>how to work</p>;
      },
    },
    {
      section: "memory",
      label: "Memory",
      badge: 2,
      render: () => {
        drawn.push("memory");
        return <p>what it knows</p>;
      },
    },
    { section: "details", label: "Details", badge: 0, render: () => <p>its ids</p> },
  ];

  it("draws only the open section, marks each heading with what it holds, and asks to open or fold on a press", async () => {
    const drawn: string[] = [];
    const onOpen = vi.fn();
    const page = await mount(<Setup parts={parts(drawn)} open="memory" onOpen={onOpen} />);
    const toggles = [...page.querySelectorAll<HTMLButtonElement>(".chat-setup-toggle")];
    expect(toggles.map((toggle) => [toggle.querySelector("span")?.textContent, toggle.getAttribute("aria-expanded")])).toEqual([
      ["Instructions", "false"],
      ["Memory", "true"],
      ["Details", "false"],
    ]);
    // A folded section's body is never made: it asks the owner for nothing.
    expect(drawn).toEqual(["memory"]);
    expect(page.querySelectorAll(".chat-setup-body")).toHaveLength(1);
    expect(page.querySelector(".chat-setup-body")?.textContent).toBe("what it knows");
    // A mark says what it is to a screen reader; a count of nothing is no mark.
    expect(toggles[0]?.querySelector(".chat-panel-dot")?.getAttribute("aria-label")).toBe("changed");
    expect(toggles[1]?.querySelector(".chat-panel-count")?.getAttribute("aria-label")).toBe("2 waiting");
    expect(toggles[2]?.querySelector(".chat-panel-count, .chat-panel-dot")).toBeNull();

    await click(toggles[0]);
    expect(onOpen).toHaveBeenLastCalledWith("instructions");
    await click(toggles[1]);
    expect(onOpen).toHaveBeenLastCalledWith(undefined);
    await rerender(<Setup parts={parts(drawn)} open={undefined} onOpen={onOpen} />);
    expect(page.querySelectorAll(".chat-setup-body")).toHaveLength(0);
    // A section this chat does not have, remembered from one that does: the first is open, never all folded.
    await rerender(<Setup parts={parts(drawn)} open="reach" onOpen={onOpen} />);
    expect(page.querySelector('.chat-setup-toggle[aria-expanded="true"] span')?.textContent).toBe("Instructions");
  });
});

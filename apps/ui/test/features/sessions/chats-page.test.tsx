// @vitest-environment jsdom
import type { SidebarChange, SidebarDevice, SidebarPlace, TaskListRow } from "@tavi/contracts";
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { ChatsPage } from "../../../src/features/sessions/ChatsPage.js";
import type { ChatsView } from "../../../src/features/shell/route.js";
import { delay } from "../../../src/lib/delay.js";
import { focusRowMenu } from "../../../src/lib/focus-row-menu.js";
import { pick } from "../../pick.js";
import { button, clickSettled, fill, mountSettled, settle, unmountAll } from "../../support/dom.js";
import { chooseFrom, entryName, menuEntries, rowDeeds, rowMenu } from "../../support/menu.js";
import { listing, taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const LAMP: SidebarDevice = { id: "lamp", name: "Lamp", room: "Hall", connected: true, reading: { value: 21.4, unit: "°C" } };

/** One page of the list, whose owner answers `pages` by the cursor asked for. */
async function page(
  view: ChatsView,
  pages: Readonly<Record<string, readonly TaskListRow[]>>,
  devices: readonly SidebarDevice[] = [],
  /** What deleting each chat, or reading the page of each cursor, is refused with; those it does not name are answered. */
  refusals: Readonly<Record<string, string>> = {},
) {
  const asked: Record<string, unknown>[] = [];
  const client = {
    request: async (_command: string, payload: unknown) => {
      const input = payload as Record<string, unknown>;
      asked.push(input);
      if (input["action"] === "delete") {
        const message = refusals[input["taskId"] as string];
        return message === undefined
          ? { ok: true, result: { taskId: input["taskId"], memories: 0 } as never }
          : { ok: false, error: { code: "CONFLICT", message } };
      }
      const at = (input["cursor"] as string | undefined) ?? "";
      const refused = refusals[`page ${at}`];
      if (refused !== undefined) return { ok: false, error: { code: "CONFLICT", message: refused } };
      const next = Object.keys(pages)[Object.keys(pages).indexOf(at) + 1];
      return {
        ok: true,
        result: { action: "list", rows: pages[at] ?? [], truncated: false, ...(next === undefined ? {} : { nextCursor: next }) },
      } as never;
    },
  };
  const fresh = (): CanvasState => ({ connection: "ready", runs: [], directory: listing([], { devices: [...devices] }) });
  const mark = vi.fn(async (places: readonly SidebarPlace[], _change: SidebarChange) => places.length);
  const arrange = vi.fn(async () => true);
  const said = vi.fn();
  const onDeleted = vi.fn();
  const store = { mark, arrange, openTask: async () => undefined } as unknown as CanvasStore;
  let gone: (taskId: string) => void = () => undefined;
  let refresh: (state: CanvasState) => void = () => undefined;
  function Page() {
    const [deleted, setDeleted] = useState<string>();
    gone = setDeleted;
    const [state, setState] = useState(fresh);
    refresh = setState;
    return (
      <ChatsPage
        view={view}
        state={state}
        store={store}
        onOpenChat={() => undefined}
        onOpenDevice={() => undefined}
        deeds={{ ...rowDeeds(), say: said }}
        deleted={deleted}
        onDeleted={onDeleted}
      />
    );
  }
  const host = await mountSettled(
    <InWorkspace client={client} workspaceId="default" timeZone="UTC">
      <Page />
    </InWorkspace>,
  );
  const titles = () => [...host.querySelectorAll(".session-title")].map((node) => node.textContent);
  return {
    host,
    asked,
    mark,
    arrange,
    said,
    onDeleted,
    titles,
    deleted: async (id: string) => await act(async () => gone(id)),
    /** The sidebar's list was read again. */ moved: async () => {
      await act(async () => refresh(fresh()));
      await settle();
    },
  };
}
const placed = (id: string, extra: Partial<TaskListRow> = {}) => row(id, id, { place: { kind: "chat", id }, ...extra });

const boxes = (host: ParentNode) => [...host.querySelectorAll<HTMLInputElement>('.session-item input[type="checkbox"]')];
const dialog = () => document.querySelector("dialog") as HTMLElement;

describe("several rows of a page at once", () => {
  const mine = (id: string, extra: Partial<TaskListRow> = {}) => placed(id, { section: "mine", principalId: "operator", ...extra });

  it("are ticked in the place of their links and menus, and archived together, with one way back", async () => {
    const { host, mark, said, titles } = await page("mine", { "": [mine("a", { pinned: true }), mine("b"), mine("c")] });
    expect(boxes(host)).toHaveLength(0);
    await clickSettled(button(host, "Select"));
    expect(host.querySelectorAll("a.session, .row-menu")).toHaveLength(0);
    expect(button(host, "Archive")?.disabled).toBe(true);
    for (const box of boxes(host).slice(0, 2)) await clickSettled(box);
    expect(host.textContent).toContain("2 selected");
    await clickSettled(button(host, "Archive"));
    const both = ["a", "b"].map((id) => ({ kind: "chat", id }));
    expect(mark.mock.calls).toEqual([[both, { archived: true }]]);
    expect(titles()).toEqual(["c"]);
    expect(host.textContent).toContain("0 selected");
    const [text, back] = said.mock.calls[0] as [string, { undo: () => void }];
    expect(text).toBe("Archived 2.");
    await act(async () => back.undo());
    // One that was pinned is pinned again.
    expect(mark.mock.calls.slice(1)).toEqual([
      [both, { archived: false }],
      [[both[0]], { pinned: true }],
    ]);
    await clickSettled(button(host, "Select all shown"));
    await clickSettled(button(host, "Mark as unread"));
    expect(mark.mock.calls.at(-1)?.[1]).toEqual({ read: false });
    await clickSettled(button(host, "Done"));
    expect(boxes(host)).toHaveLength(0);
  });

  it("are pinned together, those that are not yet, and unpinned", async () => {
    const { host, mark, said } = await page("mine", { "": [mine("a", { pinned: true }), mine("b"), mine("c")] });
    await clickSettled(button(host, "Select"));
    expect(button(host, "Pin")?.disabled).toBe(true);
    await clickSettled(button(host, "Select all shown"));
    await clickSettled(button(host, "Pin"));
    expect(mark.mock.calls).toEqual([[["b", "c"].map((id) => ({ kind: "chat", id })), { pinned: true }]]);
    expect(said.mock.calls.at(-1)?.[0]).toBe("Pinned 2.");
    await clickSettled(button(host, "Select all shown"));
    expect(button(host, "Pin")).toBeUndefined();
    await clickSettled(button(host, "Unpin"));
    expect(mark.mock.calls.at(-1)).toEqual([["a", "b", "c"].map((id) => ({ kind: "chat", id })), { pinned: false }]);
  });

  it("are not said to be archived once that was refused", async () => {
    const { host, mark, said } = await page("mine", { "": [mine("a")] });
    mark.mockResolvedValue(0);
    await clickSettled(button(host, "Select"));
    await clickSettled(boxes(host)[0]);
    await clickSettled(button(host, "Archive"));
    expect(said.mock.calls.map(([text]) => text as string)).toEqual(["Archived 1.", "That could not be saved. Try again."]);
  });

  it("say how many were archived where the owner took some, bring those back, and list the rest again", async () => {
    const { host, mark, said, titles, asked } = await page("mine", { "": [mine("a"), mine("b", { pinned: true }), mine("c")] });
    mark.mockResolvedValueOnce(2);
    await clickSettled(button(host, "Select"));
    await clickSettled(button(host, "Select all shown"));
    await clickSettled(button(host, "Archive"));
    await settle();
    const [text, back] = said.mock.calls.at(-1) as [string, { undo: () => void }];
    expect(text).toBe("Only 2 could be saved. Try again for the rest.");
    expect(asked).toHaveLength(2);
    expect(titles()).toEqual(["a", "b", "c"]);
    await act(async () => back.undo());
    expect(mark.mock.calls.slice(1)).toEqual([
      [["a", "b"].map((id) => ({ kind: "chat", id })), { archived: false }],
      [[{ kind: "chat", id: "b" }], { pinned: true }],
    ]);
  });

  it("stay off the page while their mark is being saved, though the list is read meanwhile", async () => {
    const { host, mark, titles, moved, asked } = await page("mine", { "": [mine("a"), mine("b")] });
    let kept = (_count: number): void => undefined;
    mark.mockReturnValueOnce(
      new Promise((resolve) => {
        kept = resolve;
      }),
    );
    await clickSettled(button(host, "Select"));
    await clickSettled(boxes(host)[0]);
    await clickSettled(button(host, "Archive"));
    await moved();
    expect(asked).toHaveLength(2);
    expect(titles()).toEqual(["b"]);
    await act(async () => kept(1));
    expect(titles()).toEqual(["b"]);
  });

  it("leave the keyboard on what comes next, at every step", async () => {
    const { host } = await page("mine", { "": [mine("a"), mine("b")] }, [], { b: "It is answering now." });
    const bar = () => host.querySelector(".tick-bar");
    // As a browser does, a press moves focus to what was pressed.
    const press = async (pressed: HTMLElement | undefined) => {
      act(() => pressed?.focus());
      await clickSettled(pressed);
    };
    await press(button(host, "Select"));
    expect(document.activeElement).toBe(bar());
    await press(boxes(host)[0]);
    await press(button(host, "Mark as read"));
    expect(document.activeElement).toBe(bar());
    await press(button(host, "Select all shown"));
    await press(button(host, "Delete…"));
    const status = dialog().querySelector('[role="status"]');
    expect(status?.textContent).toBe("");
    act(() => button(dialog(), "Delete 2 chats")?.click());
    expect(document.activeElement).toBe(button(dialog(), "Stop"));
    await settle();
    expect(document.activeElement).toBe(button(dialog(), "Close"));
    // The same region all along, so what comes into it is read.
    expect(dialog().querySelector('[role="status"]')).toBe(status);
    expect(status?.textContent).toBe("Deleted 1 chat.1 could not be deleted:");
    await press(button(dialog(), "Close"));
    expect(document.activeElement).toBe(bar());
    await press(button(host, "Done"));
    expect(document.activeElement).toBe(button(host, "Select"));
  });

  it("offers no read mark for what was said to a device", async () => {
    const { host } = await page("devices", { "": [placed("Left behind", { section: "devices", deviceId: "gone" })] });
    await clickSettled(button(host, "Select"));
    await clickSettled(button(host, "Select all shown"));
    expect(button(host, "Mark as unread")?.disabled).toBe(true);
    expect(button(host, "Archive")?.disabled).toBe(false);
  });

  it("marks as read a device's chat that failed", async () => {
    const failed = placed("Hall", { section: "devices", deviceId: "hall", status: "failed", unread: true });
    const { host } = await page("devices", { "": [failed] });
    await clickSettled(button(host, "Select"));
    await clickSettled(button(host, "Select all shown"));
    expect(button(host, "Mark as read")?.disabled).toBe(false);
  });

  it("are deleted one by one, where they may be, and what was refused is said by name", async () => {
    const rows = [mine("a"), mine("b"), mine("c"), mine("hers", { principalId: "maya", members: ["operator"], section: "shared" })];
    const { host, asked, titles, onDeleted } = await page("mine", { "": rows }, [], { b: "It is answering now." });
    await clickSettled(button(host, "Select"));
    await clickSettled(button(host, "Select all shown"));
    await clickSettled(button(host, "Delete…"));
    expect(dialog().textContent).toContain("Delete 3 chats?");
    expect(dialog().textContent).toContain("1 more that you selected stays");
    await clickSettled(dialog().querySelector('input[type="checkbox"]'));
    await clickSettled(button(dialog(), "Delete 3 chats"));
    await settle();
    expect(asked.filter(({ action }) => action === "delete").map(({ taskId, keepMemory }) => [taskId, keepMemory])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
    ]);
    expect(onDeleted.mock.calls).toEqual([["a"], ["c"]]);
    expect(dialog().textContent).toContain("Deleted 2 chats.");
    expect(dialog().textContent).toContain("b: It is answering now.");
    await clickSettled(button(dialog(), "Close"));
    expect(dialog()).toBeNull();
    expect(titles()).toEqual(["b", "hers"]);
  });

  it("stop being deleted when that is asked, and the rest stay", async () => {
    const { host, asked, said } = await page("mine", { "": [mine("a"), mine("b"), mine("c")] });
    await clickSettled(button(host, "Select"));
    await clickSettled(button(host, "Select all shown"));
    await clickSettled(button(host, "Delete…"));
    // Asked before the first is over: it is, and no other begins.
    act(() => button(dialog(), "Delete 3 chats")?.click());
    act(() => button(dialog(), "Stop")?.click());
    await settle();
    expect(asked.filter(({ action }) => action === "delete")).toHaveLength(1);
    expect(dialog()).toBeNull();
    expect(said).toHaveBeenCalledWith("Deleted 1 chat.");
  });
});

describe("a section on its own page", () => {
  it("lists its chats a page at a time, and drops one that is archived or deleted", async () => {
    const { host, asked, titles, mark, deleted } = await page("mine", { "": [placed("a"), placed("b")], older: [placed("c")] });
    expect(host.querySelector("h1, h2")?.textContent).toBe("My chats");
    expect(asked[0]).toMatchObject({ section: "mine", archived: "no", onePerPlace: true });
    await clickSettled(button(host, "Load older chats"));
    expect(titles()).toEqual(["a", "b", "c"]);
    expect(button(host, "Load older chats") ?? null).toBeNull();
    await chooseFrom(rowMenu(host, "c"), "Archive");
    expect(mark).toHaveBeenCalledWith([{ kind: "chat", id: "c" }], { archived: true });
    expect(titles()).toEqual(["a", "b"]);
    await deleted("a");
    expect(titles()).toEqual(["b"]);
  });

  it("reads its next page as the foot of the list comes near, and leaves it to the button once one is refused", async () => {
    const seen: (() => void)[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(near: (entries: readonly { isIntersecting: boolean }[]) => void) {
          seen.push(() => near([{ isIntersecting: true }]));
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const refusals: Record<string, string> = {};
      const pages = { "": [placed("a")], two: [placed("b")], three: [placed("c")], four: [placed("d")] };
      const { host, asked, titles } = await page("mine", pages, [], refusals);
      expect(titles()).toEqual(["a"]);
      for (const wanted of [
        ["a", "b"],
        ["a", "b", "c"],
      ]) {
        await act(async () => seen.at(-1)?.());
        await settle();
        expect(titles()).toEqual(wanted);
      }
      expect(asked.map(({ cursor }) => cursor)).toEqual([undefined, "two", "three"]);
      refusals["page four"] = "The owner is busy.";
      await act(async () => seen.at(-1)?.());
      await settle();
      expect(host.textContent).toContain("The owner is busy.");
      const watched = seen.length;
      await act(async () => seen.at(-1)?.());
      expect(seen).toHaveLength(watched);
      expect(asked).toHaveLength(4);
      delete refusals["page four"];
      await clickSettled(button(host, "Load older chats"));
      expect(asked.at(-1)).toMatchObject({ cursor: "four" });
      expect(titles()).toEqual(["a", "b", "c", "d"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("folds one room of many devices", async () => {
    const devices = Array.from(
      { length: 13 },
      (_, at): SidebarDevice => ({ id: `d${at}`, name: `D${at}`, room: at === 0 ? "Attic" : "Hall", connected: true }),
    );
    const { host, arrange } = await page("devices", { "": [] }, devices);
    const fold = [...host.querySelectorAll<HTMLElement>(".group-room button")].find((one) => one.textContent?.startsWith("Attic"));
    expect(fold?.getAttribute("aria-expanded")).toBe("true");
    await clickSettled(fold);
    expect(arrange).toHaveBeenCalledWith({ foldedRooms: ["Attic"] });
  });

  it("gives focus back to the row on this page, where the list beside it has the same", async () => {
    const { host } = await page("mine", { "": [placed("a")] });
    const beside = document.createElement("div");
    beside.dataset["rowKey"] = "row:chat:a";
    beside.innerHTML = '<button aria-haspopup="menu"></button>';
    document.body.prepend(beside);
    focusRowMenu("row:chat:a", host);
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(document.activeElement).toBe(rowMenu(host, "a"));
    beside.remove();
  });

  it("is in the order chosen, from its first page on", async () => {
    const { host, asked } = await page("mine", { "": [placed("a", { section: "mine" })] });
    expect(asked.at(-1)).toMatchObject({ section: "mine", order: "updated" });
    await pick(host.querySelector('[aria-label="Order"]'), "created");
    await settle();
    expect(asked.at(-1)).toMatchObject({ section: "mine", order: "created" });
    expect(asked.at(-1)).not.toHaveProperty("cursor");
  });

  it("keeps an old chat that was written in today, as the newest are read again", async () => {
    const begun = (id: string, day: number, updatedAt: string) =>
      placed(id, { section: "mine", createdAt: `2026-10-0${day}T08:00:00Z`, updatedAt });
    const { host, titles, moved } = await page("mine", {
      "": [begun("new", 5, "2026-10-05T09:00:00Z")],
      two: [begun("old", 1, "2026-10-06T09:00:00Z")],
    });
    await pick(host.querySelector('[aria-label="Order"]'), "created");
    await settle();
    await clickSettled(button(host, "Load older chats"));
    expect(titles()).toEqual(["new", "old"]);
    await moved();
    expect(titles()).toEqual(["new", "old"]);
  });

  it("asks for the archived ones, and for a search", async () => {
    const { host, asked } = await page("shared", { "": [] });
    await clickSettled(button(host, "Archived"));
    expect(asked.at(-1)).toMatchObject({ section: "shared", archived: "only" });
    expect(host.textContent).toContain("No archived chats.");
    await fill(host.querySelector('input[type="search"]'), "trip");
    await act(async () => await delay(350));
    await settle();
    expect(asked.at(-1)).toMatchObject({ query: "trip" });
    expect(host.textContent).toContain("Nothing here matches.");
  });

  it("lists every device, hidden ones too, and beneath them the chats that no device speaks in now", async () => {
    const hidden: SidebarDevice = { id: "old", name: "Old lamp", connected: false, archived: true };
    const { host, asked, titles } = await page(
      "devices",
      { "": [placed("Left behind", { section: "devices" }), placed("Now", { section: "devices", place: { kind: "device", id: "lamp" } })] },
      [LAMP, hidden],
    );
    expect(asked[0]).toMatchObject({ section: "devices", archived: "any" });
    expect(titles()).toEqual(["Lamp", "Old lamp", "Left behind"]);
    expect(host.textContent).toContain("Earlier chats with devices");
    await clickSettled(rowMenu(host, "Old lamp"));
    expect(menuEntries().map(entryName)).toContain("Show in the list");
  });

  it("holds the archive of every kind, hidden devices among it", async () => {
    const hidden: SidebarDevice = { id: "old", name: "Old lamp", connected: false, archived: true };
    const { asked, titles } = await page(
      "archived",
      { "": [placed("Old chat", { archived: true }), placed("Said to it", { archived: true, place: { kind: "device", id: "old" } })] },
      [LAMP, hidden],
    );
    expect(asked[0]).toMatchObject({ archived: "only", onePerPlace: true });
    expect(titles()).toEqual(["Old lamp", "Old chat"]);
  });
});

// @vitest-environment jsdom
import type { SidebarDevice, TaskListRow } from "@tavi/contracts";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markedRow } from "../../../src/features/chat/store/sessions.js";
import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { RowOverlays } from "../../../src/features/sessions/RowOverlays.js";
import { Sidebar } from "../../../src/features/sessions/Sidebar.js";
import { useRowDeeds } from "../../../src/features/sessions/use-row-deeds.js";
import { ANNOUNCER_ID } from "../../../src/features/shell/a11y.js";
import { TOAST_MS } from "../../../src/hooks/use-toast.js";
import { button, click, clickSettled, fill, flush, mountSettled, settle, unmountAll } from "../../support/dom.js";
import { chooseFrom, entryName, menuEntries, rowMenu } from "../../support/menu.js";
import { listing, taskRow } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (taskId: string, title: string, extra: Partial<TaskListRow> = {}) =>
  taskRow(taskId, title, { principalId: "operator", place: { kind: "chat", id: taskId }, ...extra });
const KITCHEN: SidebarDevice = { id: "kitchen", name: "Kitchen", connected: true, talks: true };
const REFUSED = { ok: false, error: { code: "INVALID_INPUT", message: "that name is taken" } };

/** The list with all that its menus do, as the page puts them together, over an owner that answers `answers` by action. */
async function listed(
  first: readonly TaskListRow[],
  {
    devices = [],
    admin = true,
    answers = {},
  }: { readonly devices?: readonly SidebarDevice[]; readonly admin?: boolean; readonly answers?: Readonly<Record<string, unknown>> } = {},
) {
  const asked: Record<string, unknown>[] = [];
  const client = {
    request: async (command: string, payload: unknown) => {
      const input = { command, ...(payload as object) } as Record<string, unknown>;
      asked.push(input);
      return (answers[input["action"] as string] ?? { ok: false, error: { code: "INVALID_INPUT", message: "not in this test" } }) as never;
    },
  };
  const marks: unknown[] = [];
  const to = { followWithPanel: vi.fn(async () => undefined), openDevice: vi.fn(), openRoutine: vi.fn(), openSchedule: vi.fn() };
  const did = {
    onRemove: vi.fn(),
    onLeft: vi.fn(),
    onRenamed: vi.fn(),
    onDevicePage: vi.fn(),
    onDeviceView: vi.fn(),
    onOpened: vi.fn(),
    openDevice: vi.fn(),
  };
  function Listed() {
    const [rows, setRows] = useState(first);
    // Nothing is folded away, the automatic section neither.
    const directory = listing(rows, { devices: [...devices], layout: { folded: [] } });
    const state: CanvasState = { connection: "ready", runs: [], directory };
    const store = {
      loadSessions: async () => undefined,
      openTask: async () => undefined,
      mark: async (places: readonly { readonly id: string }[], change: Parameters<typeof markedRow>[1]) => {
        marks.push([places[0]?.id, change]);
        setRows((now) => now.map((one) => (places.some(({ id }) => id === one.place?.id) ? markedRow(one, change) : one)));
        return true;
      },
    } as unknown as CanvasStore;
    const shown = useRowDeeds({ client, workspaceId: "default", store, nav: to, ...did });
    return (
      <>
        <main id="main" tabIndex={-1} />
        <Sidebar
          state={state}
          store={store}
          onScreen={{}}
          onOpenChat={() => undefined}
          onOpenDevice={did.openDevice}
          onChats={() => undefined}
          deeds={shown.deeds}
        />
        <RowOverlays shown={shown} state={state} />
      </>
    );
  }
  const page = await mountSettled(
    <InWorkspace client={client} workspaceId="default" timeZone="UTC" admin={admin}>
      <Listed />
    </InWorkspace>,
  );
  const titles = () => [...page.querySelectorAll(".session-title")].map((node) => node.textContent);
  const choose = async (title: string, item: string) => await chooseFrom(rowMenu(page, title), item);
  return { page, asked, marks, titles, choose, to, did };
}
const toast = () => document.querySelector<HTMLElement>(".undo-toast");
/** The next animation frame, where focus is moved once what it moves to is drawn. */
const frame = async () => await act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
const press = async (element: Element | null, key: string) =>
  await act(async () => void element?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

beforeEach(() => {
  const region = document.createElement("p");
  region.id = ANNOUNCER_ID;
  document.body.prepend(region);
});
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
  document.getElementById(ANNOUNCER_ID)?.remove();
});

describe("a row's menu", () => {
  it("archives at once, and Undo brings the row back as it was, focus with it", async () => {
    const { page, marks, titles, choose } = await listed([row("trip", "Trip", { pinned: true }), row("other", "Other")]);
    await choose("Trip", "Archive");
    expect(titles()).toEqual(["Other"]);
    expect(toast()?.textContent).toContain("Archived Trip.");
    // The row that had it is gone.
    expect(document.activeElement?.textContent).toBe("Undo");
    await clickSettled(button(document, "Undo"));
    await frame();
    expect(titles()).toEqual(["Trip", "Other"]);
    expect(marks).toEqual([
      ["trip", { archived: true }],
      ["trip", { archived: false, pinned: true }],
    ]);
    expect(toast()).toBeNull();
    expect(document.activeElement).toBe(rowMenu(page, "Trip"));
  });

  it("takes its Undo away after ten seconds, which stand still while somebody is on it", async () => {
    const { page } = await listed([row("trip", "Trip")]);
    vi.useFakeTimers();
    await click(rowMenu(page, "Trip"));
    await click(menuEntries().find((entry) => entryName(entry) === "Archive"));
    await flush();
    const over = async (type: string) => await act(async () => void toast()?.dispatchEvent(new MouseEvent(type, { bubbles: true })));
    await act(async () => vi.advanceTimersByTime(TOAST_MS - 1_000));
    await over("pointerover");
    await act(async () => vi.advanceTimersByTime(TOAST_MS));
    expect(toast()?.classList.contains("undo-toast-paused")).toBe(true);
    await over("pointerout");
    await act(async () => vi.advanceTimersByTime(999));
    expect(toast()).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(1));
    expect(toast()).toBeNull();
    // Undo had the focus as it went.
    expect(document.activeElement?.id).toBe("main");
  });

  it("gives a second thing done its own ten seconds, however long the first was shown", async () => {
    const { page } = await listed([row("trip", "Trip"), row("other", "Other")]);
    vi.useFakeTimers();
    const archive = async (title: string) => {
      await click(rowMenu(page, title));
      await click(menuEntries().find((entry) => entryName(entry) === "Archive"));
      await flush();
    };
    await archive("Trip");
    await act(async () => vi.advanceTimersByTime(TOAST_MS - 2_000));
    await archive("Other");
    await act(async () => vi.advanceTimersByTime(TOAST_MS - 1));
    expect(toast()?.textContent).toContain("Archived Other.");
    await act(async () => vi.advanceTimersByTime(1));
    expect(toast()).toBeNull();
  });

  it("keeps focus on a row that pinning moves to another list", async () => {
    const { page, choose } = await listed([row("trip", "Trip"), row("other", "Other")]);
    for (const act of ["Pin", "Unpin"]) {
      await choose("Trip", act);
      await frame();
      expect(document.activeElement).toBe(rowMenu(page, "Trip"));
    }
  });

  it("renames a chat in its row by the keyboard alone, says why a name was refused, and leaves it be on Escape", async () => {
    const { page, asked, choose } = await listed([row("trip", "Trip")], { answers: { rename: REFUSED } });
    const field = () => page.querySelector<HTMLInputElement>(".session-rename input");
    await choose("Trip", "Rename");
    expect(field()?.value).toBe("Trip");
    expect(document.activeElement).toBe(field());
    await fill(field(), "Rila");
    await act(async () => field()?.form?.requestSubmit());
    await settle();
    expect(asked).toEqual([{ command: "chat-context", action: "rename", workspaceId: "default", taskId: "trip", title: "Rila" }]);
    expect(page.querySelector(".session-rename .failure")?.textContent).toContain("that name is taken");
    await press(field(), "Escape");
    expect(field()).toBeNull();
    expect(asked).toHaveLength(1);
    expect(document.activeElement).toBe(rowMenu(page, "Trip"));
  });

  it("gives a device its own name, and not an empty one", async () => {
    const { page, asked, choose, did } = await listed([], { devices: [KITCHEN], answers: { rename: { ok: true, result: {} } } });
    const field = () => page.querySelector<HTMLInputElement>(".session-rename input");
    await choose("Kitchen", "Rename");
    await fill(field(), " ");
    await act(async () => field()?.blur());
    expect(field()).toBeNull();
    expect(asked).toEqual([]);
    await choose("Kitchen", "Rename");
    await fill(field(), "Pantry");
    await act(async () => field()?.blur());
    await settle();
    expect(asked).toEqual([{ command: "hardware", action: "rename", id: "kitchen", name: "Pantry" }]);
    expect(did.onRenamed).toHaveBeenCalledOnce();
  });

  it("starts a chat afresh through the chat, and the household's with a device through the device", async () => {
    const said = row("said", "Said", { principalId: "household", deviceChat: true, place: { kind: "device", id: "kitchen" } });
    const { asked, choose } = await listed([row("trip", "Trip"), said], {
      devices: [KITCHEN],
      answers: {
        afresh: { ok: true, result: { taskId: "trip", afresh: true } },
        fresh: { ok: false, error: { code: "CONFLICT", message: "it runs" } },
      },
    });
    await choose("Trip", "Start afresh");
    expect(toast()?.textContent).toContain("Trip starts afresh");
    expect(document.getElementById(ANNOUNCER_ID)?.textContent).toContain("Trip starts afresh");
    await choose("Kitchen", "Start afresh");
    expect(toast()?.textContent).toContain("it runs");
    expect(asked).toEqual([
      { command: "chat-context", action: "afresh", workspaceId: "default", taskId: "trip" },
      { command: "hardware", action: "fresh", id: "kitchen" },
    ]);
  });

  it("leads to what a row is set up with, runs by and is", async () => {
    const digest = row("digest", "Digest", { chatKind: "run", place: { kind: "routine", id: "r1" } });
    const { choose, to, did } = await listed([row("trip", "Trip"), digest], { devices: [KITCHEN] });
    await choose("Trip", "Settings…");
    expect(to.followWithPanel).toHaveBeenCalledWith("trip", "setup");
    await choose("Kitchen", "Who can use it…");
    expect(did.onDevicePage.mock.calls).toEqual([["kitchen", "who"]]);
    // With no chat to stand beside, each view of a device is on its page.
    await choose("Kitchen", "Settings…");
    await choose("Kitchen", "Properties");
    expect(did.onDeviceView.mock.calls).toEqual([[{ id: "kitchen", view: "settings" }], [{ id: "kitchen", view: "properties" }]]);
    expect(to.openDevice.mock.calls).toEqual([["kitchen"], ["kitchen"]]);
    await choose("Digest", "See its runs");
    await choose("Digest", "Change the schedule…");
    expect(to.openRoutine.mock.calls).toEqual([
      ["r1", undefined, false],
      ["r1", undefined, true],
    ]);
  });

  it("leads to a device's settings and properties beside the chat it speaks in, the household's too", async () => {
    const said = row("said", "Said", { principalId: "household", deviceChat: true, place: { kind: "device", id: "kitchen" } });
    const { choose, to, did } = await listed([said], { devices: [KITCHEN] });
    await choose("Kitchen", "Settings…");
    await choose("Kitchen", "Properties");
    expect(did.onDeviceView.mock.calls).toEqual([[{ id: "kitchen", view: "settings" }], [{ id: "kitchen", view: "properties" }]]);
    expect(to.followWithPanel.mock.calls).toEqual([
      ["said", "setup"],
      ["said", "setup"],
    ]);
    expect(to.openDevice).not.toHaveBeenCalled();
  });

  it("asks before one leaves a chat somebody else shared, and says why it could not", async () => {
    const leos = row("leos", "Leo's", { principalId: "leo", members: ["operator"] });
    const { choose, did, asked } = await listed([leos], {
      answers: { leave: { ok: false, error: { code: "CONFLICT", message: "not now" } } },
    });
    await choose("Leo's", "Leave");
    const dialog = document.querySelector<HTMLElement>("dialog")!;
    expect(dialog.textContent).toContain("Leave “Leo's”?");
    expect(asked).toEqual([]);
    await clickSettled(button(dialog, "Leave"));
    expect(dialog.textContent).toContain("not now");
    expect(did.onLeft).not.toHaveBeenCalled();
  });

  it("shows a member none of an admin's actions on the household's device", async () => {
    const { page } = await listed([], { devices: [{ ...KITCHEN, closed: true }], admin: false });
    await clickSettled(rowMenu(page, "Kitchen"));
    expect(menuEntries().map(entryName)).toEqual(["Pin", "Properties", "Hide from the list"]);
  });
});

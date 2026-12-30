// @vitest-environment jsdom
import type { SidebarDevice, SidebarLayout, TaskListRow, TaskSidebarResult } from "@tavi/contracts";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { Sidebar } from "../../../src/features/sessions/Sidebar.js";
import { ANNOUNCER_ID } from "../../../src/features/shell/a11y.js";
import { delay } from "../../../src/lib/delay.js";
import { button, clickSettled, fill, mountSettled, settle, unmountAll } from "../../support/dom.js";
import { chooseFrom, newMenu, rowDeeds, rowMenu } from "../../support/menu.js";
import { listing, taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LAMP: SidebarDevice = { id: "lamp", name: "Lamp", room: "Hall", connected: false };
const KITCHEN: SidebarDevice = { id: "kitchen", name: "Kitchen speaker", room: "Kitchen", connected: true, talks: true };

/** The list over `rows`, with an owner that finds `found` for any search. */
async function listed(
  rows: readonly TaskListRow[],
  extra: Partial<TaskSidebarResult> = {},
  {
    found = [],
    directory,
    connection = "ready",
    ...props
  }: Partial<Parameters<typeof Sidebar>[0]> & {
    readonly found?: readonly TaskListRow[];
    readonly directory?: CanvasState["directory"];
    readonly connection?: CanvasState["connection"];
  } = {},
) {
  const asked: Record<string, unknown>[] = [];
  const client = {
    request: async (_command: string, payload: unknown) => {
      asked.push(payload as Record<string, unknown>);
      return { ok: true, result: { action: "list", rows: found, truncated: false } } as never;
    },
  };
  const mark = vi.fn(async () => 1);
  /** The owner's next answer, once the list is on screen. */
  let answer: (next: NonNullable<CanvasState["directory"]>) => void = () => undefined;
  const to = { openChat: vi.fn(), openDevice: vi.fn(), chats: vi.fn() };
  const deeds = rowDeeds();
  let layout: SidebarLayout = {};
  function Listed() {
    const [state, setState] = useState<CanvasState>({
      connection,
      runs: [],
      directory: directory ?? listing(rows, extra),
    });
    answer = (next) => setState((now) => ({ ...now, directory: next }));
    const store = {
      getSnapshot: () => state,
      loadSessions: async () => undefined,
      openTask: async () => undefined,
      mark,
      arrange: async (next: SidebarLayout) => {
        layout = next;
        setState((now) => ({ ...now, directory: { ...now.directory!, sidebar: { ...now.directory!.sidebar!, layout: next } } }));
        return true;
      },
    } as unknown as CanvasStore;
    return (
      <Sidebar
        state={state}
        store={store}
        onScreen={{}}
        onOpenChat={to.openChat}
        onOpenDevice={to.openDevice}
        onChats={to.chats}
        deeds={deeds}
        {...props}
      />
    );
  }
  const page = await mountSettled(
    <InWorkspace client={client} workspaceId="default" timeZone="UTC">
      <Listed />
    </InWorkspace>,
  );
  const titles = () => [...page.querySelectorAll(".session-title")].map((node) => node.textContent);
  const search = async (words: string) => {
    await fill(page.querySelector("#session-search"), words);
    await act(async () => await delay(350));
    await settle();
  };
  const answered = async (next: NonNullable<CanvasState["directory"]>) => {
    act(() => answer(next));
    await settle();
  };
  return { page, asked, mark, to, deeds, titles, search, answered, layout: () => layout };
}
const headings = (page: HTMLElement) => [...page.querySelectorAll("h3")].map((node) => node.textContent);
const menuItem = (words: string) => button(document.body, words) as HTMLElement;

beforeEach(() => {
  const region = document.createElement("p");
  region.id = ANNOUNCER_ID;
  document.body.prepend(region);
});
afterEach(() => {
  unmountAll();
  document.getElementById(ANNOUNCER_ID)?.remove();
});

describe("the sidebar", () => {
  it("lists Home, what is pinned and each kind under its own name with how many there are", async () => {
    const { page, titles } = await listed(
      [
        row("home", "Home", { chatKind: "home" }),
        row("trip", "Trip"),
        row("kept", "Kept", { pinned: true }),
        row("sam", "Sam", { conversationHome: { kind: "direct", epoch: 0 } }),
        row("digest", "Digest", { chatKind: "run" }),
      ],
      { devices: [KITCHEN, LAMP] },
    );
    expect(titles()).toEqual(["Home", "Kept", "Trip", "Sam", "Kitchen speaker", "Lamp"]);
    expect(headings(page)).toEqual(["Pinned", "My chats 1", "People 1", "Devices 2", "Automatic 1"]);
    expect([...page.querySelectorAll("h4")].map((node) => node.textContent)).toEqual(["Kitchen", "Hall"]);
    expect(page.querySelectorAll('[aria-label="Connected"], [aria-label="Not connected"]')).toHaveLength(2);
    expect(page.textContent).toContain("Workspace default");
  });

  it("names the devices of a room by the room, whatever it is called", async () => {
    const { page } = await listed([], { devices: [{ ...LAMP, room: "Living room" }] });
    const list = page.querySelector("section ul");
    expect(document.getElementById(list!.getAttribute("aria-labelledby")!)?.textContent).toBe("Living room");
  });

  it("opens a device's chat, or its own page where it has none", async () => {
    const said = row("said", "Said", { deviceChat: true, place: { kind: "device", id: "kitchen" } });
    const { page, to } = await listed([said], { devices: [KITCHEN, LAMP] });
    const rows = [...page.querySelectorAll<HTMLAnchorElement>("a.session")];
    expect(rows.map((one) => one.getAttribute("href"))).toEqual(["/tasks/said", "/devices/lamp"]);
    await clickSettled(rows[0]);
    await clickSettled(rows[1]);
    expect([to.openChat.mock.calls, to.openDevice.mock.calls]).toEqual([[["said"]], [["lamp"]]]);
  });

  it("narrows to what needs the reader, folded sections too, and back", async () => {
    const { page, titles } = await listed([row("trip", "Trip"), row("digest", "Digest", { chatKind: "run", needs: ["approval"] })]);
    const strip = () => page.querySelector<HTMLElement>(".needs-strip");
    expect(strip()?.textContent).toBe("1 needs youShow");
    expect(strip()?.getAttribute("aria-pressed")).toBe("false");
    await clickSettled(strip());
    expect(titles()).toEqual(["Digest"]);
    expect(strip()?.textContent).toContain("Show all");
    await clickSettled(strip());
    expect(titles()).toEqual(["Trip", "Digest"]);
  });

  it("folds a section and shows the way to all of a long one", async () => {
    const { page, titles, layout, to } = await listed(Array.from({ length: 9 }, (_, at) => row(`c${at}`, `Chat ${at}`)));
    expect(titles()).toHaveLength(6);
    const all = page.querySelector<HTMLAnchorElement>(".sessions-more");
    expect([all?.textContent, all?.getAttribute("href")]).toEqual(["See all 9", "/chats/mine"]);
    await clickSettled(all);
    expect(to.chats).toHaveBeenCalledWith("mine");
    await clickSettled(page.querySelector(".group-fold"));
    expect(layout()).toEqual({ folded: ["automatic", "mine"] });
    expect(titles()).toEqual([]);
    expect(page.querySelector(".group-fold")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("is arranged in a dialog, where the keyboard stays on the section it moves", async () => {
    const { page, layout } = await listed([row("trip", "Trip")], { devices: [LAMP] });
    await clickSettled(page.querySelector('[aria-label="What the list shows"]'));
    await clickSettled(menuItem("Arrange the list…"));
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], dialog')!;
    await vi.waitFor(async () => {
      await settle();
      expect(dialog()).not.toBeNull();
    });
    const up = (name: string) => dialog().querySelector<HTMLButtonElement>(`[aria-label="Move ${name} up"]`)!;
    expect(up("My chats").getAttribute("aria-disabled")).toBe("true");
    await clickSettled(up("People"));
    await act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(layout().order).toEqual(["people", "mine", "shared", "devices", "automatic"]);
    expect(document.activeElement).toBe(up("People"));
    await clickSettled(dialog().querySelector('[role="switch"][aria-label="Show My chats"]'));
    expect(layout().hidden).toEqual(["mine"]);
    expect(headings(page)).toEqual(["Devices 1"]);
  });

  it("opens the archive from its menu", async () => {
    const { page, to } = await listed([row("trip", "Trip")]);
    await clickSettled(page.querySelector('[aria-label="What the list shows"]'));
    await clickSettled(menuItem("Archived chats"));
    expect(to.chats).toHaveBeenCalledWith("archived");
  });

  it("lists Home before its first message, and offers the chats that can be begun", async () => {
    const onHome = vi.fn();
    const own = vi.fn();
    const begin = { homeChat: true, onHome, begin: { own, unremembered: vi.fn() } };
    const { page } = await listed([], {}, begin);
    expect(page.textContent).toContain("No messages yet");
    expect(page.textContent).not.toContain("No chats yet.");
    await chooseFrom(newMenu(page), "New chat");
    expect(own).toHaveBeenCalled();
    await clickSettled(page.querySelector(".session"));
    expect(onHome).toHaveBeenCalled();
    unmountAll();
    const with_ = await listed([row("home", "Home", { chatKind: "home" })], {}, begin);
    expect(with_.page.textContent).not.toContain("No messages yet");
  });

  it("says why nothing is listed: no chat yet, or every one archived", async () => {
    expect((await listed([])).page.textContent).toContain("No chats yet.");
    unmountAll();
    const { page } = await listed([], { archived: 3 });
    expect(page.textContent).toContain("Every chat is archived.");
    expect(page.textContent).not.toContain("No chats yet.");
  });

  it("stands in grey until it is first read, and says a list is old when Tavi cannot be reached", async () => {
    const reading = await listed([], {}, { directory: { rows: [], needs: [], needsTruncated: false, loading: true } });
    expect(reading.page.querySelectorAll(".session-grey").length).toBeGreaterThan(0);
    expect(reading.page.textContent).not.toContain("No chats yet.");
    unmountAll();
    const { page, titles } = await listed([row("trip", "Trip")], {}, { connection: "closed" });
    expect(titles()).toEqual(["Trip"]);
    expect(page.textContent).toContain("This may be old");
  });

  it("says once that the list is sorted anew, to whoever knew it otherwise", async () => {
    const { page, layout } = await listed([row("trip", "Trip")], { resorted: true, layout: { folded: ["people"] } });
    expect(page.textContent).toContain("Your chats are now sorted by who is in them.");
    await clickSettled(button(page, "Got it"));
    expect(layout()).toEqual({ folded: ["people"], told: true });
    expect(page.textContent).not.toContain("sorted by who");
    expect(document.activeElement?.textContent).toContain("Trip");
    unmountAll();
    const fresh = await listed([row("trip", "Trip")]);
    expect(fresh.page.textContent).not.toContain("sorted by who");
  });

  it("is looked at one section at a time on a phone, and only there", async () => {
    const rows = [row("trip", "Trip"), row("sam", "Sam", { conversationHome: { kind: "direct", epoch: 0 } })];
    const chips = (page: ParentNode) => [...page.querySelectorAll(".session-chips button")].map((chip) => chip.textContent);
    expect(chips((await listed(rows, { devices: [LAMP] })).page)).toEqual([]);
    unmountAll();
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: true, addEventListener() {}, removeEventListener() {} }));
    try {
      const { page, titles, answered } = await listed(rows, { devices: [LAMP] });
      expect(chips(page)).toEqual(["All", "Mine", "People", "Devices"]);
      await clickSettled(button(page, "Devices"));
      expect(titles()).toEqual(["Lamp"]);
      expect(button(page, "Devices")?.getAttribute("aria-pressed")).toBe("true");
      await clickSettled(button(page, "All"));
      expect(titles()).toEqual(["Trip", "Sam", "Lamp"]);
      // The others gone while one is looked at, the way back to all of the list stays.
      await clickSettled(button(page, "Devices"));
      await answered(listing([], { devices: [LAMP] }));
      expect(chips(page)).toEqual(["All", "Devices"]);
      await clickSettled(button(page, "All"));
      expect(chips(page)).toEqual([]);
      unmountAll();
      // With one kind of chat there is nothing to pick from.
      expect(chips((await listed([row("trip", "Trip")])).page)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says that a pin was not saved, until one is", async () => {
    const { page, mark } = await listed([row("trip", "Trip")]);
    mark.mockResolvedValueOnce(0);
    await chooseFrom(rowMenu(page, "Trip"), "Pin");
    expect(mark).toHaveBeenCalledWith([{ kind: "chat", id: "trip" }], { pinned: true });
    expect(page.textContent).toContain("That could not be saved.");
    await chooseFrom(rowMenu(page, "Trip"), "Pin");
    expect(page.textContent).not.toContain("That could not be saved.");
  });
});

describe("a search in the sidebar", () => {
  it("finds chats the list does not show, archived ones too, and devices by name or room, each once", async () => {
    const said = row("said", "Lights in the hall", { deviceChat: true, place: { kind: "device", id: "lamp" } });
    const old = row("old", "Hall paint", { archived: true });
    const { asked, titles, search } = await listed([said, row("trip", "Trip")], { devices: [LAMP, KITCHEN] }, { found: [said, old] });
    await search("hall");
    expect(titles()).toEqual(["Lamp", "Hall paint"]);
    expect(asked.at(-1)).toMatchObject({ action: "list", query: "hall", archived: "any", onePerPlace: true, workspaceId: "default" });
    await act(async () => await delay(550));
    expect(document.getElementById(ANNOUNCER_ID)?.textContent).toContain("2 found.");
    await search("");
    expect(titles()).toEqual(["Trip", "Lamp", "Kitchen speaker"]);
  });

  it("says so when nothing matches, and why a search cannot be made", async () => {
    const { page, search } = await listed([row("trip", "Trip")]);
    await search("zebra");
    expect(page.textContent).toContain("Nothing here matches.");
    await search("status:bogus");
    expect(page.textContent).toContain("Unknown status");
    expect(page.textContent).not.toContain("Nothing here matches.");
  });
});

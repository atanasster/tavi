// @vitest-environment jsdom
import type { SidebarDevice, TaskListRow } from "@tavi/contracts";
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { focusRowMenu } from "../../../src/features/center/RecurringRow.js";
import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { ChatsPage } from "../../../src/features/sessions/ChatsPage.js";
import { DevicePage } from "../../../src/features/sessions/DevicePage.js";
import type { ChatsView } from "../../../src/features/shell/route.js";
import { button, clickSettled, fill, mountSettled, settle, unmountAll } from "../../support/dom.js";
import { chooseFrom, entryName, menuEntries, rowDeeds, rowMenu } from "../../support/menu.js";
import { listing, taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const LAMP: SidebarDevice = { id: "lamp", name: "Lamp", room: "Hall", connected: true, reading: { value: 21.4, unit: "°C" } };

/** One page of the list, whose owner answers `pages` by the cursor asked for. */
async function page(view: ChatsView, pages: Readonly<Record<string, readonly TaskListRow[]>>, devices: readonly SidebarDevice[] = []) {
  const asked: Record<string, unknown>[] = [];
  const client = {
    request: async (_command: string, payload: unknown) => {
      const input = payload as Record<string, unknown>;
      asked.push(input);
      const at = (input["cursor"] as string | undefined) ?? "";
      const next = Object.keys(pages)[Object.keys(pages).indexOf(at) + 1];
      return {
        ok: true,
        result: { action: "list", rows: pages[at] ?? [], truncated: false, ...(next === undefined ? {} : { nextCursor: next }) },
      } as never;
    },
  };
  const state: CanvasState = { connection: "ready", runs: [], directory: listing([], { devices: [...devices] }) };
  const mark = vi.fn(async () => true);
  const store = { mark, openTask: async () => undefined } as unknown as CanvasStore;
  let gone: (taskId: string) => void = () => undefined;
  function Page() {
    const [deleted, setDeleted] = useState<string>();
    gone = setDeleted;
    return (
      <ChatsPage
        view={view}
        state={state}
        store={store}
        onOpenChat={() => undefined}
        onOpenDevice={() => undefined}
        deeds={rowDeeds()}
        deleted={deleted}
      />
    );
  }
  const host = await mountSettled(
    <InWorkspace client={client} workspaceId="default" timeZone="UTC">
      <Page />
    </InWorkspace>,
  );
  const titles = () => [...host.querySelectorAll(".session-title")].map((node) => node.textContent);
  return { host, asked, mark, titles, deleted: async (id: string) => await act(async () => gone(id)) };
}
const placed = (id: string, extra: Partial<TaskListRow> = {}) => row(id, id, { place: { kind: "chat", id }, ...extra });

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

  it("asks for the archived ones, and for a search", async () => {
    const { host, asked } = await page("shared", { "": [] });
    await clickSettled(button(host, "Archived"));
    expect(asked.at(-1)).toMatchObject({ section: "shared", archived: "only" });
    expect(host.textContent).toContain("No archived chats.");
    await fill(host.querySelector('input[type="search"]'), "trip");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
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

describe("a device's own page", () => {
  const shown = async (device: SidebarDevice | undefined, admin: boolean, rows: readonly TaskListRow[] = [], onOpenChat = vi.fn()) =>
    await mountSettled(
      <InWorkspace workspaceId="default" admin={admin}>
        <DevicePage
          deviceId="lamp"
          state={{ connection: "ready", runs: [], directory: listing(rows, { devices: device === undefined ? [] : [device] }) }}
          onOpenChat={onOpenChat}
          onSettings={() => undefined}
        />
      </InWorkspace>,
    );

  it("says what it is and measures, and sends only an admin to its settings", async () => {
    const admins = await shown(LAMP, true);
    for (const words of ["Lamp", "Hall", "Connected", "21.4 °C"]) expect(admins.textContent).toContain(words);
    expect(admins.querySelector("a")?.getAttribute("href")).toBe("/settings/hardware/lamp");
    unmountAll();
    const members = await shown({ ...LAMP, closed: true }, false);
    expect(members.textContent).toContain("Only admins can read what is said to this device.");
    expect(members.querySelector("a")).toBeNull();
  });

  it("leads to its chat once somebody has talked to it", async () => {
    const onOpenChat = vi.fn();
    const talked = await shown(LAMP, false, [placed("said", { section: "devices", place: { kind: "device", id: "lamp" } })], onOpenChat);
    expect(talked.textContent).not.toContain("Nobody has talked");
    await clickSettled(talked.querySelector('a[href="/tasks/said"]'));
    expect(onOpenChat).toHaveBeenCalledWith("said");
  });

  it("says when it is not here any more", async () => {
    expect((await shown(undefined, true)).textContent).toContain("This device is not here any more.");
  });
});

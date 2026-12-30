import {
  sectionOrder,
  SIDEBAR_FIRST,
  SIDEBAR_PINNED_MAX,
  type SidebarDevice,
  type SidebarLayout,
  type TaskListRow,
  type TaskSidebarResult,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  roomsOf,
  devicesNamed,
  deviceItems,
  shownCount,
  sidebarView,
  withFold,
  withRoomFold,
  withHidden,
  withMove,
  type Listed,
} from "../../../src/features/sessions/sidebar-layout.js";
import { listing, taskRow as row } from "../../support/rows.js";

const device = (id: string, extra: Partial<SidebarDevice> = {}): SidebarDevice => ({ id, name: id, connected: true, ...extra });
/** The chat a device speaks in now. */
const spoken = (id: string, of: string, extra: Partial<TaskListRow> = {}): TaskListRow =>
  row(id, id, { deviceChat: true, section: "devices", place: { kind: "device", id: of }, ...extra });

const names = (items: readonly Listed[]): readonly unknown[] =>
  items.map((item) => (item.kind === "chat" && item.sides.length > 0 ? [item.key, names(item.sides)] : item.key));
function viewOf(rows: readonly TaskListRow[], extra: Partial<TaskSidebarResult> = {}, onlyNeeds = false) {
  const { sidebar, rows: listed } = listing(rows, extra);
  const view = sidebarView(sidebar!, listed, { onlyNeeds });
  return {
    ...view,
    home: view.home?.key,
    pinned: names(view.pinned),
    sections: view.sections.map(({ section, items, total }) => [section, names(items), total]),
  };
}

describe("the sidebar's sections", () => {
  it("keep a chat pinned past the most that stand on top", () => {
    const kept = Array.from({ length: SIDEBAR_PINNED_MAX }, (_, each) => row(`pin-${String(each)}`, "Kept", { pinned: true }));
    const sections = listing([row("late", "Late")]).sidebar!.sections;
    const view = viewOf([...kept, row("late", "Late", { pinned: true })], { pinned: kept.map(({ taskId }) => taskId), sections });
    expect(view.pinned).toHaveLength(SIDEBAR_PINNED_MAX);
    expect(view.sections).toEqual([["mine", ["late"], 1]]);
  });

  it("are looked at one at a time, whole though folded or hidden, with what is pinned of it", () => {
    const rows = [row("home", "Home", { chatKind: "home" }), row("trip", "Trip"), row("kept", "Kept", { pinned: true })];
    const devices = [device("lamp"), device("bell", { pinned: true })];
    const { sidebar, rows: listed } = listing(rows, { devices, layout: { folded: ["mine"], hidden: ["devices"] } });
    const look = (only?: "mine" | "people" | "devices") => {
      const view = sidebarView(sidebar!, listed, { only });
      return [view.only, view.home?.key, names(view.pinned), view.sections.map(({ section, items }) => [section, names(items)])];
    };
    expect(sidebarView(sidebar!, listed).filled).toEqual(["mine", "devices"]);
    expect(look()).toEqual([undefined, "home", ["kept", "device:bell"], [["mine", []]]]);
    expect(look("mine")).toEqual(["mine", undefined, ["kept"], [["mine", ["trip"]]]]);
    expect(look("devices")).toEqual(["devices", undefined, ["device:bell"], [["devices", ["device:lamp"]]]]);
    // There is nobody in it any more: all of them are listed again.
    expect(look("people")).toEqual(look());
  });

  it("count a device that waits for the reader's word among what needs them, folded, hidden or past the first", () => {
    const many = Array.from({ length: SIDEBAR_FIRST.devices }, (_, each) => device(`lamp-${String(each)}`));
    const waits = [device("new", { waits: "pending" }), device("old", { waits: "changed", archived: true })];
    const view = viewOf([row("trip", "Trip")], { devices: [...many, ...waits] });
    expect(view.needs).toBe(2);
    expect(view.sections.at(-1)?.[1]).toHaveLength(SIDEBAR_FIRST.devices + 2);
    const layout = { folded: ["devices" as const] };
    expect(viewOf([], { devices: [...many, ...waits], layout }).sections).toEqual([
      ["devices", ["device:new", "device:old"], SIDEBAR_FIRST.devices + 2],
    ]);
    expect(viewOf([row("trip", "Trip")], { devices: [...many, ...waits] }, true).sections).toEqual([
      ["devices", ["device:new", "device:old"], 2],
    ]);
  });

  it("come after Home and what is pinned, each with its own, and an empty one not at all", () => {
    const view = viewOf([
      row("home", "Home", { chatKind: "home" }),
      row("trip", "Trip"),
      row("kept", "Kept", { pinned: true }),
      row("sam", "Sam", { conversationHome: { kind: "direct", epoch: 0 } }),
      row("ours", "Ours", { members: ["p-sam"] }),
    ]);
    expect(view).toMatchObject({ home: "home", pinned: ["kept"], needs: 0 });
    expect(view.sections).toEqual([
      ["mine", ["trip"], 1],
      ["people", ["sam"], 1],
      ["shared", ["ours"], 1],
    ]);
  });

  it("nests side chats beneath the chat they came from, but for one that waits, and lists a loop flat", () => {
    const rows = [
      row("trip", "Trip"),
      row("hotel", "Hotel", { parentChatId: "trip" }),
      row("beds", "Beds", { parentChatId: "hotel" }),
      row("asks", "Asks", { parentChatId: "trip", needs: ["question"] }),
      row("a", "A", { parentChatId: "b" }),
      row("b", "B", { parentChatId: "a" }),
    ];
    const [mine] = viewOf(rows).sections;
    expect(mine?.[1]).toEqual([["trip", [["hotel", ["beds"]]]], "asks", "a", "b"]);
    const { sidebar, rows: listed } = listing(rows);
    expect(shownCount(sidebarView(sidebar!, listed).sections[0]!.items)).toBe(6);
  });

  it("show their first rows and every one that waits for the reader, and folded only those", () => {
    const rows = Array.from({ length: 8 }, (_, at) => row(`c${at}`, `c${at}`, at === 7 ? { needs: ["approval"] } : {}));
    expect(viewOf(rows).sections).toEqual([["mine", ["c0", "c1", "c2", "c3", "c4", "c5", "c7"], 8]]);
    expect(viewOf(rows, { layout: { folded: ["mine"] } }).sections).toEqual([["mine", ["c7"], 8]]);
  });

  it("fold what runs by itself until the reader unfolds it", () => {
    const rows = [row("digest", "Digest", { chatKind: "run" })];
    expect(viewOf(rows).sections).toEqual([["automatic", [], 1]]);
    expect(viewOf(rows, { layout: { folded: [] } }).sections).toEqual([["automatic", ["digest"], 1]]);
  });

  it("stand as the reader arranged them, without the hidden ones, whose needs are still found", () => {
    const rows = [row("trip", "Trip"), row("ours", "Ours", { members: ["p-sam"], needs: ["question"] })];
    const layout: SidebarLayout = { order: ["shared", "mine"], hidden: ["shared"] };
    expect(viewOf(rows, { layout })).toMatchObject({ needs: 1, sections: [["mine", ["trip"], 1]] });
    expect(viewOf(rows, { layout }, true).sections).toEqual([["shared", ["ours"], 1]]);
  });

  it("leave out what is archived until it needs the reader", () => {
    const rows = [row("old", "Old", { archived: true }), row("asks", "Asks", { archived: true, needs: ["question"] })];
    expect(viewOf(rows).sections).toEqual([["mine", ["asks"], 1]]);
  });

  it("count what waits beyond what one answer names", () => {
    expect(viewOf([row("asks", "Asks", { needs: ["question"] })], { needsTotal: 41 }).needs).toBe(41);
  });
});

describe("devices in the sidebar", () => {
  it("are one row each with the chat they speak in, and a chat whose device is gone only while it waits", () => {
    const rows = [spoken("said", "kitchen"), spoken("left", "gone", { needs: ["question"] }), spoken("older", "gone2")];
    const view = viewOf(rows, { devices: [device("kitchen"), device("lamp", { archived: true }), device("top", { pinned: true })] });
    expect(view.pinned).toEqual(["device:top"]);
    expect(view.sections).toEqual([["devices", ["device:kitchen", "left"], 2]]);
  });

  it("show eight, and past those the ones that wait", () => {
    const devices = Array.from({ length: 12 }, (_, at) => device(`d${at}`));
    const [shown] = viewOf([spoken("asks", "d11", { needs: ["approval"] })], { devices }).sections;
    expect(shown?.[1]).toEqual([...devices.slice(0, 8).map(({ id }) => `device:${id}`), "device:d11"]);
    expect(shown?.[2]).toBe(12);
  });

  it("do not give away the chat of one that only admins read", () => {
    const { sidebar, rows } = listing([spoken("said", "hall")], { devices: [device("hall", { closed: true })] });
    expect(deviceItems(sidebar!, rows)[0]?.row).toBeUndefined();
  });

  it("stand by room, and are found by name or room", () => {
    const devices = [device("a", { room: "Kitchen" }), device("b"), device("c", { room: "Kitchen" }), device("Hall lamp")];
    const items = deviceItems(listing([], { devices }).sidebar!, []);
    expect(roomsOf(items).map((one) => [one.room, names(one.items)])).toEqual([
      ["Kitchen", ["device:a", "device:c"]],
      [undefined, ["device:b", "device:Hall lamp"]],
    ]);
    expect(names(devicesNamed(items, "kitch"))).toEqual(["device:a", "device:c"]);
    expect(names(devicesNamed(items, "LAMP"))).toEqual(["device:Hall lamp"]);
  });

  it("fold a room at a time once there are more than twelve, and show there only what waits", () => {
    const layout: SidebarLayout = { foldedRooms: ["Room 0"] };
    const some = (count: number) => Array.from({ length: count }, (_, at) => device(`d${at}`, at === 1 ? {} : { room: `Room ${at % 3}` }));
    const roomsIn = (count: number) => {
      const { sidebar, rows } = listing([spoken("asks", "d3", { needs: ["question"] })], { devices: some(count), layout });
      return sidebarView(sidebar!, rows).sections.find(({ section }) => section === "devices");
    };
    const few = roomsIn(12);
    expect(few?.rooms?.map(({ room, folded }) => [room, folded])).toEqual([
      ["Room 0", undefined],
      [undefined, undefined],
      ["Room 2", undefined],
    ]);
    const many = roomsIn(13);
    expect(many?.rooms?.map(({ room, folded, total, items }) => [room, folded, total, names(items)])).toEqual([
      ["Room 0", true, 5, ["device:d3"]],
      [undefined, undefined, 1, ["device:d1"]],
      ["Room 2", false, 4, ["device:d2", "device:d5", "device:d8", "device:d11"]],
      ["Room 1", false, 3, ["device:d4", "device:d7"]],
    ]);
    expect(many?.total).toBe(13);
  });
});

describe("arranging the sidebar", () => {
  it("moves, hides and folds one section and leaves the rest of the layout", () => {
    const layout: SidebarLayout = { byRoom: false };
    expect(sectionOrder(withMove(layout, "people", -1))).toEqual(["people", "mine", "shared", "devices", "automatic"]);
    expect(withMove(layout, "mine", -1)).toBe(layout);
    expect(withHidden(withHidden(layout, "shared"), "shared")).toEqual({ byRoom: false, hidden: [] });
    expect(withFold(layout, "mine")).toEqual({ byRoom: false, folded: ["automatic", "mine"] });
    expect(withFold(layout, "automatic")).toEqual({ byRoom: false, folded: [] });
    const folded = withRoomFold({ ...layout, foldedRooms: ["Shed"] }, "Hall", ["Hall", undefined, "Attic"]);
    // A room that is gone leaves no fold behind.
    expect(folded).toEqual({ byRoom: false, foldedRooms: ["Hall"] });
    expect(withRoomFold(folded, "Hall", ["Hall"])).toEqual({ byRoom: false, foldedRooms: [] });
  });
});

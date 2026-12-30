import {
  foldedSections,
  SIDEBAR_FIRST,
  SIDEBAR_PINNED_MAX,
  sectionOrder,
  type SidebarDevice,
  type SidebarLayout,
  type SidebarSection,
  type TaskListRow,
} from "@tavi/contracts";

import type { Sidebar } from "../chat/store/types.js";

/** What stands where in the sidebar, worked out without a DOM: the owner says which chats a section begins with, and this puts them in place. */

/** A chat's row, and the side chats opened from it beneath it. */
export interface ListedChat {
  readonly kind: "chat";
  readonly key: string;
  readonly row: TaskListRow;
  readonly sides: readonly ListedChat[];
}
/** A device's row, and the chat it speaks in now where its reader may read that. */
export interface ListedDevice {
  readonly kind: "device";
  readonly key: string;
  readonly device: SidebarDevice;
  readonly row?: TaskListRow | undefined;
}
export type Listed = ListedChat | ListedDevice;

/** Devices of one room, as they are listed. */
export interface RoomView {
  /** Undefined for the devices that stand in none. */
  readonly room: string | undefined;
  /** Undefined where it does not fold: there are few devices, or it is no room. */
  readonly folded?: boolean | undefined;
  /** What is shown of it: folded, only what needs the reader. */
  readonly items: readonly Listed[];
  readonly total: number;
}

export interface SectionView {
  readonly section: SidebarSection;
  readonly folded: boolean;
  /** What is shown of it: folded, only what needs the reader. */
  readonly items: readonly Listed[];
  /** Its items under the rooms they stand in, where it is listed so. */
  readonly rooms?: readonly RoomView[] | undefined;
  /** How many it has, shown or not. */
  readonly total: number;
}

export interface SidebarView {
  /** The sections that have something, whatever their reader folded or hid: each may be looked at alone. */
  readonly filled: readonly SidebarSection[];
  /** The one that is listed alone, if any. */
  readonly only: SidebarSection | undefined;
  readonly home: ListedChat | undefined;
  readonly pinned: readonly Listed[];
  readonly sections: readonly SectionView[];
  /** How many chats and devices need the reader, listed here or not. */
  readonly needs: number;
}

export const waitsForReader = (row: TaskListRow | undefined): boolean => (row?.needs.length ?? 0) > 0;
/** Something of the device itself waits for the reader to approve it. */
const deviceWaits = (item: Listed): boolean => item.kind === "device" && item.device.waits !== undefined;
const needsReader = (item: Listed): boolean => waitsForReader(item.row) || deviceWaits(item);
/** What is archived is listed only while it needs the reader. */
const isListed = (item: Listed): boolean => (item.kind === "device" ? item.device : item.row).archived !== true || needsReader(item);

const chat = (row: TaskListRow, sides: readonly ListedChat[] = []): ListedChat => ({ kind: "chat", key: row.taskId, row, sides });

/** `list` without `one`, or with it. */
const toggled = <T>(list: readonly T[], one: T): T[] => (list.includes(one) ? list.filter((other) => other !== one) : [...list, one]);
export const withFold = (layout: SidebarLayout, section: SidebarSection): SidebarLayout => ({
  ...layout,
  folded: toggled(foldedSections(layout), section),
});
/** `room` folded, or unfolded; `rooms` are those there are, and a fold of any other is dropped. */
export const withRoomFold = (layout: SidebarLayout, room: string, rooms: readonly (string | undefined)[]): SidebarLayout => ({
  ...layout,
  foldedRooms: toggled(layout.foldedRooms ?? [], room).filter((one) => rooms.includes(one)),
});
export const withHidden = (layout: SidebarLayout, section: SidebarSection): SidebarLayout => ({
  ...layout,
  hidden: toggled(layout.hidden ?? [], section),
});
/** `section` one place up (-1) or down (1); unchanged at either end. */
export function withMove(layout: SidebarLayout, section: SidebarSection, by: -1 | 1): SidebarLayout {
  const order = [...sectionOrder(layout)];
  const at = order.indexOf(section);
  const other = order[at + by];
  if (other === undefined) return layout;
  order[at] = other;
  order[at + by] = section;
  return { ...layout, order };
}

/** Side chats beneath the chat each was opened from, where that one is shown too; a chain that loops back on itself is listed flat. */
function nested(rows: readonly TaskListRow[]): readonly ListedChat[] {
  const byId = new Map(rows.map((row) => [row.taskId, row]));
  const parentOf = (row: TaskListRow): string | undefined =>
    row.parentChatId !== undefined && byId.has(row.parentChatId) && !waitsForReader(row) ? row.parentChatId : undefined;
  const placed = new Set<string>();
  const place = (row: TaskListRow): ListedChat => {
    placed.add(row.taskId);
    return chat(
      row,
      rows.filter((one) => parentOf(one) === row.taskId && !placed.has(one.taskId)).map((one) => place(one)),
    );
  };
  const top = rows.filter((row) => parentOf(row) === undefined).map(place);
  return [...top, ...rows.filter((row) => !placed.has(row.taskId)).map((row) => chat(row))];
}

/** Every device, with the chat it speaks in now. */
export function deviceItems(sidebar: Sidebar, rows: readonly TaskListRow[]): readonly ListedDevice[] {
  const speaksIn = new Map(rows.flatMap((row) => (row.place?.kind === "device" ? [[row.place.id, row] as const] : [])));
  return sidebar.devices.map((device) => ({
    kind: "device",
    key: `device:${device.id}`,
    device,
    row: device.closed === true ? undefined : speaksIn.get(device.id),
  }));
}

/**
 * The sidebar as it is drawn. `rows` are its chats as the page has them now, so one that begins to need the reader, or
 * that they have just pinned or archived, moves before the owner is asked again. `onlyNeeds`: only what needs them.
 * `only`: one section, whole though it is folded or hidden, and all of them once it has nothing more.
 */
export function sidebarView(
  sidebar: Sidebar,
  rows: readonly TaskListRow[],
  { onlyNeeds = false, only: wanted }: { readonly onlyNeeds?: boolean; readonly only?: SidebarSection | undefined } = {},
): SidebarView {
  const { layout } = sidebar;
  const devices = deviceItems(sidebar, rows).filter(isListed);
  const ofDevice = new Set(devices.flatMap(({ row }) => (row === undefined ? [] : [row.taskId])));
  const chats = rows.filter((row) => !ofDevice.has(row.taskId) && row.section !== undefined && isListed(chat(row)));
  const kept = <T extends Listed>(items: readonly T[]): readonly T[] => (onlyNeeds ? items.filter(needsReader) : items);
  const byId = new Map(chats.map((row) => [row.taskId, row]));
  const homeRow = sidebar.home === undefined ? undefined : byId.get(sidebar.home);
  const home = homeRow === undefined ? undefined : kept([chat(homeRow)])[0];
  const wasPinned = new Set(sidebar.pinned);
  // Past the most that stand on top, a pinned chat stays in its section.
  const isFull = wasPinned.size >= SIDEBAR_PINNED_MAX;
  const isPinned = (row: TaskListRow): boolean => row.pinned === true && row.section !== "home" && (!isFull || wasPinned.has(row.taskId));
  const pinnedRows = [
    ...sidebar.pinned.flatMap((id) => byId.get(id) ?? []).filter(isPinned),
    ...chats.filter((row) => isPinned(row) && !wasPinned.has(row.taskId)),
  ];
  const pinned = kept([...pinnedRows.map((row) => chat(row)), ...devices.filter(({ device }) => device.pinned === true)]);
  const isOf = (section: SidebarSection, item: Listed): boolean =>
    item.kind === "device" ? section === "devices" : item.row.section === section;

  const folded = foldedSections(layout);
  const itemsOf = (section: SidebarSection): { readonly all: readonly Listed[]; readonly total: number } => {
    const own = chats.filter((row) => row.section === section && !isPinned(row));
    if (section === "devices") {
      const standing = devices.filter(({ device }) => device.pinned !== true);
      // A device that is gone keeps its chats, and one of them may still wait for an answer.
      const all = [...standing, ...own.filter(waitsForReader).map((row) => chat(row))];
      return { all, total: all.length };
    }
    const { first, total } = sidebar.sections[section];
    const begins = new Set(first);
    const shown = own.filter((row) => begins.has(row.taskId) || waitsForReader(row));
    return { all: section === "mine" ? nested(shown) : shown.map((row) => chat(row)), total: Math.max(total, shown.length) };
  };
  const filled = sectionOrder(layout).filter((section) => itemsOf(section).total > 0 || pinned.some((item) => isOf(section, item)));
  const only = wanted !== undefined && filled.includes(wanted) ? wanted : undefined;
  const sections = sectionOrder(layout)
    .filter((section) => (only === undefined ? onlyNeeds || layout.hidden?.includes(section) !== true : section === only))
    .map((section): SectionView => {
      const { all, total } = itemsOf(section);
      const isFolded = !onlyNeeds && only === undefined && folded.includes(section);
      const waiting = all.filter(needsReader);
      if (section === "devices" && layout.byRoom !== false && all.some(({ kind }) => kind === "device")) {
        const rooms = onlyNeeds || isFolded ? roomsOf(waiting) : firstRooms(roomsOf(all, layout), SIDEBAR_FIRST.devices);
        const items = rooms.flatMap((room) => room.items);
        return { section, folded: isFolded, items, rooms, total: onlyNeeds ? items.length : total };
      }
      const items = onlyNeeds || isFolded ? waiting : section === "devices" ? firstOf(all, SIDEBAR_FIRST.devices) : all;
      return { section, folded: isFolded, items, total: onlyNeeds ? items.length : total };
    })
    .filter(({ items, total }) => items.length > 0 || total > 0);
  // Those past what one answer names are counted with those that are.
  const unnamed = sidebar.needsTotal - sidebar.needs.length;
  return {
    filled,
    only,
    home: only === undefined ? home : undefined,
    pinned: only === undefined ? pinned : pinned.filter((item) => isOf(only, item)),
    sections,
    needs: rows.filter(waitsForReader).length + unnamed + devices.filter(deviceWaits).length,
  };
}

/** The first `count` of `items`, and any after them that needs the reader. */
const firstOf = (items: readonly Listed[], count: number): readonly Listed[] =>
  items.filter((item, index) => index < count || needsReader(item));

/** How many rows a section shows, side chats among them. */
export const shownCount = (items: readonly Listed[]): number =>
  items.reduce((count, item) => count + 1 + (item.kind === "chat" ? shownCount(item.sides) : 0), 0);

/** Past so many devices, each room folds by itself. */
const ROOMS_FOLD_PAST = 12;

/**
 * Devices by the rooms they stand in, in the order they came; those with none under no name. With a `layout` the rooms
 * its reader folded show only what needs them, once there are enough devices for rooms to fold.
 */
export function roomsOf(items: readonly Listed[], layout?: SidebarLayout): readonly RoomView[] {
  const rooms = new Map<string | undefined, Listed[]>();
  for (const item of items) {
    const room = item.kind === "device" ? item.device.room : undefined;
    rooms.set(room, [...(rooms.get(room) ?? []), item]);
  }
  const folds = layout !== undefined && items.filter(({ kind }) => kind === "device").length > ROOMS_FOLD_PAST;
  return [...rooms].map(([room, inRoom]): RoomView => {
    const total = inRoom.length;
    if (!folds || room === undefined) return { room, items: inRoom, total };
    const folded = layout.foldedRooms?.includes(room) === true;
    return { room, folded, items: folded ? inRoom.filter(needsReader) : inRoom, total };
  });
}

/** The first rooms, for `count` rows: a folded room is one. What needs the reader is there in any room. */
function firstRooms(rooms: readonly RoomView[], count: number): readonly RoomView[] {
  let left = count;
  return rooms.flatMap((room): readonly RoomView[] => {
    const fits = Math.max(left, 0);
    left -= room.folded === true ? 1 : room.items.length;
    if (room.folded === true && fits > 0) return [room];
    const items = firstOf(room.items, fits);
    return items.length === 0 ? [] : [{ ...room, items }];
  });
}

/** Devices whose name or room has `query` in it. */
export function devicesNamed(devices: readonly ListedDevice[], query: string): readonly ListedDevice[] {
  const wanted = query.toLocaleLowerCase();
  return devices.filter(({ device }) => [device.name, device.room ?? ""].some((words) => words.toLocaleLowerCase().includes(wanted)));
}

/** A chat as its row: that of the device that speaks in it now, or its own. */
export function listedOf(row: TaskListRow, sidebar: Pick<Sidebar, "devices"> | undefined): Listed {
  const { place } = row;
  const device = place?.kind === "device" ? sidebar?.devices.find(({ id }) => id === place.id) : undefined;
  return device === undefined
    ? { kind: "chat", key: row.taskId, row, sides: [] }
    : { kind: "device", key: `device:${device.id}`, device, row };
}

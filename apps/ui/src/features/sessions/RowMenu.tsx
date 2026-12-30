import type { RefObject } from "react";

import type { SidebarPlace } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Icon, type IconName } from "../../ui/Icon.js";
import { Menu, type MenuItem } from "../../ui/Menu.js";
import { focusRowMenu } from "../../lib/focus-row-menu.js";
import { rowTitle } from "../center/model.js";
import { useAtHome } from "../shell/AtHome.js";
import { useAdmin, usePerson } from "../shell/Workspace.js";
import { rowActs, type RowAct, type RowReader } from "./row-acts.js";
import type { Listed } from "./sidebar-layout.js";
import type { RowActions } from "./SidebarRow.js";

const ACTS: Readonly<Record<RowAct, { readonly words: UiKey; readonly icon: IconName; readonly letter?: string; readonly danger?: true }>> =
  {
    pin: { words: "sessions.pin", icon: "pin", letter: "p" },
    unpin: { words: "sessions.unpin", icon: "unpin", letter: "p" },
    rename: { words: "sessions.rename", icon: "square-pen", letter: "r" },
    unread: { words: "sessions.markUnread", icon: "message", letter: "u" },
    read: { words: "sessions.markRead", icon: "check", letter: "u" },
    settings: { words: "sessions.settings", icon: "sliders", letter: "s" },
    share: { words: "sessions.share", icon: "users" },
    people: { words: "sessions.people", icon: "users" },
    properties: { words: "sessions.properties", icon: "info", letter: "i" },
    who: { words: "sessions.who", icon: "shield" },
    fresh: { words: "sessions.fresh", icon: "refresh" },
    runs: { words: "sessions.runs", icon: "center-activity" },
    schedule: { words: "sessions.changeSchedule", icon: "calendar" },
    archive: { words: "sessions.archive", icon: "archive", letter: "a" },
    archiveForMe: { words: "sessions.archiveForMe", icon: "archive", letter: "a" },
    unarchive: { words: "sessions.unarchive", icon: "unarchive", letter: "a" },
    hide: { words: "sessions.hide", icon: "eye-off", letter: "h" },
    show: { words: "sessions.show", icon: "eye", letter: "h" },
    devicePage: { words: "sessions.devicePage", icon: "cpu" },
    leave: { words: "sessions.leave", icon: "user", letter: "l" },
    delete: { words: "sessions.delete.more", icon: "trash", danger: true },
  };

/** What a row is called. */
export const listedName = (item: Listed): string => (item.kind === "device" ? item.device.name : rowTitle(item.row));

/** The place a row's marks are on. */
export const placeOf = (item: Listed): SidebarPlace | undefined =>
  item.kind === "device" ? { kind: "device", id: item.device.id } : item.row.place;

/** The key that finds a row on the page again, once Undo has brought it back. */
export const rowKeyOf = (item: Listed): string => `row:${placeOf(item)?.kind ?? "task"}:${placeOf(item)?.id ?? item.key}`;

/** Who reads the list, as far as it says what they may do with a row. */
export function useRowReader(): RowReader {
  const home = useAtHome();
  return { me: usePerson(), admin: useAdmin(), others: home !== undefined && home.others.length > 0 };
}

/** Everything a row can do, behind one button: the same on the list, on a section's own page and in the chat's header. */
export function RowMenu({
  item,
  actions,
  area,
  button,
  onRename,
}: {
  readonly item: Listed;
  readonly actions: RowActions;
  /** The row, whose right click or long press opens it too. */
  readonly area?: RefObject<HTMLElement | null>;
  /** Its button, which who is in a chat is shown beside. */
  readonly button: RefObject<HTMLButtonElement | null>;
  /** Puts a field in the place of the name. */
  readonly onRename: () => void;
}) {
  const t = useT();
  const reader = useRowReader();
  const { mark, deeds } = actions;
  const title = listedName(item);
  const place = placeOf(item);
  const marks = item.kind === "device" ? item.device : item.row;
  const set = (change: Parameters<RowActions["mark"]>[1]): void => {
    if (place !== undefined) void mark([place], change);
  };
  /** Where the row was when something was done to it: the page's main part has rows that the list beside it has too. */
  const within = (): Element | null => area?.current?.closest("#main") ?? null;
  /** Another list has it from now on, and focus follows it there. */
  const pin = (pinned: boolean): void => {
    const here = within();
    set({ pinned });
    focusRowMenu(rowKeyOf(item), here);
  };
  /** Off this list at once, and back as it was with Undo. */
  const move = (archived: boolean, said: UiKey): void => {
    const here = within();
    set({ archived });
    deeds.say(t(said, { title }), {
      rowKey: rowKeyOf(item),
      within: here,
      undo: () => set({ archived: !archived, ...(archived && marks.pinned === true ? { pinned: true } : {}) }),
    });
  };
  const chat = item.row;
  const doing: Readonly<Record<RowAct, () => void>> = {
    pin: () => pin(true),
    unpin: () => pin(false),
    rename: onRename,
    unread: () => set({ read: false }),
    read: () => set({ read: true }),
    settings: () => deeds.settings(item),
    share: () => chat !== undefined && deeds.people(chat, button),
    people: () => chat !== undefined && deeds.people(chat, button),
    properties: () => item.kind === "device" && deeds.properties(item),
    who: () => item.kind === "device" && deeds.devicePage(item.device.id, "who"),
    fresh: () => deeds.fresh(item),
    runs: () => place !== undefined && deeds.schedule(place, false),
    schedule: () => place !== undefined && deeds.schedule(place, true),
    archive: () => move(true, "sessions.archived.said"),
    archiveForMe: () => move(true, "sessions.archived.said"),
    unarchive: () => move(false, "sessions.shown.said"),
    hide: () => move(true, "sessions.hidden.said"),
    show: () => move(false, "sessions.shown.said"),
    devicePage: () => item.kind === "device" && deeds.devicePage(item.device.id),
    leave: () => chat !== undefined && deeds.leave(chat),
    delete: () => chat !== undefined && deeds.remove(chat),
  };
  const groups = rowActs(item, reader).map((group) =>
    group.map((act): MenuItem => {
      const { words, icon, letter, danger } = ACTS[act];
      return {
        label: t(words),
        icon,
        onSelect: () => void doing[act](),
        ...(letter === undefined ? {} : { letter }),
        ...(danger === undefined ? {} : { danger }),
      };
    }),
  );
  if (groups.length === 0) return null;
  return (
    <Menu label={t("sessions.menu.label", { title })} className="button-xs" items={groups} area={area} buttonRef={button}>
      <Icon name="ellipsis" size="sm" />
    </Menu>
  );
}

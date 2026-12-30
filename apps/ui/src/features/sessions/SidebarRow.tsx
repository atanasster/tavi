import { useRef, type ReactNode } from "react";

import type { SidebarChange, SidebarPlace, TaskListRow } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Avatar } from "../../ui/Avatar.js";
import { Icon, type IconName } from "../../ui/Icon.js";
import { rowTitle } from "../center/model.js";
import { othersIn, withEveryone } from "../chat/shared-chat.js";
import { AppLink } from "../shell/AppLink.js";
import { namesOf, useAtHome, type AtHome } from "../shell/AtHome.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { devicePath, taskPath } from "../shell/route.js";
import { usePerson } from "../shell/Workspace.js";
import { chatNote, deviceNote, type NoteContext, type RowNote } from "./row-note.js";
import { RowMenu, rowKeyOf } from "./RowMenu.js";
import { RowName } from "./RowName.js";
import type { Listed, ListedChat, ListedDevice } from "./sidebar-layout.js";
import { useRenaming } from "./use-renaming.js";
import type { RowDeeds } from "./use-row-deeds.js";

/** What a row does, wherever it is listed. */
export interface RowActions {
  readonly openChat: (taskId: string) => void;
  readonly openDevice: (deviceId: string) => void;
  readonly mark: (places: readonly SidebarPlace[], change: SidebarChange) => void;
  readonly deeds: RowDeeds;
}

/** What every row of a list is drawn from beside itself. */
export interface RowFrame {
  readonly actions: RowActions;
  readonly onScreen: OnScreen;
  readonly context: NoteContext;
}

/** What is on screen beside the list: a chat, or the page of a device. */
export interface OnScreen {
  readonly taskId?: string | undefined;
  readonly deviceId?: string | undefined;
}

/** One line of the sidebar: what it is, its name and the one thing worth saying of it now; and the side chats beneath it. */
export function SidebarRow({
  item,
  frame,
  side = false,
}: {
  readonly item: Listed;
  readonly frame: RowFrame;
  /** It is listed beneath the chat it was opened from. */
  readonly side?: boolean;
}) {
  const { actions, onScreen, context } = frame;
  const row =
    item.kind === "device" ? (
      <DeviceRow
        item={item}
        note={deviceNote(item.device, item.row, context)}
        actions={actions}
        current={item.row === undefined ? onScreen.deviceId === item.device.id : onScreen.taskId === item.row.taskId}
      />
    ) : (
      <ChatRow item={item} note={chatNote(item.row, context)} actions={actions} current={onScreen.taskId === item.row.taskId} side={side} />
    );
  return (
    <>
      {row}
      {item.kind === "chat" ? item.sides.map((one) => <SidebarRow key={one.key} item={one} frame={frame} side />) : null}
    </>
  );
}

function ChatRow({
  item,
  note,
  actions,
  current,
  side,
}: {
  readonly item: ListedChat;
  readonly note: RowNote;
  readonly actions: RowActions;
  readonly current: boolean;
  readonly side: boolean;
}) {
  const t = useT();
  const me = usePerson();
  const home = useAtHome();
  const { row } = item;
  const title = rowTitle(row);
  const isHome = row.section === "home";
  // The chat app it came from, by its descriptor's label: none for the front ends, a routine or a reminder.
  const channel = useChannelNames().label(row.channel?.kind ?? "");
  // Nobody else sees one's own Home, which is worth saying where others sign in too.
  const alone = isHome && home !== undefined && home.others.length > 0 && note.tone === undefined;
  return (
    <RowLine item={item} actions={actions} current={current} side={side}>
      <AppLink className="session" href={taskPath(row.taskId)} current={current} onFollow={() => actions.openChat(row.taskId)}>
        <ChatIcon row={row} title={title} me={me} home={home} />
        <span className={classes("session-title truncate", row.unread === true && "unread")} title={title}>
          {title}
        </span>
        {channel === undefined ? null : <span className="session-mark">{channel}</span>}
        <Note note={alone ? { text: t("share.onlyYou") } : note} />
        {row.unread === true ? <span className="unread-dot" role="img" aria-label={t("sessions.unread")} /> : null}
      </AppLink>
    </RowLine>
  );
}

function DeviceRow({
  item,
  note,
  actions,
  current,
}: {
  readonly item: ListedDevice;
  readonly note: RowNote | undefined;
  readonly actions: RowActions;
  readonly current: boolean;
}) {
  const t = useT();
  const { device, row } = item;
  return (
    <RowLine item={item} actions={actions} current={current}>
      <AppLink
        className="session"
        href={row === undefined ? devicePath(device.id) : taskPath(row.taskId)}
        current={current}
        onFollow={() => (row === undefined ? actions.openDevice(device.id) : actions.openChat(row.taskId))}
      >
        <span className="session-icon session-icon-device">
          <Icon name={device.talks === true ? "speaker" : "cpu"} size="sm" />
          <span
            className={classes("session-presence", device.connected && "here")}
            role="img"
            aria-label={t(device.connected ? "sessions.device.connected" : "sessions.device.notConnected")}
          />
        </span>
        <span className="session-title truncate" title={device.room === undefined ? device.name : `${device.name}, ${device.room}`}>
          {device.name}
        </span>
        {device.mine === true ? <span className="session-mark">{t("sessions.device.mine")}</span> : null}
        {note === undefined ? null : <Note note={note} />}
      </AppLink>
    </RowLine>
  );
}

const Note = ({ note: { text, tone } }: { readonly note: RowNote }) => (
  <span className={classes("session-note", tone !== undefined && `session-note-${tone}`)}>{text}</span>
);

/** A row's line: its link, or its name as a field while it is renamed, and its menu beside it. */
function RowLine({
  item,
  actions,
  current,
  side = false,
  children,
}: {
  readonly item: Listed;
  readonly actions: RowActions;
  readonly current: boolean;
  readonly side?: boolean;
  /** The row's link. */
  readonly children: ReactNode;
}) {
  const line = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { renaming, start, done } = useRenaming(button);
  return (
    <li ref={line} data-row-key={rowKeyOf(item)} className={classes("session-item", side && "side-chat", current && "current")}>
      {renaming ? (
        <RowName item={item} onSave={(name) => actions.deeds.rename(item, name)} onDone={done} />
      ) : (
        <>
          {children}
          <div className="session-actions">
            <RowMenu item={item} actions={actions} area={line} button={button} onRename={start} />
          </div>
        </>
      )}
    </li>
  );
}

/** What kind of chat a row is, as a picture: a square for a chat with Tavi, a circle for people. Its words are its title's. */
function ChatIcon({
  row,
  title,
  me,
  home,
}: {
  readonly row: TaskListRow;
  readonly title: string;
  readonly me: string;
  readonly home: AtHome | undefined;
}) {
  const t = useT();
  if (row.section === "people")
    return (
      <span className="session-icon session-icon-people">
        <Avatar name={title} />
      </span>
    );
  if (row.section === "shared") {
    const everyone = withEveryone(row);
    const others = othersIn(row, me);
    const said = everyone ? t("share.everyone") : home === undefined ? t("sessions.section.shared") : namesOf(others, home);
    const first = others[0];
    return (
      <span className="session-icon session-icon-people" role="img" aria-label={said} title={said}>
        {everyone || home === undefined || first === undefined ? <Icon name="users" size="sm" /> : <Avatar name={home.nameOf(first)} />}
      </span>
    );
  }
  return (
    <span className={`session-icon session-icon-${row.section === "home" ? "home" : row.section === "automatic" ? "automatic" : "chat"}`}>
      <Icon name={iconOf(row)} size="sm" />
      {row.memoryMode === "private" ? <span className="visually-hidden">{t("sessions.private")}</span> : null}
    </span>
  );
}

const iconOf = (row: TaskListRow): IconName =>
  row.section === "home" ? "house" : row.section === "automatic" ? "calendar" : row.memoryMode === "private" ? "ghost" : "message";

const classes = (...names: readonly (string | false)[]): string => names.filter((name) => name !== false).join(" ");

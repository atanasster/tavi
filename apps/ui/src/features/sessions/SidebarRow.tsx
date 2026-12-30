import type { ReactNode } from "react";

import type { SidebarChange, SidebarDevice, SidebarPlace, TaskListRow } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Avatar } from "../../ui/Avatar.js";
import { Icon, type IconName } from "../../ui/Icon.js";
import { IconButton } from "../../ui/IconButton.js";
import { rowTitle } from "../center/model.js";
import { isDeletable, othersIn, withEveryone } from "../chat/shared-chat.js";
import { AppLink } from "../shell/AppLink.js";
import { namesOf, useAtHome, type AtHome } from "../shell/AtHome.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { devicePath, taskPath } from "../shell/route.js";
import { usePerson } from "../shell/Workspace.js";
import { chatNote, deviceNote, type NoteContext, type RowNote } from "./row-note.js";
import type { Listed } from "./sidebar-layout.js";

/** What a row does, wherever it is listed. */
export interface RowActions {
  readonly openChat: (taskId: string) => void;
  readonly openDevice: (deviceId: string) => void;
  readonly mark: (places: readonly SidebarPlace[], change: SidebarChange) => void;
  /** Asks whether to delete a chat for good. */
  readonly onDelete?: ((row: TaskListRow) => void) | undefined;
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
        device={item.device}
        row={item.row}
        note={deviceNote(item.device, item.row, context)}
        actions={actions}
        current={item.row === undefined ? onScreen.deviceId === item.device.id : onScreen.taskId === item.row.taskId}
      />
    ) : (
      <ChatRow
        row={item.row}
        note={chatNote(item.row, context)}
        actions={actions}
        current={onScreen.taskId === item.row.taskId}
        side={side}
      />
    );
  return (
    <>
      {row}
      {item.kind === "chat" ? item.sides.map((one) => <SidebarRow key={one.key} item={one} frame={frame} side />) : null}
    </>
  );
}

function ChatRow({
  row,
  note,
  actions,
  current,
  side,
}: {
  readonly row: TaskListRow;
  readonly note: RowNote;
  readonly actions: RowActions;
  readonly current: boolean;
  readonly side: boolean;
}) {
  const t = useT();
  const me = usePerson();
  const home = useAtHome();
  const title = rowTitle(row);
  const isHome = row.section === "home";
  // The chat app it came from, by its descriptor's label: none for the front ends, a routine or a reminder.
  const channel = useChannelNames().label(row.channel?.kind ?? "");
  // Nobody else sees one's own Home, which is worth saying where others sign in too.
  const alone = isHome && home !== undefined && home.others.length > 0 && note.tone === undefined;
  return (
    <li className={classes("session-item", side && "side-chat", current && "current")}>
      <AppLink className="session" href={taskPath(row.taskId)} current={current} onFollow={() => actions.openChat(row.taskId)}>
        <ChatIcon row={row} title={title} me={me} home={home} />
        <span className={classes("session-title truncate", row.unread === true && "unread")} title={title}>
          {title}
        </span>
        {channel === undefined ? null : <span className="session-mark">{channel}</span>}
        <Note note={alone ? { text: t("share.onlyYou") } : note} />
        {row.unread === true ? <span className="unread-dot" role="img" aria-label={t("sessions.unread")} /> : null}
      </AppLink>
      {isHome || row.place === undefined ? null : (
        <RowButtons title={title} marks={row} place={row.place} mark={actions.mark}>
          {actions.onDelete === undefined || !isDeletable(row, me) ? null : (
            <IconButton
              icon="trash"
              size="sm"
              className="button-xs"
              label={t("sessions.delete.action")}
              aria-label={t("sessions.delete.label", { title })}
              onClick={() => actions.onDelete?.(row)}
            />
          )}
        </RowButtons>
      )}
    </li>
  );
}

function DeviceRow({
  device,
  row,
  note,
  actions,
  current,
}: {
  readonly device: SidebarDevice;
  readonly row: TaskListRow | undefined;
  readonly note: RowNote | undefined;
  readonly actions: RowActions;
  readonly current: boolean;
}) {
  const t = useT();
  return (
    <li className={classes("session-item", current && "current")}>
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
      <RowButtons title={device.name} marks={device} place={{ kind: "device", id: device.id }} mark={actions.mark} hides />
    </li>
  );
}

const Note = ({ note: { text, tone } }: { readonly note: RowNote }) => (
  <span className={classes("session-note", tone !== undefined && `session-note-${tone}`)}>{text}</span>
);

/** Pin and archive, and what else a kind of row has. A device is hidden rather than archived: nothing of it is put away. */
function RowButtons({
  title,
  marks,
  place,
  mark,
  hides = false,
  children,
}: {
  readonly title: string;
  readonly marks: Pick<TaskListRow, "pinned" | "archived">;
  readonly place: SidebarPlace;
  readonly mark: RowActions["mark"];
  readonly hides?: boolean;
  readonly children?: ReactNode;
}) {
  const t = useT();
  const { pinned = false, archived = false } = marks;
  const away = hides
    ? archived
      ? (["eye", "sessions.show", "sessions.showLabel"] as const)
      : (["eye-off", "sessions.hide", "sessions.hideLabel"] as const)
    : archived
      ? (["unarchive", "sessions.unarchive", "sessions.unarchiveLabel"] as const)
      : (["archive", "sessions.archive", "sessions.archiveLabel"] as const);
  const [icon, words, label] = away;
  return (
    <div className="actions session-actions">
      <IconButton
        icon={pinned ? "unpin" : "pin"}
        size="sm"
        className="button-xs"
        label={t(pinned ? "sessions.unpin" : "sessions.pin")}
        aria-label={t(pinned ? "sessions.unpinLabel" : "sessions.pinLabel", { title })}
        onClick={() => mark([place], { pinned: !pinned })}
      />
      <IconButton
        icon={icon}
        size="sm"
        className="button-xs"
        label={t(words)}
        aria-label={t(label, { title })}
        onClick={() => mark([place], { archived: !archived })}
      />
      {children}
    </div>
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

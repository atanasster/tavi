import { useRef, type ReactNode } from "react";

import type { SidebarChange, SidebarPlace } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Icon } from "../../ui/Icon.js";
import { rowTitle } from "../center/model.js";
import { ChatIcon } from "../chat-icon/ChatIcon.js";
import { AppLink } from "../shell/AppLink.js";
import { useAtHome } from "../shell/AtHome.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { devicePath, taskPath } from "../shell/route.js";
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
  /** Answers how many were kept, from the first on. That none was is said where the list is. */
  readonly mark: (places: readonly SidebarPlace[], change: SidebarChange) => Promise<number>;
  readonly deeds: RowDeeds;
}

/** What every row of a list is drawn from beside itself. */
export interface RowFrame {
  readonly actions: RowActions;
  readonly onScreen: OnScreen;
  readonly context: NoteContext;
  /** While several rows are picked at once: each has a box to tick in the place of its link and its menu. */
  readonly ticks?: Ticks | undefined;
}

export interface Ticks {
  readonly has: (item: Listed) => boolean;
  readonly toggle: (item: Listed) => void;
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
  const { actions, onScreen, context, ticks } = frame;
  const row =
    item.kind === "device" ? (
      <DeviceRow
        item={item}
        note={deviceNote(item.device, item.row, context)}
        actions={actions}
        ticks={ticks}
        current={item.row === undefined ? onScreen.deviceId === item.device.id : onScreen.taskId === item.row.taskId}
      />
    ) : (
      <ChatRow
        item={item}
        note={chatNote(item.row, context)}
        actions={actions}
        ticks={ticks}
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
  item,
  note,
  actions,
  ticks,
  current,
  side,
}: {
  readonly item: ListedChat;
  readonly note: RowNote;
  readonly actions: RowActions;
  readonly ticks: Ticks | undefined;
  readonly current: boolean;
  readonly side: boolean;
}) {
  const t = useT();
  const home = useAtHome();
  const { row } = item;
  const title = rowTitle(row);
  const isHome = row.section === "home";
  // The chat app it came from, by its descriptor's label: none for the front ends, a routine or a reminder.
  const channel = useChannelNames().label(row.channel?.kind ?? "");
  // Nobody else sees one's own Home, which is worth saying where others sign in too.
  const alone = isHome && home !== undefined && home.others.length > 0 && note.tone === undefined;
  return (
    <RowLine
      item={item}
      actions={actions}
      ticks={ticks}
      current={current}
      side={side}
      href={taskPath(row.taskId)}
      onFollow={() => actions.openChat(row.taskId)}
    >
      <ChatIcon row={row} title={title} />
      <RowWords
        title={
          <span className={classes("session-title truncate", row.unread === true && "unread")} title={title}>
            {title}
          </span>
        }
      >
        {channel === undefined ? null : <span className="session-mark">{channel}</span>}
        <Note note={alone ? { text: t("share.onlyYou") } : note} />
      </RowWords>
      {row.unread === true ? <span className="unread-dot" role="img" aria-label={t("sessions.unread")} /> : null}
    </RowLine>
  );
}

function DeviceRow({
  item,
  note,
  actions,
  ticks,
  current,
}: {
  readonly item: ListedDevice;
  readonly note: RowNote | undefined;
  readonly actions: RowActions;
  readonly ticks: Ticks | undefined;
  readonly current: boolean;
}) {
  const t = useT();
  const { device, row } = item;
  return (
    <RowLine
      item={item}
      actions={actions}
      ticks={ticks}
      current={current}
      href={row === undefined ? devicePath(device.id) : taskPath(row.taskId)}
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
      <RowWords
        title={
          <span className="session-title truncate" title={device.room === undefined ? device.name : `${device.name}, ${device.room}`}>
            {device.name}
          </span>
        }
      >
        {device.mine === true ? <span className="session-mark">{t("sessions.device.mine")}</span> : null}
        {note === undefined ? null : <Note note={note} />}
      </RowWords>
    </RowLine>
  );
}

/** A row's name, and what is said of it: beside it, and on a phone beneath it. */
export const RowWords = ({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) => (
  <span className="session-words">
    {title}
    <span className="session-about">{children}</span>
  </span>
);

const Note = ({ note: { text, tone } }: { readonly note: RowNote }) => (
  <span className={classes("session-note", tone !== undefined && `session-note-${tone}`)}>{text}</span>
);

/** A row's line: its link, or its name as a field while it is renamed, and its menu beside it; or a box to tick. */
function RowLine({
  item,
  actions,
  ticks,
  current,
  side = false,
  href,
  onFollow,
  children,
}: {
  readonly item: Listed;
  readonly actions: RowActions;
  readonly ticks: Ticks | undefined;
  readonly current: boolean;
  readonly side?: boolean;
  /** Where its link leads. */
  readonly href: string;
  readonly onFollow: () => void;
  /** What it says. */
  readonly children: ReactNode;
}) {
  const line = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { renaming, start, done } = useRenaming(button);
  if (ticks !== undefined)
    return (
      <li data-row-key={rowKeyOf(item)} className={classes("session-item", side && "side-chat")}>
        <label className="session">
          <input type="checkbox" checked={ticks.has(item)} onChange={() => ticks.toggle(item)} />
          {children}
        </label>
      </li>
    );
  return (
    <li ref={line} data-row-key={rowKeyOf(item)} className={classes("session-item", side && "side-chat", current && "current")}>
      {renaming ? (
        <RowName item={item} onSave={(name) => actions.deeds.rename(item, name)} onDone={done} />
      ) : (
        <>
          <AppLink className="session" href={href} current={current} onFollow={onFollow}>
            {children}
          </AppLink>
          <div className="session-actions">
            <RowMenu item={item} actions={actions} area={line} button={button} onRename={start} />
          </div>
        </>
      )}
    </li>
  );
}

const classes = (...names: readonly (string | false)[]): string => names.filter((name) => name !== false).join(" ");

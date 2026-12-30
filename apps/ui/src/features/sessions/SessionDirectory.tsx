import { isHousehold } from "@tavi/contracts";
import { rowTitle } from "../center/model.js";
import { IconButton } from "../../ui/IconButton.js";
import { Icon } from "../../ui/Icon.js";
import { nameAtHome, useAtHome } from "../shell/AtHome.js";
import { isDeletable, isShared } from "../chat/shared-chat.js";
import { PeopleInitials } from "../chat/ShareChat.js";
import { SidebarFrame } from "../shell/SidebarFrame.js";
import { directoryRows, TASK_STATUS_LABELS } from "../shell/shell.js";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useAnnounce } from "../../hooks/use-announce.js";
import type { SidebarChange, TaskListFilters, TaskListRow } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { useT } from "../../lib/i18n.js";
import { withParts } from "../../ui/with-parts.js";
import { directoryLayout, groupHeading, sessionFilters } from "./sessions.js";
import type { CanvasState, CanvasStore } from "../chat/store/types.js";
import { Failure, Pending } from "../../ui/Parts.js";
import { Button } from "../../ui/Button.js";
import { MAIN_ADMIN, useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { spoken } from "../chat/store/said.js";

export function SessionDirectory({
  state,
  store,
  homeChat = false,
  principal,
  selected,
  onSelect,
  onDelete,
  onNew,
  newLabel,
  onNewOwn,
  onNewPrivate,
  onHome,
  onCollapse,
}: {
  readonly state: CanvasState;
  readonly store: CanvasStore;
  /** `chat.home` is on: Home pinned on top, side chats under their parent, runs under Activity. */
  readonly homeChat?: boolean;
  /** Whose Home is pinned: another person's is listed as an ordinary chat. */
  readonly principal?: string | undefined;
  readonly selected: string | undefined;
  readonly onSelect: (id: string) => void;
  /** Asks whether to delete a chat for good. */
  readonly onDelete?: ((row: TaskListRow) => void) | undefined;
  readonly onNew?: (() => void) | undefined;
  readonly newLabel?: string | undefined;
  /** *New chat* of its own, beside *New side chat* while Home is on. */
  readonly onNewOwn?: (() => void) | undefined;
  /** *New private chat*. */
  readonly onNewPrivate?: (() => void) | undefined;
  /** Home before its first message, which has no chat to list yet. */
  readonly onHome?: (() => void) | undefined;
  readonly onCollapse?: (() => void) | undefined;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const timeZone = useTimeZone();
  const home = useAtHome();
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string>();
  const [archived, setArchived] = useState(false);
  const filters = useRef<TaskListFilters>({});
  useEffect(() => {
    try {
      filters.current = { ...sessionFilters(search), archived: archived ? "only" : "no" };
      setError(undefined);
    } catch (failure) {
      setError(errorMessage(failure));
      return;
    }
    void store.loadSessions(filters.current);
  }, [search, archived, store]);
  const directory = state.directory;
  // Said once, before the directory first answers: an empty list's later refreshes (every few seconds) stay quiet.
  const answered = useRef(false);
  if (directory !== undefined && !directory.loading) answered.current = true;
  const rows = directoryRows(state, workspaceId, principal);
  // What is said in the chat on screen is read as it comes; once each, so that it can be marked unread while it is open.
  const read = useRef<string>(undefined);
  useEffect(() => {
    const row = rows.find((row) => row.taskId === selected);
    if (row === undefined) return;
    const said = `${row.taskId}|${row.updatedAt}`;
    if (row.unread !== true || read.current === said) return;
    read.current = said;
    void store.mark([row], { read: true, upTo: row.updatedAt });
  }, [rows, selected]);
  // What needs the reader is listed though it is archived.
  const visible = rows
    .filter((row) => (archived ? row.archived === true : row.archived !== true || row.needs.length > 0))
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true));
  const layout = directoryLayout(visible, homeChat, timeZone, principal);
  // Home has no task until its first message: listed anyway, so a reader who began with + can reach it.
  const homePlaceholder =
    homeChat &&
    onHome !== undefined &&
    directory !== undefined &&
    !(directory.loading && directory.rows.length === 0) &&
    !archived &&
    search.trim() === "" &&
    !layout.sections.some((section) => section.kind === "home");
  // A search's result is said once typing settles: how many chats it found, or none.
  const [found, setFound] = useState<string>();
  const searching = search.trim() !== "" && directory?.loading !== true;
  const count = visible.length;
  useEffect(() => {
    if (!searching) {
      setFound(undefined);
      return undefined;
    }
    const timer = setTimeout(() => setFound(count === 0 ? t("sessions.noMatch") : t("sessions.found", { count })), SEARCH_SAID_AFTER_MS);
    return () => clearTimeout(timer);
  }, [searching, count, search]);
  useAnnounce(found);
  const save = async (row: TaskListRow, change: SidebarChange): Promise<void> =>
    setError((await store.mark([row], change)) ? undefined : t("sessions.notSaved"));
  /** One chat's row, and the side chats opened from it beneath it. */
  const item = (row: TaskListRow, side = false): ReactNode => (
    <Fragment key={row.taskId}>
      <div className={`session-item${side ? " side-chat" : ""}${selected === row.taskId ? " current" : ""}`}>
        <Button
          variant="bare"
          className={`session${selected === row.taskId ? " current" : ""}`}
          aria-current={selected === row.taskId ? "true" : undefined}
          onClick={() => {
            void store
              .openTask(row.taskId)
              .then(() => onSelect(row.taskId))
              .catch((failure: unknown) => setError(errorMessage(failure)));
          }}
        >
          <span className="session-title truncate" title={rowTitle(row)}>
            {rowTitle(row)}
          </span>
          <span className="session-meta">
            <span className={`badge badge-plain status-${row.needs.length > 0 ? "input-required" : row.status}`}>
              {row.needs.length > 0
                ? TASK_STATUS_LABELS["input-required"]
                : row.waitsFor !== undefined
                  ? t("share.needs", { name: nameAtHome(home, row.waitsFor) })
                  : TASK_STATUS_LABELS[row.status]}
            </span>
            {home === undefined || !isShared(row) ? null : <PeopleInitials row={row} home={home} />}
            {row.chatKind === "home" && !isHousehold(row.principalId) ? <OnlyYou /> : null}
            <ChatMarks row={row} />
            {row.unread === true ? <span className="unread-dot" role="img" aria-label={t("sessions.unread")} /> : null}
          </span>
        </Button>
        <div className="actions session-actions">
          <IconButton
            icon={row.pinned === true ? "unpin" : "pin"}
            size="sm"
            className="button-xs"
            label={row.pinned === true ? t("sessions.unpin") : t("sessions.pin")}
            onClick={() => void save(row, { pinned: row.pinned !== true })}
            aria-pressed={row.pinned === true}
            aria-label={t(row.pinned === true ? "sessions.unpinLabel" : "sessions.pinLabel", { title: rowTitle(row) })}
          />
          <IconButton
            icon={row.archived === true ? "unarchive" : "archive"}
            size="sm"
            className="button-xs"
            label={row.archived === true ? t("sessions.unarchive") : t("sessions.archive")}
            aria-label={t(row.archived === true ? "sessions.unarchiveLabel" : "sessions.archiveLabel", {
              title: rowTitle(row),
            })}
            onClick={() => void save(row, { archived: row.archived !== true })}
          />
          {onDelete === undefined || !isDeletable(row, principal ?? MAIN_ADMIN) ? null : (
            <IconButton
              icon="trash"
              size="sm"
              className="button-xs"
              label={t("sessions.delete.action")}
              aria-label={t("sessions.delete.label", { title: rowTitle(row) })}
              onClick={() => onDelete(row)}
            />
          )}
        </div>
      </div>
      {(layout.sides.get(row.taskId) ?? []).map((child) => item(child, true))}
    </Fragment>
  );
  return (
    <SidebarFrame onNew={onNew} newLabel={newLabel} onNewOwn={onNewOwn} onNewPrivate={onNewPrivate} onCollapse={onCollapse}>
      <p className="scope meta-sm">{withParts(t("sessions.workspace"), { id: <code>{workspaceId}</code> })}</p>
      <div className="sidebar-tools">
        <label className="field">
          <span>{t("sessions.search.label")}</span>
          <input
            id="session-search"
            type="search"
            value={search}
            placeholder={t("sessions.search.placeholder")}
            aria-describedby="session-search-hint"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        {/* Shown while the box has focus or words: the syntax is help for typing, not a fixture of the list. */}
        <p id="session-search-hint" className="search-hint meta-sm muted">
          {t("sessions.search.hint", { example: "status:failed, origin:schedule" })}
        </p>
      </div>
      {error || directory?.error ? (
        <Failure alert={false}>{error ?? (directory?.error === undefined ? undefined : spoken(directory.error, t))}</Failure>
      ) : null}
      {/* Only the first load says so: the background refresh keeps the rows it
        has on screen, so the list does not jump every few seconds. */}
      {directory?.loading && directory.rows.length === 0 ? (
        <Pending label={t("sessions.loading")} className="notice" status={!answered.current} />
      ) : null}
      {/* Only an answer that came back says the list is empty: not before the first, nor beside a refusal, nor
        above the Home row listed below it. */}
      {directory !== undefined &&
      !directory.loading &&
      error === undefined &&
      directory.error === undefined &&
      visible.length === 0 &&
      !(homePlaceholder && rows.length === 0) ? (
        <p className="muted">
          {search.trim() !== ""
            ? t("sessions.noMatch")
            : archived
              ? t("sessions.noArchived")
              : directory.allArchived === true || rows.length > 0
                ? t("sessions.allArchived")
                : t("sessions.noChats")}
        </p>
      ) : null}
      {homePlaceholder ? (
        <section className="group home-group">
          <h3>{t("sessions.group.home")}</h3>
          <div className="session-item">
            <Button variant="bare" className="session" onClick={onHome}>
              <span className="session-title truncate">{t("sessions.group.home")}</span>
              <span className="session-meta muted">
                {t("sessions.noMessages")}
                <OnlyYou />
              </span>
            </Button>
          </div>
        </section>
      ) : null}
      {layout.sections.map((section) =>
        section.kind === "pinned" ? (
          // With `chat.home` off, the reader's Home is an ordinary chat pinned on top: no heading of its own.
          <section key={section.label} className="group pinned-group" aria-label={groupHeading(section.label)}>
            {section.rows.map((row) => item(row))}
          </section>
        ) : (
          <section key={section.label} className={section.kind === "home" ? "group home-group" : "group"}>
            <h3>{groupHeading(section.label)}</h3>
            {section.rows.map((row) => item(row))}
          </section>
        ),
      )}
      {directory?.nextCursor ? (
        <Button size="sm" className="sessions-more" onClick={() => void store.loadSessions(filters.current, true)}>
          {t("sessions.loadOlder")}
        </Button>
      ) : null}
      {directory?.needsTruncated ? <p>{t("sessions.needsTruncated")}</p> : null}
      {/* Below the list, so Home stays first; one fixed name, whether the archive is shown is its pressed state. */}
      <Button variant="ghost" size="sm" className="archived-toggle" aria-pressed={archived} onClick={() => setArchived((value) => !value)}>
        {t("sessions.archived")}
      </Button>
    </SidebarFrame>
  );
}

/** On Home, while others at home sign in too: nobody else sees it, and it is never shared. */
function OnlyYou() {
  const t = useT();
  const home = useAtHome();
  return home === undefined || home.others.length === 0 ? null : (
    <span className="session-mark">
      <Icon name="lock" size="sm" />
      {t("share.onlyYou")}
    </span>
  );
}

/** What a chat keeps of its own: its instructions, and how many notes. */
function ChatMarks({ row }: { readonly row: TaskListRow }) {
  const t = useT();
  // The chat app a chat came from (Telegram, Slack…), by its descriptor's label: none for the front ends,
  // a routine or a reminder, whose kinds name no installed channel.
  const channel = useChannelNames().label(row.channel?.kind ?? "");
  if (row.chatInstructions !== true && row.chatNotes === undefined && row.conversationHome === undefined && channel === undefined)
    return null;
  const kind = row.conversationHome === undefined ? undefined : row.conversationHome.kind === "group" ? "group" : "direct";
  const home = kind === undefined ? undefined : t(kind === "group" ? "sessions.mark.group" : "sessions.mark.dm");
  return (
    <span className="session-marks">
      {/* The channel, and for a conversation's Home its kind, by the conversation's ids: "Telegram DM". */}
      {channel === undefined && home === undefined ? null : (
        <span
          className="session-mark"
          title={
            kind === undefined
              ? t("sessions.mark.from", { channel: channel ?? "" })
              : channel === undefined
                ? t(kind === "group" ? "sessions.mark.groupHome" : "sessions.mark.directHome")
                : t(kind === "group" ? "sessions.mark.channelGroupHome" : "sessions.mark.channelDirectHome", { channel: channel ?? "" })
          }
        >
          {[channel, home].filter((part) => part !== undefined).join(" ")}
        </span>
      )}
      {row.chatInstructions === true ? (
        <span className="session-mark" role="img" aria-label={t("sessions.mark.instructionsLabel")} title={t("sessions.mark.instructions")}>
          <Icon name="instructions" size="sm" />
        </span>
      ) : null}
      {row.chatNotes === undefined ? null : (
        <span
          className="session-mark"
          role="img"
          aria-label={t("sessions.mark.notes", { count: row.chatNotes })}
          title={t("sessions.mark.notes", { count: row.chatNotes })}
        >
          <Icon name="center-memory" size="sm" />
          {row.chatNotes}
        </span>
      )}
    </span>
  );
}

/** How long typing in the search rests before what it found is said. */
const SEARCH_SAID_AFTER_MS = 500;

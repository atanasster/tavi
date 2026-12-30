import type { TaskListFilters } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { useEffect, useState } from "react";

import { useSearchQuery } from "../../hooks/page.js";
import { MINUTE_TICK_MS, useNow } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { Failure, FilterChip, LoadMore, PageHead, Pending, SearchField } from "../../ui/Parts.js";
import type { CanvasState, CanvasStore } from "../chat/store/types.js";
import { useAtHome } from "../shell/AtHome.js";
import type { ChatsView } from "../shell/route.js";
import { usePerson, useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { directoryRows } from "../shell/shell.js";
import { sessionFilters } from "./sessions.js";
import { deviceItems, devicesNamed, type Listed } from "./sidebar-layout.js";
import type { RowActions, RowFrame } from "./SidebarRow.js";
import { CHATS_TITLES, Rooms, Rows } from "./SidebarSection.js";
import { useChatPages } from "./use-chat-pages.js";
import type { RowDeeds } from "./use-row-deeds.js";

/** What a page of the list asks the owner for: a section's chats, the archive, or what was said to devices, the earlier chats too. */
function filtersOf(view: ChatsView, archived: boolean): TaskListFilters {
  if (view === "archived") return { archived: "only", onePerPlace: true };
  if (view === "devices") return { section: "devices", archived: "any" };
  return { section: view, archived: archived ? "only" : "no", onePerPlace: true };
}

/** One section of the sidebar whole, or everything archived: with a search of its own, and older chats a page at a time. */
export function ChatsPage({
  view,
  state,
  store,
  onOpenChat,
  onOpenDevice,
  deeds,
  deleted,
}: {
  readonly view: ChatsView;
  readonly state: CanvasState;
  readonly store: CanvasStore;
  readonly onOpenChat: (taskId: string) => void;
  readonly onOpenDevice: (deviceId: string) => void;
  readonly deeds: RowDeeds;
  /** The chat last deleted from here: it is off the page at once. */
  readonly deleted: string | undefined;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const context = { now: useNow(MINUTE_TICK_MS), timeZone: useTimeZone(), home: useAtHome() };
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string>();
  const query = useSearchQuery(search);
  let filters = filtersOf(view, archived);
  let refused: string | undefined;
  try {
    filters = { ...filters, ...sessionFilters(query) };
  } catch (failure) {
    refused = errorMessage(failure);
  }
  const sidebar = state.directory?.sidebar;
  const list = useChatPages(filters, sidebar);
  useEffect(() => {
    if (deleted !== undefined) list.without(deleted);
  }, [deleted]);
  const rows = directoryRows(state, workspaceId, usePerson());
  const devices =
    sidebar === undefined || (view !== "devices" && view !== "archived")
      ? []
      : devicesNamed(deviceItems(sidebar, rows), query).filter(({ device }) => view === "devices" || device.archived === true);
  const isShownArchived = view === "archived" || archived;
  // The chat that a device listed above speaks in now is that device's row.
  const above = new Set((view === "devices" ? (sidebar?.devices ?? []) : devices.map(({ device }) => device)).map(({ id }) => id));
  // A mark set here takes its row off this page as it takes it off the list.
  const chats = (list.rows ?? []).filter(
    (row) =>
      !(row.place?.kind === "device" && above.has(row.place.id)) &&
      (view === "devices" || (row.archived === true) === isShownArchived || row.needs.length > 0),
  );
  const items = chats.map((row): Listed => ({ kind: "chat", key: row.taskId, row, sides: [] }));
  const actions: RowActions = {
    openChat: (taskId) =>
      void store.openTask(taskId).then(
        () => onOpenChat(taskId),
        (failure: unknown) => setError(errorMessage(failure)),
      ),
    openDevice: onOpenDevice,
    mark: (places, change) => {
      list.marked(places, change);
      void store.mark(places, change).then((saved) => setError(saved ? undefined : t("sessions.notSaved")));
    },
    deeds,
  };
  const frame: RowFrame = { actions, onScreen: {}, context };
  const wrong = error ?? refused ?? list.error;
  return (
    <section className="chats-page" aria-labelledby="chats-title">
      <PageHead className="center-head" id="chats-title" title={t(CHATS_TITLES[view])} />
      <div className="chats-page-tools">
        <SearchField
          value={search}
          placeholder={t("sessions.search.placeholder")}
          label={t("sessions.search.label")}
          onChange={setSearch}
        />
        {view === "archived" || view === "devices" ? null : (
          <FilterChip pressed={archived} onPick={() => setArchived((only) => !only)}>
            {t("sessions.archived")}
          </FilterChip>
        )}
      </div>
      {wrong === undefined ? null : <Failure alert={false}>{wrong}</Failure>}
      {devices.length === 0 ? null : view === "devices" && sidebar?.layout.byRoom !== false ? (
        <Rooms items={devices} frame={frame} />
      ) : (
        <Rows items={devices} frame={frame} />
      )}
      {view === "devices" && items.length > 0 ? <h2 className="chats-page-part">{t("sessions.earlierWithDevices")}</h2> : null}
      {items.length === 0 ? null : <Rows items={items} frame={frame} />}
      {list.rows === undefined ? (
        wrong === undefined ? (
          <Pending label={t("sessions.loading")} />
        ) : null
      ) : devices.length + items.length === 0 ? (
        <p className="muted">
          {t(
            query !== ""
              ? "sessions.noMatch"
              : view === "devices"
                ? "sessions.noDevices"
                : isShownArchived
                  ? "sessions.noArchived"
                  : "sessions.noChats",
          )}
        </p>
      ) : null}
      {list.more === undefined ? null : <LoadMore busy={list.busy} onLoad={list.more} label={t("sessions.loadOlder")} />}
    </section>
  );
}

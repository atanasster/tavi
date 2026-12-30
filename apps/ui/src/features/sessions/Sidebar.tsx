import type { SidebarLayout, SidebarSection as Section, TaskListFilters, TaskListRow } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { Suspense, useEffect, useMemo, useState } from "react";

import { usePhone, useSearchQuery } from "../../hooks/page.js";
import { useAnnounce } from "../../hooks/use-announce.js";
import { MINUTE_TICK_MS, useNow } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { Menu } from "../../ui/Menu.js";
import { Failure, FilterChip, Pending } from "../../ui/Parts.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import { withParts } from "../../ui/with-parts.js";
import { isShared, othersIn } from "../chat/shared-chat.js";
import { spoken } from "../chat/store/said.js";
import type { CanvasState, CanvasStore } from "../chat/store/types.js";
import { useAtHome, type AtHome } from "../shell/AtHome.js";
import type { NewChats } from "../shell/NewMenu.js";
import type { ChatsView } from "../shell/route.js";
import { directoryRows } from "../shell/shell.js";
import { SidebarFrame } from "../shell/SidebarFrame.js";
import { usePerson, useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { sessionFilters } from "./sessions.js";
import { deviceItems, devicesNamed, sidebarView, withFold, withRoomFold, type Listed } from "./sidebar-layout.js";
import { RowWords, type OnScreen, type RowActions, type RowFrame } from "./SidebarRow.js";
import { Rows, SECTION_NAMES, SidebarSection } from "./SidebarSection.js";
import { useChatPages } from "./use-chat-pages.js";
import type { RowDeeds } from "./use-row-deeds.js";

/** Its own chunk: opened now and then. */
const arrangeList = lazyModule(() => import("./ArrangeList.js").then((module) => module.ArrangeList));

/** How long typing in the search rests before what it found is said. */
const SEARCH_SAID_AFTER_MS = 500;
/** How many grey rows stand where the list will be, the first time it is read. */
const GREY_ROWS = ["a", "b", "c", "d", "e", "f"];
/** The sections that one is picked from on a phone, where all of them one under another are a long way down. */
const CHIPS: readonly Section[] = ["mine", "people", "shared", "devices"];

/**
 * The person's chats and devices: Home and what they pinned, then their own chats, people, shared chats, devices and what
 * runs by itself, each with its first rows and the way to the rest. Above them a search over everything.
 */
export function Sidebar({
  state,
  store,
  homeChat = false,
  onScreen,
  onOpenChat,
  onOpenDevice,
  onChats,
  deeds,
  begin,
  onHome,
  onCollapse,
  covered,
}: {
  readonly state: CanvasState;
  readonly store: CanvasStore;
  /** `chat.home` is on: Home is listed before its first message too. */
  readonly homeChat?: boolean;
  readonly onScreen: OnScreen;
  readonly onOpenChat: (taskId: string) => void;
  readonly onOpenDevice: (deviceId: string) => void;
  /** Opens a whole section, or the archive, on a page of its own. */
  readonly onChats: (view: ChatsView) => void;
  readonly deeds: RowDeeds;
  readonly begin?: NewChats | undefined;
  /** Home before its first message, which has no chat to list yet. */
  readonly onHome?: (() => void) | undefined;
  readonly onCollapse?: (() => void) | undefined;
  /** Something has the page over it: it is out of reach. */
  readonly covered?: boolean | undefined;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const me = usePerson();
  const context = { now: useNow(MINUTE_TICK_MS), timeZone: useTimeZone(), home: useAtHome() };
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string>();
  const [onlyNeeds, setOnlyNeeds] = useState(false);
  /** The one section looked at, on a phone; each visit begins with all of them. */
  const [picked, setPicked] = useState<Section>();
  const phone = usePhone();
  const [arranging, setArranging] = useState(false);
  const { directory } = state;
  const sidebar = directory?.sidebar;
  const unread = directory === undefined;
  useEffect(() => {
    if (unread) void store.loadSessions();
  }, [store, unread]);
  const rows = directoryRows(state, workspaceId, me);
  const view =
    sidebar === undefined ? undefined : sidebarView(sidebar, rows, { onlyNeeds, only: phone && !onlyNeeds ? picked : undefined });
  const only = view?.only;
  const chips = phone && !onlyNeeds ? CHIPS.filter((section) => view?.filled.includes(section)) : [];
  // The last one was answered: the filter would show nothing, and there would be no strip to take it off with.
  const needs = view?.needs ?? 0;
  useEffect(() => {
    if (needs === 0) setOnlyNeeds(false);
  }, [needs]);

  const keep = (saved: boolean): void => setError(saved ? undefined : t("sessions.notSaved"));
  const arrange = (layout: SidebarLayout): void => void store.arrange(layout).then(keep);
  const actions: RowActions = {
    openChat: (taskId) =>
      void store.openTask(taskId).then(
        () => onOpenChat(taskId),
        (failure: unknown) => setError(errorMessage(failure)),
      ),
    openDevice: onOpenDevice,
    mark: async (places, change) => {
      const saved = await store.mark(places, change);
      keep(saved === places.length);
      return saved;
    },
    deeds,
  };
  const frame: RowFrame = { actions, onScreen, context };
  const searching = search.trim() !== "";
  // Home has no chat until its first message: listed anyway, so a reader who began with New can reach it.
  const homeToBegin =
    homeChat && onHome !== undefined && sidebar !== undefined && sidebar.home === undefined && !onlyNeeds && only === undefined;
  const stale = directory?.error !== undefined || state.connection !== "ready";

  return (
    <SidebarFrame begin={begin} onCollapse={onCollapse} covered={covered}>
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
        <Menu
          label={t("sessions.view.label")}
          className="button-xs"
          items={[
            ...(sidebar === undefined ? [] : [{ label: t("sessions.view.arrange"), onSelect: () => setArranging(true) }]),
            { label: t("sessions.view.devices"), onSelect: () => onChats("devices") },
            { label: t("sessions.view.archived"), onSelect: () => onChats("archived") },
          ]}
        >
          <Icon name="sliders" size="sm" />
        </Menu>
        {/* Shown while the box has focus or words: the syntax is help for typing, not a fixture of the list. */}
        <p id="session-search-hint" className="search-hint meta-sm muted">
          {t("sessions.search.hint", { example: "status:failed, origin:schedule" })}
        </p>
      </div>
      {error || directory?.error ? (
        <Failure alert={false}>{error ?? (directory?.error === undefined ? undefined : spoken(directory.error, t))}</Failure>
      ) : null}
      {stale && sidebar !== undefined ? <p className="meta-sm muted">{t("sessions.stale")}</p> : null}
      {searching ? (
        <Found search={search} rows={rows} state={state} frame={frame} />
      ) : view === undefined ? (
        directory?.error === undefined ? (
          <>
            <Pending label={t("sessions.loading")} className="visually-hidden" />
            <div aria-hidden="true">
              {GREY_ROWS.map((row) => (
                <div key={row} className="session-grey" />
              ))}
            </div>
          </>
        ) : null
      ) : (
        <>
          {sidebar?.resorted === true && sidebar.layout.told !== true ? (
            <div className="sidebar-told">
              <p>{t("sessions.told")}</p>
              <Button
                size="sm"
                onClick={({ currentTarget }) => {
                  // It goes with the note: the keyboard goes on from the first row.
                  currentTarget.closest(".sidebar")?.querySelector<HTMLElement>(".session")?.focus();
                  arrange({ ...sidebar.layout, told: true });
                }}
              >
                {t("sessions.told.close")}
              </Button>
            </div>
          ) : null}
          {chips.length < 2 && only === undefined ? null : (
            <div className="session-chips" role="group" aria-label={t("sessions.only.label")}>
              <FilterChip pressed={only === undefined} onPick={() => setPicked(undefined)}>
                {t("sessions.only.all")}
              </FilterChip>
              {chips.map((section) => (
                <FilterChip key={section} pressed={only === section} onPick={() => setPicked(section)}>
                  {t(section === "mine" ? "sessions.only.mine" : SECTION_NAMES[section])}
                </FilterChip>
              ))}
            </div>
          )}
          {needs === 0 ? null : (
            <Button variant="bare" className="needs-strip" aria-pressed={onlyNeeds} onClick={() => setOnlyNeeds((only) => !only)}>
              <span>{t("sessions.needs", { count: needs })}</span>
              <span className="needs-strip-act">{t(onlyNeeds ? "sessions.needs.showAll" : "sessions.needs.show")}</span>
            </Button>
          )}
          {homeToBegin ? (
            <ul className="session-list">
              <li className="session-item">
                <Button variant="bare" className="session" onClick={onHome}>
                  <span className="session-icon session-icon-home">
                    <Icon name="house" size="sm" />
                  </span>
                  <RowWords title={<span className="session-title truncate">{t("shell.session.home")}</span>}>
                    <span className="session-note">{t("sessions.noMessages")}</span>
                  </RowWords>
                </Button>
              </li>
            </ul>
          ) : null}
          {view.home === undefined ? null : <Rows items={[view.home]} frame={frame} />}
          {view.pinned.length === 0 ? null : (
            <section className="group">
              <h3 id="sidebar-pinned">{t("sessions.section.pinned")}</h3>
              <Rows items={view.pinned} frame={frame} labelledBy="sidebar-pinned" />
            </section>
          )}
          {view.sections.map((one) => (
            <SidebarSection
              key={one.section}
              view={one}
              frame={frame}
              onFold={
                onlyNeeds || only !== undefined || sidebar === undefined ? undefined : () => arrange(withFold(sidebar.layout, one.section))
              }
              onFoldRoom={(room) =>
                sidebar === undefined
                  ? undefined
                  : arrange(
                      withRoomFold(
                        sidebar.layout,
                        room,
                        sidebar.devices.map((device) => device.room),
                      ),
                    )
              }
              onAll={() => onChats(one.section)}
            />
          ))}
          {!homeToBegin && view.home === undefined && view.pinned.length === 0 && view.sections.length === 0 ? (
            <p className="muted">{t((sidebar?.archived ?? 0) > 0 ? "sessions.allArchived" : "sessions.noChats")}</p>
          ) : null}
        </>
      )}
      {arranging && sidebar !== undefined ? (
        <ViewBoundary resetKey="arrange-list" what="panel" onRetry={arrangeList.retry}>
          <Suspense fallback={null}>
            <arrangeList.Route layout={sidebar.layout} onChange={arrange} onClose={() => setArranging(false)} />
          </Suspense>
        </ViewBoundary>
      ) : null}
    </SidebarFrame>
  );
}

/** What a search finds: devices by name and room, chats shared with somebody of that name, then every chat the owner finds, a page at a time. */
function Found({
  search,
  rows,
  state,
  frame,
}: {
  readonly search: string;
  readonly rows: readonly TaskListRow[];
  readonly state: CanvasState;
  readonly frame: RowFrame;
}) {
  const t = useT();
  const query = useSearchQuery(search);
  const { filters, refused } = useMemo((): { readonly filters?: TaskListFilters; readonly refused?: string } => {
    if (query === "") return {};
    try {
      return { filters: { ...sessionFilters(query), archived: "any", onePerPlace: true } };
    } catch (failure) {
      return { refused: errorMessage(failure) };
    }
  }, [query]);
  const { directory } = state;
  const found = useChatPages(filters, directory?.sidebar);
  const words = filters?.query;
  // A state or an origin is a chat's alone.
  const onlyWords = words !== undefined && filters?.status === undefined && filters?.origin === undefined;
  const devices = onlyWords && directory?.sidebar !== undefined ? devicesNamed(deviceItems(directory.sidebar, rows), words) : [];
  const spokenIn = new Set(devices.flatMap(({ row }) => (row === undefined ? [] : [row.taskId])));
  const withPeople = onlyWords ? sharedWith(words, rows, frame) : [];
  const named = new Set([...spokenIn, ...withPeople.map((row) => row.taskId)]);
  const items: readonly Listed[] = [
    ...devices,
    ...[...withPeople, ...(found.rows ?? []).filter((row) => !named.has(row.taskId))].map(
      (row): Listed => ({ kind: "chat", key: row.taskId, row, sides: [] }),
    ),
  ];
  const settled = query === search.trim() && found.rows !== undefined;
  const count = items.length;
  // Said once typing settles: how many it found, or none.
  const [said, setSaid] = useState<string>();
  useEffect(() => {
    if (!settled) {
      setSaid(undefined);
      return undefined;
    }
    const timer = setTimeout(() => setSaid(count === 0 ? t("sessions.noMatch") : t("sessions.found", { count })), SEARCH_SAID_AFTER_MS);
    return () => clearTimeout(timer);
  }, [settled, count, query]);
  useAnnounce(said);
  const wrong = refused ?? found.error;
  const mark: RowActions["mark"] = (places, change) => found.marked(places, change, frame.actions.mark(places, change));
  return (
    <>
      {wrong === undefined ? null : <Failure alert={false}>{wrong}</Failure>}
      {count === 0 ? (
        settled && wrong === undefined ? (
          <p className="muted">{t("sessions.noMatch")}</p>
        ) : null
      ) : (
        <Rows items={items} frame={{ ...frame, actions: { ...frame.actions, mark } }} />
      )}
      {found.more === undefined ? null : (
        <Button size="sm" className="sessions-older" disabled={found.busy} onClick={found.more}>
          {t("sessions.loadOlder")}
        </Button>
      )}
    </>
  );
}

/** The listed chats that somebody at home by the name of `words` is in. */
function sharedWith(words: string, rows: readonly TaskListRow[], { context }: RowFrame): readonly TaskListRow[] {
  const { home } = context;
  if (home === undefined) return [];
  const wanted = words.toLocaleLowerCase();
  const isNamed = (principal: string, at: AtHome): boolean => at.nameOf(principal).toLocaleLowerCase().includes(wanted);
  return rows.filter((row) => isShared(row) && othersIn(row, home.me).some((principal) => isNamed(principal, home)));
}

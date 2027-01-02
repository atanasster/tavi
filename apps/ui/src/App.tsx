import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { TaviClient } from "@tavi/client/browser";
import { isPlumbingOrigin, ONBOARDING_WHO_STEP_ID, type ArtifactListRow, type TaskListRow } from "@tavi/contracts";

import { useResetOnChange } from "./hooks/use-reset-on-change.js";
import { readThumbnail } from "./features/center/browser-api.js";
import { useCenterFeed } from "./features/center/feed.js";
import { rowTitle, waitingCount } from "./features/center/model.js";
import { useFreshReminders, useReminderNotifications, useUnseenReminders } from "./features/center/ReminderNotifications.js";
import { CHAT_CONTEXT_FEATURE, loadArchive, renameChat, requestFreshContext } from "./features/chat-panel/api.js";
import { useChatSummary } from "./features/chat-panel/badges.js";
import { CHAT_PANEL_BOUNDS, loadChatPanel } from "./features/chat-panel/ChatPanel.js";
import { downloadFolderFile, readShownFile } from "./features/chat-panel/folder-api.js";
import { turnVersion } from "./features/chat-panel/load.js";
import { isChatPanelTab, type ChatPanelTab, type SetupSection } from "./features/chat-panel/tabs.js";
import { useInstructionsChanged } from "./features/chat-panel/use-instructions-changed.js";
import { uploadFile, type UploadAttachment } from "./features/chat/attachments.js";
import { BLANK_CHAT, isSetUp, isTooLong, sentWith, type NewChat } from "./features/chat/new-chat.js";
import type { CanvasStore } from "./features/chat/store/types.js";
import { useChatModel } from "./features/chat/use-chat-model.js";
import { useHomeChat, useOpenHome } from "./features/chat/use-home-chat.js";
import { DeleteChat } from "./features/sessions/DeleteChat.js";
import { CHATS_TITLES } from "./features/sessions/SidebarSection.js";
import { RowOverlays } from "./features/sessions/RowOverlays.js";
import { useChatDeletion } from "./features/sessions/use-chat-deletion.js";
import type { DeviceViewed } from "./features/device/DeviceViews.js";
import { useRowDeeds } from "./features/sessions/use-row-deeds.js";
import { useScrollToBrowserTool } from "./features/chat/use-scroll-to-browser-tool.js";
import { NEED_TOAST_ID, useFaviconDot, useNeedNotifications } from "./features/needs/NeedNotify.js";
import { usePluginSlots } from "./features/plugin-host/use-plugin-slots.js";
import { pageOffers, useAccount, type AccountActions } from "./features/shell/account.js";
import { AccountMenu } from "./features/shell/AccountMenu.js";
import { AppProviders } from "./features/shell/AppProviders.js";
import { ChatMain, type SentExtra } from "./features/shell/ChatMain.js";
import { ChatPanelView } from "./features/shell/ChatPanelView.js";
import { PageRoute, retryPageRoutes } from "./features/shell/PageRoute.js";
import { BROWSE_FEATURE, FOLDER_FEATURE } from "./features/chat-panel/folder-api.js";
import { chatReachOf, isDeletable, isOwnChat, listedChat, isShared } from "./features/chat/shared-chat.js";
import { nameAtHome, useAtHomeValue } from "./features/shell/AtHome.js";
import { Bar } from "./features/shell/Bar.js";
import { MAIN_ADMIN } from "./features/shell/Workspace.js";
import type { NewChats } from "./features/shell/NewMenu.js";
import {
  CENTER_SECTIONS,
  NO_SCHEDULE_PAGE,
  ROUTES,
  SETTINGS_VIEWS,
  settingsPage,
  settingsSubLabel,
  settingsViewFor,
  tabOf,
  usePageRoute,
  type Navigate,
  type PageNavigation,
} from "./features/shell/route.js";
import { shellState } from "./features/shell/shell.js";
import { useAddressedTask } from "./features/shell/use-addressed-task.js";
import { useChatNavigation } from "./features/shell/use-chat-navigation.js";
import type { OpenSettings } from "./features/settings/SettingsLink.js";
import { useAsking } from "./features/shell/use-asking.js";
import { useOwnerFeatures } from "./features/shell/use-owner-features.js";
import { uncovered, usePanelLayout, type PanelPlace } from "./features/shell/use-panel-layout.js";
import { useTabTitle } from "./features/shell/use-tab-title.js";
import { ShellOverlays } from "./features/shell/ShellOverlays.js";
import { ShellSidebar } from "./features/shell/ShellSidebar.js";
import { usePhoneFold } from "./features/shell/use-phone-fold.js";
import { useChatReads } from "./features/shell/use-chat-reads.js";
import { useMarkedRead } from "./features/shell/use-marked-read.js";
import { useSessionsRefresh } from "./features/shell/use-sessions-refresh.js";
import { useConnectCards } from "./features/shell/use-connect-cards.js";
import { useShellAnnouncer } from "./features/shell/use-shell-announcer.js";
import { useShellChords } from "./features/shell/use-shell-chords.js";
import { useTakeoverState } from "./features/takeover/use-takeover-state.js";
import { useFirstRunWelcome } from "./features/welcome/use-first-run-welcome.js";
import type { WorkerRoundDecide } from "./features/workers/WorkerNeeds.js";
import { WorkerTranscript } from "./features/workers/WorkerView.js";
import { isPhone, usePhone } from "./hooks/page.js";
import { loadWidth } from "./hooks/resizable.js";
import { usePoll } from "./hooks/use-poll.js";
import { setLocale, useLocale, useT } from "./lib/i18n.js";
import type { SettingsClient } from "./lib/ipc.js";
import { Failure } from "./ui/Parts.js";
import { lazyModule } from "./ui/lazy-module.js";
import { ViewBoundary } from "./ui/ViewBoundary.js";
import { randomId } from "./lib/random-id.js";

/** The chat list before it is first read. */
const NO_ROWS: readonly TaskListRow[] = [];
/** Its own chunk: opened now and then, from the account menu. */
const addDevice = lazyModule(() => import("./features/shell/AddDevice.js").then((module) => module.AddDevice));
/** So is this one, opened from New. */
const newPurposeChat = lazyModule(() => import("./features/chat/NewPurposeChat.js").then((module) => module.NewPurposeChat));

/**
 * The shell's primary routes and the views inside Settings. The
 * grammar, and the address bar it is read from, live in `route.ts`; these
 * names are re-exported here because every zone of the shell reads them from
 * the shell.
 */
export type { SettingsView } from "./features/shell/route.js";

/**
 * The canvas, live: sessions sidebar · transcript ·
 * collapsible inspector, over one snapshot of the store, with a footer strip
 * of what the owner's own timestamps can measure. The chat's runs go on while
 * Settings is open. Its route, its Settings view and the session it is reading
 * come from the address, so a refresh lands where the reader was.
 */
export function App({
  store,
  client,
  workspaceId,
  principal,
  navigation,
  account,
}: {
  readonly store: CanvasStore;
  readonly client: SettingsClient & Partial<Pick<TaviClient, "features" | "liveWatch" | "subscribe" | "state" | "onState">>;
  readonly workspaceId: string /** Who the page acts as; a decision in the Center is recorded under it, as the store's are. */;
  readonly principal?: string;
  readonly navigation?: PageNavigation;
  /** While people sign in to this Tavi: what the page does about who it is signed in as. */
  readonly account?: AccountActions | undefined;
}) {
  const t = useT();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  // The route, the settings view and the session named are the address bar's,
  // not the page's own memory: a refresh lands where the reader was.
  // On a phone the open sidebar has the whole page: it starts folded to its rail.
  const [sidebar, setSidebar] = useState(() => !isPhone());
  const sidebarNow = useRef(sidebar);
  sidebarNow.current = sidebar;
  const onBack = useRef<() => void>(undefined);
  const { page, navigate: turnTo } = usePageRoute(navigation, onBack);
  const route = page.route;
  const view = page.view;
  const selected = page.taskId;
  const [panel, setPanel] = useState<PanelPlace>(() =>
    page.panel === undefined
      ? loadChatPanel()
      : { open: true, tab: page.panel, ...(page.panelSection === undefined ? {} : { section: page.panelSection }) },
  );
  const [panelWidth, setPanelWidth] = useState(() => loadWidth(CHAT_PANEL_BOUNDS));
  /** To another page, for which what has the whole of a phone's goes: the open sidebar, a panel. `turnTo` goes there under it. */
  const navigate = useCallback<Navigate>(
    (next, options) => {
      if (options?.replace !== true && isPhone()) {
        setSidebar(false);
        setPanel(uncovered);
      }
      turnTo(next, options);
    },
    [turnTo],
  );
  // Back closes one of them, to what was under it.
  onBack.current = () => {
    if (!isPhone()) return;
    if (panel.open && panel.whole === true) setPanel(uncovered);
    else setSidebar(false);
  };
  // The Center's nav is a short strip of tabs on a phone, with no fold of its own: it stays.
  const phone = usePhone();
  usePhoneFold(phone, sidebar, setSidebar);
  const [sheet, setSheet] = useState(false);
  const { me, ...meRead } = useAccount(client, account !== undefined && state.connection === "ready");
  const { known, admin, primary } = pageOffers(account, me);
  const [signOutFailure, setSignOutFailure] = useState<string>();
  const signOut = async (): Promise<void> => {
    const outcome = await account?.signOut();
    setSignOutFailure(outcome?.ok === false ? outcome.message : undefined);
  };
  const [addingDevice, setAddingDevice] = useState(false);
  /** The browser tab shown large, over the page, instead of in the narrow panel. */
  const [browserExpanded, setBrowserExpanded] = useState(false);
  const [artifact, setArtifact] = useState<ArtifactListRow>();
  // Every view drawn again in a new language, its dates and counts included: the views are
  // remounted under a key, while the shell's own state (the store, the route) stays.
  const shown = useLocale();
  // `state` is a fresh object per publish, so the memo is exact: once per repaint. The shell's
  // words ("Untitled chat", "Home") are said in the page's language, so a switch redraws it too.
  const shell = useMemo(() => shellState(state, selected, workspaceId, principal), [state, selected, workspaceId, principal, shown]);
  const homeChat = useHomeChat(client, workspaceId, store);
  /**
   * A new chat, asked for and not yet started: the entries the page held
   * when the reader asked. The canvas shows nothing until the prompt that
   * starts it appears as an entry of its own, or the reader picks a chat.
   */
  const [draft, setDraft] = useState<ReadonlySet<string>>();
  const drafting = draft !== undefined && state.runs.every((run) => draft.has(run.id));
  const current = drafting ? undefined : shell.current;
  const routeError = useAddressedTask(page, store, navigate, state.takenOut, current?.taskId);
  /** Where the next prompt goes, as the store will send it: what the composer names. */
  const next = state.next ?? { kind: "new" as const };
  const toHome = next.kind === "home";
  /** The idea whose *Try it* or chip filled the empty chat's box: its first message links the chat to it. */
  const [seededIdea, setSeededIdea] = useState<string>();
  /** What a chat not started yet is given before its first message, in the panel or in *New chat with a purpose*. */
  const [newChat, setNewChat] = useState<NewChat>(BLANK_CHAT);
  const [askingPurpose, setAskingPurpose] = useState(false);
  const nav = useChatNavigation({
    store,
    runs: state.runs,
    route,
    view,
    current,
    homeChat,
    navigate,
    turnTo,
    setDraft,
    setPanel,
    setSeededIdea,
    onBegin: () => setNewChat(BLANK_CHAT),
  });
  const {
    newSession,
    newPrivateSession,
    newOwnSession,
    openHome,
    select,
    follow,
    openChat,
    worker,
    setWorker,
    toolTarget,
    setToolTarget,
    openSection,
  } = nav;
  /**
   * The chat on screen as the chat list reads it, for its memory switch in the panel's Setup and its private mark: a chat's own — a worker's
   * memory follows its chat, so it has none — and only once the list holds it, so the mode shown is never a guess.
   * A standalone run and plumbing — a heartbeat check, an idea's prepared step — have no mode, so they have no toggle.
   */
  const memoryRow =
    current?.taskId === undefined
      ? undefined
      : [listedChat(state, current.taskId)].find(
          (row) => row !== undefined && row.rootTaskId === undefined && row.chatKind !== "run" && !isPlumbingOrigin(row.origin),
        );
  /** The chat on screen as the chat list reads it, and the people it can be shared with. */
  const chatRow = listedChat(state, current?.taskId);
  const ownChat = isOwnChat(chatRow, principal ?? MAIN_ADMIN);
  /** Off a chat that is the reader's no more: to their own Home, or a chat of its own, never a side chat of the one they left. */
  const leaveChat = (taskId: string): void => {
    store.forget(taskId);
    const home = state.home ?? state.directory?.sidebar?.home;
    const listed = sidebarNow.current;
    if (!homeChat) newOwnSession();
    else if (home === undefined) openHome();
    else select(home);
    // Left or deleted from the list, on a phone too, the reader is still in the list.
    setSidebar(listed);
  };
  // A list on its own page stays, whichever of its chats is deleted: the rest of several ticked there are yet to go.
  const deletion = useChatDeletion(store, route === "chats" ? undefined : current?.taskId, leaveChat);
  const atHome = useAtHomeValue({
    client,
    me: me === undefined ? undefined : principal,
    shown: tabOf(route) === "chat",
    rows: state.directory?.rows ?? NO_ROWS,
    current: chatRow,
  });
  // A PDF fill's or render's page previews, read as the browser's thumbnails are.
  const readPreview = useCallback((artifactId: string) => readThumbnail(client, workspaceId, artifactId), [client, workspaceId]);
  const currentTaskId = current?.taskId;
  // A filled form, saved from its review panel: the chat on screen's folder.
  const downloadFilled = useCallback(
    async (path: string) =>
      currentTaskId === undefined
        ? t("app.shell.openChatToDownload")
        : await downloadFolderFile(client, workspaceId, currentTaskId, undefined, path),
    [client, workspaceId, currentTaskId, t],
  );
  // A clip a chat read aloud, played on its card or saved from it: the file at the path its result shows.
  const readClip = useCallback(
    async (path: string) =>
      currentTaskId === undefined
        ? { ok: false as const, message: t("app.shell.openChatToPlay") }
        : await readShownFile(client, workspaceId, currentTaskId, path),
    [client, workspaceId, currentTaskId, t],
  );
  // A chat's connect card: *Continue* is the person's message in the chat on screen.
  const uploadAttachment = useCallback(
    (file: UploadAttachment) => uploadFile(client, workspaceId, file, `up-${randomId()}`),
    [client, workspaceId],
  );
  const { features, centered, scheduleOnly, sections, section, offersReminders, offersIdeas, offersOnboarding } = useOwnerFeatures(
    client,
    state.connection,
    page.section,
    { admin, primary },
  );
  const unitsAsking = useAsking(
    client,
    known && admin && features.includes("hardware") && state.connection === "ready",
    route === "settings" && view === "hardware",
  );
  const feed = useCenterFeed(client, workspaceId, centered);
  const broken = admin ? (feed.summary?.apps?.length ?? 0) : 0;
  const settingsWaiting = useMemo(() => ({ hardware: unitsAsking, apps: broken }), [unitsAsking, broken]);
  const openSettings = useCallback<OpenSettings>(
    (...where) => navigate((current) => ({ ...current, ...settingsPage(...where) })),
    [navigate],
  );
  const openHomePage = useCallback(() => openSettings("hardware"), [openSettings]);
  // The workspace's language, as the owner names it with each summary: a change made in
  // Settings, the terminal or onboarding reaches the page with the next one.
  const locale = feed.summary?.locale;
  useEffect(() => {
    if (locale !== undefined) void setLocale(locale);
  }, [locale]);
  /** What moves the agent tree and a worker's view: the feed's task and decision changes; absent with no feed to follow. */
  const workerWatch =
    centered && feed.error === undefined
      ? (feed.revisions.task ?? 0) + (feed.revisions.question ?? 0) + (feed.revisions.approval ?? 0) + (feed.revisions.review ?? 0)
      : undefined;
  /** Schedule alone has no feed to say what changed: its lists are read again every 30 s (a tick, never bumped on entry, is its refetch key). */
  const [scheduleTick, setScheduleTick] = useState(0);
  usePoll(() => setScheduleTick((tick) => tick + 1), SCHEDULE_ONLY_REFRESH_MS, { enabled: scheduleOnly && route === "center" });
  const connectCards = useConnectCards({ client, workspaceId, store, currentTaskId, navigate, offersOnboarding });
  useFirstRunWelcome({ offersOnboarding, connection: state.connection, client, workspaceId, page, navigate });
  const unseen = useUnseenReminders(client, workspaceId, centered && offersReminders, feed.revisions.reminder ?? 0);
  useReminderNotifications(workspaceId, unseen.fires);
  const freshReminders = useFreshReminders(workspaceId, unseen.fires);
  useResetOnChange([current?.key], () => setArtifact(undefined));
  // The large browser view belongs to the tab it grew from: another chat, tab or page puts it back,
  // as the keyboard sheet does, which must not open under it.
  useResetOnChange([current?.key, panel.open, panel.tab, route, sheet], () => setBrowserExpanded(false));
  // Another chat may reach no others and have nobody else in it: Setup would name a section it does not have.
  useResetOnChange([current?.key], () =>
    setPanel((now) => (now.section === "reach" || now.section === "people" ? { ...now, section: undefined } : now)),
  );
  /** Opens the panel on a tab; Setup keeps the section it had open unless one is named. */
  const openPanel = (tab: ChatPanelTab, section?: SetupSection): void =>
    setPanel((now) => ({ ...now, open: true, tab, ...(section === undefined ? {} : { section }) }));
  /** An epoch divider's archive, shown opened in the chat panel's Files. */
  const openArchive = async (artifactId: string): Promise<void> => {
    if (current?.taskId === undefined) return;
    const row = await loadArchive(client, workspaceId, current.taskId, artifactId);
    if (row.ok) setArtifact(row.value);
    openPanel("files");
  };
  /** Fresh context: answers why it was not set, or nothing when it was. */
  const freshContext = async (taskId: string): Promise<string | undefined> => {
    const answer = await requestFreshContext(client, workspaceId, taskId);
    return answer.ok ? undefined : answer.message;
  };
  /** Whether the owner offers a chat's own instructions and notes. */
  const offersChatContext = features.includes(CHAT_CONTEXT_FEATURE);
  // In a chat somebody else shared they are theirs alone, as its name is.
  const chatEditable = offersChatContext && ownChat;
  const toAddDevice = (): void => navigate((now) => ({ ...now, ...settingsPage("hardware"), addDevice: (now.addDevice ?? 0) + 1 }));
  /** Where nobody signs in yet, that is said first: who will use Tavi here. */
  const toAddPerson = (): void =>
    navigate((now) =>
      account === undefined
        ? { ...now, route: "welcome", stepId: ONBOARDING_WHO_STEP_ID, welcomeAll: undefined }
        : { ...now, ...settingsPage("people"), addPerson: (now.addPerson ?? 0) + 1 },
    );
  const begin: NewChats = {
    own: newOwnSession,
    withPurpose: offersChatContext ? () => setAskingPurpose(true) : undefined,
    unremembered: newPrivateSession,
    side: route === "chat" && current?.taskId !== undefined ? newSession : undefined,
    device: admin && features.includes("hardware") ? toAddDevice : undefined,
  };
  /** Whether the owner offers the `skills` command: Memory & skills then lists the workspace's skills. */
  const offersSkills = features.includes("skills");
  /** What changes when a turn of the open chat ends or the workspace's memory changes: the open panel's tabs read again then. */
  const chatLive = current === undefined || route !== "chat" || !panel.open ? "" : `${turnVersion(current)}|${feed.revisions.memory ?? 0}`;
  const chatSummary = useChatSummary(
    client,
    workspaceId,
    current?.taskId,
    chatEditable,
    route === "chat" && panel.open,
    isChatPanelTab(panel.tab) ? panel.tab : "activity",
    chatLive,
  );
  const plugins = usePluginSlots({
    client,
    workspaceId,
    features,
    revisions: feed.revisions,
    current,
    route,
    panel,
    setPanel,
    runs: state.runs,
    sections,
    openSection,
    setToolTarget,
  });
  const { liveClient, centerBrowser, onboardingFrames, centerHeartbeat, openSession } = plugins;
  /** What the open chat's turn waits on the reader for: a question, or a hand in the browser. */
  const asking = current?.waitsFor === undefined ? current?.runs.at(-1)?.run.waiting : undefined;
  /** What the open chat's workers wait on the reader for, answered here. */
  const currentWorkers = current?.taskId === undefined ? undefined : state.workers?.[current.taskId];
  const decideWorker: WorkerRoundDecide = (round, decision) => {
    if (current?.taskId !== undefined) store.decideWorkerRound(current.taskId, round, decision);
  };
  const answerWorker = (waitId: string, text: string): void => {
    if (current?.taskId !== undefined) store.answerWorker(current.taskId, waitId, text);
  };
  useChatReads(store, current, state);
  useMarkedRead(store, state, route === "chat" ? current?.taskId : undefined);
  const { takeover, setTakeover, rereadTimer, takeoverActions, takeOverHere } = useTakeoverState({
    liveClient,
    workspaceId,
    current,
    asking,
    openSession,
    setPanel,
    handoffs: feed.summary?.counts.handoffs,
  });
  const chatTaskId = current?.taskId;
  const [isPurposeShown, setPurposeShown] = useState(false);
  const instructionsChanged = useInstructionsChanged(chatTaskId, chatSummary.revision, route, panel.open && isPurposeShown);
  /** After a change made in the panel: its badges and the session list's marks are read again. */
  const chatChanged = (): void => {
    chatSummary.refresh();
    void store.loadSessions();
  };
  /** Name the open chat, then read its name and the session list again; the answer is a refusal's message, or undefined. */
  const rename = async (title: string | null): Promise<string | undefined> => {
    if (current?.taskId === undefined) return undefined;
    const outcome = await renameChat(client, workspaceId, current.taskId, title);
    if (!outcome.ok) return outcome.message;
    chatChanged();
    return undefined;
  };
  /** Which view of a device was asked for last: its settings or its properties. */
  const [deviceViewed, setDeviceViewed] = useState<DeviceViewed>();
  const rows = useRowDeeds({
    client,
    workspaceId,
    store,
    nav,
    onRemove: deletion.ask,
    onLeft: (taskId) => {
      if (taskId === current?.taskId) leaveChat(taskId);
      else store.forget(taskId);
      void store.loadSessions();
    },
    onRenamed: chatChanged,
    onDevicePage: (id, part) => openSettings("hardware", part === undefined ? id : `${id}/${part}`),
    onDeviceView: setDeviceViewed,
  });
  // The idea goes with its words, and they live in the chat's composer: leaving the chat drops the box, so the idea too.
  useResetOnChange([route], () => {
    if (route !== "chat") setSeededIdea(undefined);
  });
  const submit = (prompt: string, sent?: SentExtra): boolean => {
    // Only a new chat carries them: a prompt to a chat already open continues it, and Home keeps its own.
    // One whose first message was refused is still to begin.
    const starts = current?.taskId === undefined && !toHome;
    const given = starts && offersChatContext;
    // Too long, the owner would refuse the whole run: say so where they are
    // written, and send nothing — the prompt stays in the box.
    if (given && isTooLong(newChat)) {
      openPanel("setup", "instructions");
      return false;
    }
    const model = starts ? newChatModel : undefined;
    // The idea that filled the box goes with the message that starts its chat, and only that one.
    const fromIdeaId = starts ? seededIdea : undefined;
    setSeededIdea(undefined);
    // A plugin's slash command runs against the chat on screen.
    store.submit(prompt, {
      ...(given ? sentWith(newChat) : {}),
      ...(model === undefined ? {} : { model }),
      ...(sent?.asPrompt === true ? { asPrompt: true } : {}),
      ...(sent?.attachments === undefined ? {} : { attachments: sent.attachments }),
      ...(sent?.attachmentNames === undefined ? {} : { attachmentNames: sent.attachmentNames }),
      ...(sent?.folderAttachments === undefined ? {} : { folderAttachments: sent.folderAttachments }),
      ...(fromIdeaId === undefined ? {} : { fromIdeaId }),
      ...(!given || !isSetUp(newChat)
        ? {}
        : // Answered by a plugin or refused, it made no chat: the message that does has them.
          { onNotBegun: () => setNewChat((now) => (isSetUp(now) ? now : newChat)) }),
      viewing: current?.taskId,
    });
    if (given) setNewChat(BLANK_CHAT);
    if (model !== undefined) setNewChatModel(undefined);
    return true;
  };
  /** Act on the transcript once the page has drawn what was just asked of it. */
  const toTranscript = (then: () => void): void => {
    requestAnimationFrame(then);
  };
  usePanelLayout({ page, route, panel, setPanel, panelWidth, sidebar, setSidebar, navigate });
  // A section this owner does not offer is corrected to where the Center lands: Activity, or Schedule alone.
  useEffect(() => {
    if ((centered || scheduleOnly) && route === "center" && page.section !== section)
      navigate((current) => ({ ...current, section, ...NO_SCHEDULE_PAGE }), { replace: true });
  }, [centered, scheduleOnly, route, page.section, section, navigate]);
  useScrollToBrowserTool(toolTarget, route === "chat" ? current : undefined, store, setToolTarget);
  const chatModel = useChatModel(client, workspaceId, current, toHome);
  const { reloadTarget, reloadChatModel, newChatModel, setNewChatModel } = chatModel;
  const shownView = settingsViewFor(view, admin);
  // With the Center offered, what waits is its count — every task's needs, memory proposals and fired reminders — not this page's sessions.
  const waiting = centered ? waitingCount(feed.summary) : shell.needs;
  useTabTitle(waiting, !centered && (state.directory?.needsTruncated ?? false), [
    route === "welcome" ? t("app.tab.setup") : ROUTES.find((entry) => entry.value === tabOf(route))?.label,
    route === "settings"
      ? known
        ? (settingsSubLabel(shownView, page.settingsSub) ??
          (shownView === "overview" ? undefined : SETTINGS_VIEWS.find((entry) => entry.value === shownView)?.label))
        : undefined
      : route === "center"
        ? CENTER_SECTIONS.find((entry) => entry.value === section)?.label
        : route === "chat"
          ? current?.title
          : route === "device"
            ? state.directory?.sidebar?.devices.find((device) => device.id === page.deviceId)?.name
            : page.route === "chats" && page.chats !== undefined
              ? t(CHATS_TITLES[page.chats])
              : undefined,
  ]);
  useFaviconDot(waiting);
  // An address of a page that is not this person's opens the chat.
  const withheld = known && ((route === "welcome" && !admin) || (route === "ideas" && !primary));
  useEffect(() => {
    if (withheld) navigate((current) => ({ ...current, route: "chat", stepId: undefined, welcomeAll: undefined }), { replace: true });
  }, [withheld, navigate]);
  // Setup is a page of its own: no chats beside it, no routes over it, no model strip under it.
  const setup = route === "welcome";
  // What arrives while the page is open says so.
  const offersNeeds = sections.includes("approvals");
  const needsNotice = useNeedNotifications({
    client,
    workspaceId,
    enabled: centered && offersNeeds,
    revision: (feed.revisions.approval ?? 0) + (feed.revisions.question ?? 0) + (feed.revisions.review ?? 0),
    currentTaskId: route === "chat" ? current?.taskId : undefined,
    onOpen: (need) => void follow(need.taskId),
  });
  useSessionsRefresh(store, state);
  useOpenHome({
    homeChat,
    route,
    taskId: page.taskId,
    drafting,
    connection: state.connection,
    workspaceId,
    store,
    client,
    principal,
    navigate,
  });
  const previousRoute = useRef(route);
  useEffect(() => {
    if (previousRoute.current === "settings" && route === "chat") reloadTarget();
    previousRoute.current = route;
  }, [route, reloadTarget]);
  const waitsForName = nameAtHome(atHome, current?.waitsFor);
  useShellAnnouncer({ state, current, shell, routeError, route, centered, freshReminders, waiting, waitsFor: waitsForName });
  const running = useShellChords({
    current,
    store,
    route,
    sheet,
    setSheet,
    setSidebar,
    setPanel,
    openPanel,
    browserExpanded,
    setBrowserExpanded,
    takeover,
  });
  return (
    <AppProviders
      key={shown}
      client={client}
      workspaceId={workspaceId}
      timeZone={feed.summary?.timezone}
      people={feed.summary?.people}
      person={principal}
      admin={admin}
      atHome={atHome}
      takeover={takeoverActions}
      covered={takeover !== undefined}
      centerBrowser={centerBrowser}
      centerHeartbeat={centerHeartbeat}
      openChat={openChat}
      openHomePage={openHomePage}
      connectCards={connectCards}
      readPreview={readPreview}
      downloadFilled={downloadFilled}
      readFolderFile={readClip}
    >
      <div className={route === "chat" && panel.open ? "canvas with-chat-panel" : setup ? "canvas canvas-setup" : "canvas"}>
        {/* A phone's list of chats is over the page: there is nothing to skip to. */}
        {phone && sidebar && !setup && tabOf(route) === "chat" ? null : (
          // biome-ignore lint/a11y/useValidAnchor: a skip link; it moves focus to #main itself rather than changing the route hash
          <a
            className="skip-link"
            href="#main"
            onClick={(event) => {
              event.preventDefault();
              document.getElementById("main")?.focus();
            }}
          >
            {t("app.skip.content")}
          </a>
        )}
        {/* The toast sits at the page's end: a way straight to it while it is up. */}
        {needsNotice.offer || needsNotice.toast !== undefined ? (
          <a
            className="skip-link"
            href={`#${NEED_TOAST_ID}`}
            onClick={(event) => {
              event.preventDefault();
              document.getElementById(NEED_TOAST_ID)?.focus();
            }}
          >
            {t("app.skip.notification")}
          </a>
        ) : null}
        <Bar
          state={state}
          route={route}
          onRoute={(next) =>
            navigate((current) => ({
              ...current,
              // Pressed again there, Settings is its first page: on a phone, the list of the others.
              ...(next === "settings" && current.route === "settings"
                ? settingsPage("overview")
                : { route: next, settingsFind: undefined, settingsUnknown: undefined, addDevice: undefined, addPerson: undefined }),
              ...NO_SCHEDULE_PAGE,
            }))
          }
          needs={shell.needs}
          center={centered ? { waiting: waitingCount(feed.summary) } : undefined}
          scheduleOnly={scheduleOnly}
          ideas={offersIdeas}
          asking={unitsAsking}
          focused={setup}
          onKeys={() => setSheet((open) => !open)}
          account={
            me === undefined ? undefined : (
              <AccountMenu
                name={me.person.name}
                onAccount={() => navigate((current) => ({ ...current, ...settingsPage("account") }))}
                onAddDevice={() => setAddingDevice(true)}
                onSignOut={() => void signOut()}
              />
            )
          }
          accountFailure={signOutFailure}
        />
        <div className="body">
          <ShellSidebar
            route={route}
            setup={setup}
            sidebar={sidebar}
            setSidebar={setSidebar}
            covered={phone && route === "chat" && panel.open && panel.whole === true}
            phone={phone}
            section={section}
            summary={feed.summary}
            sections={sections}
            openSection={openSection}
            state={state}
            store={store}
            homeChat={homeChat}
            current={current}
            deviceId={page.deviceId}
            openChats={nav.openChats}
            openDevice={nav.openDevice}
            select={select}
            begin={begin}
            rowDeeds={rows.deeds}
            openHome={openHome}
            settingsView={view}
            ideas={offersIdeas}
            accounts={account !== undefined}
            known={known}
            settingsWaiting={settingsWaiting}
            onOpenSettings={openSettings}
          />
          <main className="main" id="main" tabIndex={-1}>
            {routeError === undefined ? null : <Failure alert={false}>{routeError}</Failure>}
            <ViewBoundary resetKey={`${route}:${view}:${page.settingsSub ?? page.chats ?? page.deviceId ?? ""}`} onRetry={retryPageRoutes}>
              {route === "chat" ? (
                <ChatMain
                  state={state}
                  store={store}
                  current={current}
                  // A new chat's first prompt starts it: there is no failed turn of its own to retry.
                  acting={drafting ? undefined : shell.acting}
                  nav={nav}
                  model={chatModel}
                  features={features}
                  sections={sections}
                  offersIdeas={offersIdeas}
                  offersOnboarding={offersOnboarding}
                  homeChat={homeChat}
                  toHome={toHome}
                  newChat={newChat}
                  memoryRow={memoryRow}
                  chatRow={chatRow}
                  rowDeeds={rows.deeds}
                  onLeft={leaveChat}
                  memoryRevision={feed.revisions.memory ?? 0}
                  skillRevision={feed.revisions.skill ?? 0}
                  currentWorkers={currentWorkers}
                  answerWorker={answerWorker}
                  decideWorker={decideWorker}
                  workerWatch={workerWatch}
                  submit={submit}
                  uploadAttachment={uploadAttachment}
                  openArchive={openArchive}
                  freshContext={freshContext}
                  setSeededIdea={setSeededIdea}
                  onAddPerson={admin && offersOnboarding ? toAddPerson : undefined}
                  onAddDevice={begin.device}
                  navigate={navigate}
                />
              ) : (
                <PageRoute
                  viewed={deviceViewed}
                  onView={setDeviceViewed}
                  route={route}
                  page={page}
                  view={view}
                  connected={state.connection === "ready"}
                  nav={nav}
                  navigate={navigate}
                  features={features}
                  sections={sections}
                  section={section}
                  asking={unitsAsking}
                  settingsWaiting={settingsWaiting}
                  onOpenSettings={openSettings}
                  centered={centered}
                  scheduleOnly={scheduleOnly}
                  scheduleTick={scheduleTick}
                  offersIdeas={offersIdeas}
                  offersOnboarding={offersOnboarding}
                  offersReminders={offersReminders}
                  homeChat={homeChat}
                  feed={feed}
                  principal={principal}
                  unseen={unseen}
                  chatEditable={offersChatContext}
                  offersSkills={offersSkills}
                  onboardingFrames={onboardingFrames}
                  account={account}
                  signedIn={me?.signInId !== undefined}
                  onAccountChanged={meRead.reload}
                  unknown={known && !withheld ? undefined : meRead}
                  onModelsChanged={() => {
                    reloadTarget();
                    reloadChatModel();
                    setNewChatModel(undefined);
                  }}
                  client={client}
                  state={state}
                  store={store}
                  rowDeeds={rows.deeds}
                  deleted={deletion.deleted}
                  onDeleted={deletion.onDeleted}
                />
              )}
            </ViewBoundary>
          </main>
          {/* A worker's view-only transcript, beside the chat that delegated to it. */}
          {route === "chat" && worker !== undefined && worker.chatTaskId === current?.taskId ? (
            <ViewBoundary resetKey={worker.taskId}>
              <WorkerTranscript
                key={worker.taskId}
                client={client}
                worker={worker}
                revision={workerWatch}
                onClose={() => setWorker(undefined)}
              />
            </ViewBoundary>
          ) : null}
          {/* The chat panel belongs to the chat: the other routes have no session to show. */}
          {route === "chat" ? (
            <ChatPanelView
              state={state}
              store={store}
              current={current}
              panel={panel}
              setPanel={setPanel}
              setPanelWidth={setPanelWidth}
              nav={nav}
              plugins={plugins}
              takeOverHere={takeOverHere}
              asking={asking}
              browserExpanded={browserExpanded}
              setBrowserExpanded={setBrowserExpanded}
              chatSummary={chatSummary}
              chatEditable={chatEditable}
              chatContext={offersChatContext}
              onDelete={chatRow !== undefined && isDeletable(chatRow, principal ?? MAIN_ADMIN) ? () => deletion.ask(chatRow) : undefined}
              reach={features.includes("chats") ? chatReachOf(chatRow, principal ?? MAIN_ADMIN) : undefined}
              rename={rename}
              instructionsChanged={instructionsChanged}
              onPurposeShown={setPurposeShown}
              currentWorkers={currentWorkers}
              answerWorker={answerWorker}
              toTranscript={toTranscript}
              artifact={artifact}
              client={client}
              model={chatModel}
              folders={features.includes(FOLDER_FEATURE)}
              canBrowse={ownChat && features.includes(BROWSE_FEATURE)}
              principal={principal ?? MAIN_ADMIN}
              memoryRow={memoryRow !== undefined && !isShared(chatRow) && features.includes(CHAT_CONTEXT_FEATURE) ? memoryRow : undefined}
              memoryProposals={feed.summary?.counts.memoryProposals}
              chatLive={chatLive}
              chatChanged={chatChanged}
              newChat={newChat}
              setNewChat={setNewChat}
              chatRow={chatRow}
              onLeft={leaveChat}
              sections={sections}
              offersReminders={offersReminders}
              navigate={navigate}
              viewed={deviceViewed}
              onView={setDeviceViewed}
              onOpenSettings={openSettings}
            />
          ) : null}
        </div>
        {deletion.asked === undefined ? null : (
          <DeleteChat
            taskId={deletion.asked.taskId}
            title={rowTitle(deletion.asked)}
            shared={isShared(deletion.asked)}
            onDeleted={deletion.onDeleted}
            onClose={deletion.close}
          />
        )}
        <RowOverlays shown={rows} state={state} />
        <ShellOverlays
          sheet={sheet}
          setSheet={setSheet}
          newLabel={t(homeChat ? "shell.new.sideLabel" : "shell.new.chat")}
          newSession={homeChat ? newSession : newOwnSession}
          navigate={navigate}
          needsNotice={needsNotice}
          follow={follow}
          openSection={openSection}
          takeover={takeover}
          setTakeover={setTakeover}
          liveClient={liveClient}
          client={client}
          state={state}
          current={current}
          running={running}
          store={store}
          rereadTimer={rereadTimer}
        />
        {askingPurpose ? (
          <ViewBoundary resetKey="new-purpose-chat" what="panel" onRetry={newPurposeChat.retry}>
            <Suspense fallback={null}>
              <newPurposeChat.Route
                onStart={(chat) => {
                  setAskingPurpose(false);
                  newOwnSession();
                  setNewChat(chat);
                }}
                onClose={() => setAskingPurpose(false)}
              />
            </Suspense>
          </ViewBoundary>
        ) : null}
        {addingDevice && me !== undefined ? (
          <ViewBoundary resetKey="add-device" what="panel" onRetry={addDevice.retry}>
            <Suspense fallback={null}>
              <addDevice.Route name={me.person.name} onClose={() => setAddingDevice(false)} />
            </Suspense>
          </ViewBoundary>
        ) : null}
      </div>
    </AppProviders>
  );
}

/** How often Schedule alone, with no feed to say what changed, reads its lists again. */
export const SCHEDULE_ONLY_REFRESH_MS = 30_000;

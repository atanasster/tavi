import { pluginUiUrl, type ArtifactListRow, type ChatMemoryMode } from "@tavi/contracts";
import { Suspense, useState } from "react";

import { Activity, revealTurn, revealWaiting, waitingOf } from "../chat-panel/Activity.js";
import { filesBadge, filesWaiting, type useChatSummary } from "../chat-panel/badges.js";
import { ChatPanel } from "../chat-panel/ChatPanel.js";
import { Reach } from "../chat-panel/Reach.js";
import { Setup } from "../chat-panel/Setup.js";
import { isPluginPanelTab, pluginPanelTab, setupSectionOf } from "../chat-panel/tabs.js";
import { MemoryModeToggle } from "../chat/MemoryMode.js";
import { useT } from "../../lib/i18n.js";
import type { CanvasStore } from "../chat/store/types.js";
import type { ChatReach } from "../chat/shared-chat.js";
import type { useChatModel } from "../chat/use-chat-model.js";
import { ChatPanelTop } from "../plugin-host/ChatPanelTop.js";
import { PluginPanelTab } from "../plugin-host/PluginPanelTab.js";
import { contributionKey } from "../plugin-host/slots.js";
import type { usePluginSlots } from "../plugin-host/use-plugin-slots.js";
import type { usePageRoute } from "./route.js";
import { settingsPage } from "./route.js";
import { nameAtHome, useAtHome } from "./AtHome.js";
import { headerStatusLabel, TASK_STATUS_LABELS, type shellState } from "./shell.js";
import { workersWait } from "../workers/WorkerNeeds.js";
import type { useChatNavigation } from "./use-chat-navigation.js";
import type { useOwnerFeatures } from "./use-owner-features.js";
import type { useTakeoverState } from "../takeover/use-takeover-state.js";
import type { SettingsClient } from "../../lib/ipc.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { Pending } from "../../ui/Parts.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";

import { useAdmin, useWorkspace } from "./Workspace.js";

// The tabs other than Activity (the one a chat opens on) are each their own chunk, fetched the first time one is shown.
const scheduleTab = lazyModule(() => import("../chat-panel/Schedule.js").then((module) => module.Schedule));
const detailsTab = lazyModule(() => import("../chat-panel/Details.js").then((module) => module.Details));
const memoryTab = lazyModule(() => import("../chat-panel/Memory.js").then((module) => module.Memory));
const instructionsTab = lazyModule(() => import("../chat-panel/Instructions.js").then((module) => module.Instructions));
const filesTab = lazyModule(() => import("../chat-panel/Files.js").then((module) => module.Files));
const ChatSchedule = scheduleTab.Route;
const Details = detailsTab.Route;
const ChatMemory = memoryTab.Route;
const Instructions = instructionsTab.Route;
const Files = filesTab.Route;
const tabs = [scheduleTab, detailsTab, memoryTab, instructionsTab, filesTab];

/**
 * Settles once every panel tab the chat fetches on first view is in, so a
 * test that opens one reads it synchronously instead of waiting out a suspense.
 */
export function panelTabsReady(): Promise<void> {
  return Promise.all(tabs.map((tab) => tab.ready())).then(() => undefined);
}

/** Forgets every panel tab chunk whose fetch failed, so the next render fetches it again. */
function retryPanelTabs(): void {
  for (const tab of tabs) tab.retry();
}

/**
 * The chat's panel beside the chat route: its tabs (activity with what is
 * coming up, files, setup and the plugins' own), their badges, the
 * plugins' strip on top, and the chat's name renamed in place.
 */
export function ChatPanelView({
  state,
  store,
  current,
  panel,
  setPanel,
  setPanelWidth,
  nav,
  plugins,
  takeOverHere,
  asking,
  browserExpanded,
  setBrowserExpanded,
  chatSummary,
  chatEditable,
  reach,
  rename,
  instructionsChanged,
  currentWorkers,
  answerWorker,
  toTranscript,
  artifact,
  client,
  shownModel,
  folders,
  canBrowse,
  principal,
  memoryRow,
  memoryProposals,
  chatLive,
  chatChanged,
  draftInstructions,
  setDraftInstructions,
  sections,
  offersReminders,
  navigate,
  onDelete,
}: {
  readonly state: ReturnType<CanvasStore["getSnapshot"]>;
  readonly store: CanvasStore;
  readonly current: ReturnType<typeof shellState>["current"];
  readonly panel: Parameters<typeof usePluginSlots>[0]["panel"];
  readonly setPanel: Parameters<typeof usePluginSlots>[0]["setPanel"];
  readonly setPanelWidth: (width: number) => void;
  readonly nav: ReturnType<typeof useChatNavigation>;
  readonly plugins: ReturnType<typeof usePluginSlots>;
  readonly takeOverHere: ReturnType<typeof useTakeoverState>["takeOverHere"];
  readonly asking: Parameters<typeof useTakeoverState>[0]["asking"];
  readonly browserExpanded: boolean;
  readonly setBrowserExpanded: (expanded: boolean) => void;
  readonly chatSummary: ReturnType<typeof useChatSummary>;
  readonly chatEditable: boolean;
  /** Asks whether to delete the open chat; absent for one that is not the reader's to delete. */
  readonly onDelete: (() => void) | undefined;
  /** How the chat reaches the reader's others; absent for one that does not, or an owner that knows nothing of it. */
  readonly reach: ChatReach | undefined;
  readonly rename: (title: string | null) => Promise<string | undefined>;
  readonly instructionsChanged: boolean;
  readonly currentWorkers: Parameters<typeof waitingOf>[2];
  readonly answerWorker: (waitId: string, text: string) => void;
  /** Act on the transcript once the page has drawn. */
  readonly toTranscript: (then: () => void) => void;
  readonly artifact: ArtifactListRow | undefined;
  readonly client: SettingsClient;
  readonly shownModel: ReturnType<typeof useChatModel>["shownModel"];
  /** Whether the owner offers chat folders, and whether the reader may attach one here. */
  readonly folders: boolean;
  readonly canBrowse: boolean;
  /** Who the page acts for: who decides a file kept or rejected in Files. */
  readonly principal: string;
  /** The chat whose memory can be turned on or off here: absent for a shared chat, or an owner without `chat-context`. */
  readonly memoryRow: { readonly taskId: string; readonly memoryMode?: ChatMemoryMode | undefined } | undefined;
  readonly memoryProposals: number | undefined;
  /** What changes when a turn of the open chat ends or the workspace's memory changes. */
  readonly chatLive: string;
  readonly chatChanged: () => void;
  readonly draftInstructions: string;
  readonly setDraftInstructions: (draft: string) => void;
  readonly sections: ReturnType<typeof useOwnerFeatures>["sections"];
  readonly offersReminders: boolean;
  readonly navigate: ReturnType<typeof usePageRoute>["navigate"];
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const admin = useAdmin();
  const home = useAtHome();
  const { follow, openSection, openReminder, openRoutine, openSchedule } = nav;
  const {
    liveClient,
    tabItems,
    shownTopItems,
    pluginBadges,
    setPluginBadges,
    chatActive,
    pluginNavigate,
    pluginShortcut,
    pluginContext,
    modStates,
  } = plugins;
  // What Files counted waiting when it last read the chat's files, and what the chat's turns said waited then: the
  // badge is that count moved by what the turns have said since, so a file held after the tab was left is counted.
  const [counted, setCounted] = useState<{ readonly key: string | undefined; readonly count: number; readonly turns: number }>();
  const turnsWaiting = filesWaiting(current);
  /** The chat Setup's Other chats is about. */
  const reachTask = current?.taskId;
  const waitingFiles = filesBadge(counted !== undefined && counted.key === current?.key ? counted : undefined, turnsWaiting);
  return (
    <ChatPanel
      open={panel.open}
      tab={panel.tab}
      // Home's own title as the shell says it, in the page's language; a rename as the reader wrote it.
      title={
        current?.taskId !== undefined && current.taskId === state.home && !chatSummary.renamed
          ? current.title
          : (chatSummary.title ?? current?.title)
      }
      status={
        current === undefined
          ? undefined
          : workersWait(currentWorkers)
            ? TASK_STATUS_LABELS["input-required"]
            : headerStatusLabel(
                current.status,
                current.taskId !== undefined && current.taskId === state.home,
                nameAtHome(home, current.waitsFor),
              )
      }
      onRename={chatEditable && current?.taskId !== undefined ? rename : undefined}
      renamed={chatSummary.renamed}
      titleKey={current?.key}
      badges={{
        activity: current === undefined ? 0 : waitingOf(current, true, currentWorkers).length,
        files: waitingFiles,
        // What waits in the chat's memory; with none, a mark when its instructions changed.
        setup: chatSummary.memory > 0 ? chatSummary.memory : instructionsChanged ? "dot" : 0,
      }}
      onOpen={(open) => setPanel((now) => ({ ...now, open }))}
      onTab={(tab) => setPanel((now) => ({ ...now, tab }))}
      onWidthChange={setPanelWidth}
      pluginTabs={
        liveClient === undefined
          ? []
          : tabItems.map((item) => {
              const key = contributionKey(item);
              const badge = pluginBadges[key];
              return {
                tab: pluginPanelTab(key),
                label: item.contribution.title,
                ...(item.contribution.icon === undefined ? {} : { icon: pluginUiUrl(item, item.contribution.icon) }),
                ...(badge === undefined ? {} : { badge }),
              };
            })
      }
      top={
        liveClient === undefined || shownTopItems.length === 0
          ? undefined
          : (sheet) => (
              <ChatPanelTop
                items={shownTopItems}
                client={liveClient}
                context={pluginContext}
                modStates={modStates}
                active={chatActive}
                sheet={sheet}
                onNavigate={pluginNavigate}
                onShortcut={pluginShortcut}
                attention={asking?.handoff !== undefined}
                {...(takeOverHere === undefined ? {} : { onTakeOver: takeOverHere })}
              />
            )
      }
      render={(tab) => (
        <ViewBoundary resetKey={`${current?.key ?? ""}:${tab}`} what="panel" onRetry={retryPanelTabs}>
          <Suspense fallback={<Pending />}>
            {isPluginPanelTab(tab) ? (
              (() => {
                const item = tabItems.find((candidate) => pluginPanelTab(contributionKey(candidate)) === tab);
                return item === undefined || liveClient === undefined ? null : (
                  <PluginPanelTab
                    item={item}
                    client={liveClient}
                    context={pluginContext}
                    visible={panel.open}
                    expanded={browserExpanded}
                    onExpanded={setBrowserExpanded}
                    onTakeOver={takeOverHere}
                    attention={asking?.handoff !== undefined}
                    onNavigate={(target) => pluginNavigate(item.pluginId, target)}
                    onShortcut={pluginShortcut}
                    onBadge={(badge) =>
                      setPluginBadges((now) => ({ ...now, [contributionKey(item)]: badge.dot === true ? "dot" : (badge.count ?? 0) }))
                    }
                    modState={modStates[item.pluginId]}
                  />
                );
              })()
            ) : tab === "activity" ? (
              <>
                <Activity
                  key={current?.key}
                  session={current}
                  workspaceId={workspaceId}
                  onTurn={(turn) => toTranscript(() => revealTurn(document, turn))}
                  onWaiting={() => toTranscript(() => revealWaiting(document))}
                  onOpenTask={(taskId) => void follow(taskId)}
                  onCenter={sections.includes("activity") ? () => openSection("activity") : undefined}
                  onAnswer={store.answerQuestion}
                  workers={currentWorkers}
                  onAnswerWorker={answerWorker}
                  connected={state.connection === "ready"}
                />
                {/* A chat not started yet has nothing coming up, and Activity has said so already. */}
                {current?.taskId === undefined ? null : (
                  <section className="chat-coming-up" aria-label={t("chatPanel.activity.comingUp")}>
                    <h4>{t("chatPanel.activity.comingUp")}</h4>
                    <ChatSchedule
                      key={current?.key}
                      session={current}
                      reminders={offersReminders}
                      repeat={sections.includes("schedule")}
                      onOpenReminder={openReminder}
                      onOpenRoutine={(routineId) => openRoutine(routineId)}
                      onOpenSchedule={sections.includes("schedule") ? openSchedule : undefined}
                      onCenter={sections.includes("schedule") ? () => openSection("schedule") : undefined}
                    />
                  </section>
                )}
              </>
            ) : tab === "files" ? (
              <Files
                key={current?.key}
                session={current}
                folder={folders}
                canBrowse={canBrowse}
                version={chatLive}
                shown={artifact?.runId === current?.taskId && artifact?.workspaceId === workspaceId ? artifact : undefined}
                connected={state.connection === "ready"}
                principal={principal}
                onReview={store.reviewArtifacts}
                onWaiting={(count) => setCounted({ key: current?.key, count, turns: turnsWaiting })}
              />
            ) : (
              <Setup
                key={current?.key}
                open={setupSectionOf(panel.section)}
                onOpen={(section) => setPanel((now) => ({ ...now, section: section ?? null }))}
                parts={[
                  {
                    section: "instructions",
                    label: t("chatPanel.tab.instructions"),
                    badge: instructionsChanged ? "dot" : undefined,
                    render: () => (
                      <Instructions
                        key={current?.key}
                        session={current}
                        editable={chatEditable}
                        draft={draftInstructions}
                        onDraft={setDraftInstructions}
                        onSettings={admin ? () => navigate((now) => ({ ...now, ...settingsPage("instructions") })) : undefined}
                        onSoul={sections.includes("identity") ? () => openSection("identity") : undefined}
                        onOpenTask={(taskId) => void follow(taskId)}
                        onSaved={chatChanged}
                        version={chatLive}
                      />
                    ),
                  },
                  {
                    section: "memory",
                    label: t("chatPanel.tab.memory"),
                    badge: chatSummary.memory,
                    render: () => (
                      <>
                        {memoryRow === undefined ? null : (
                          <p className="chat-setup-memory-mode">
                            <MemoryModeToggle
                              key={`${workspaceId}:${memoryRow.taskId}:memory`}
                              taskId={memoryRow.taskId}
                              mode={memoryRow.memoryMode}
                              worded
                            />
                          </p>
                        )}
                        <ChatMemory
                          key={current?.key}
                          session={current}
                          editable={chatEditable}
                          proposals={memoryProposals}
                          version={chatLive}
                          onChanged={chatChanged}
                          onDelete={onDelete}
                          onCenter={sections.includes("identity") ? () => openSection("identity") : undefined}
                        />
                      </>
                    ),
                  },
                  ...(reach === undefined || reachTask === undefined
                    ? []
                    : [
                        {
                          section: "reach" as const,
                          label: t("chatPanel.reach.title"),
                          render: () => <Reach client={client} taskId={reachTask} reach={reach} />,
                        },
                      ]),
                  {
                    section: "details",
                    label: t("chatPanel.tab.details"),
                    render: () => (
                      <Details
                        key={current?.key}
                        session={current}
                        client={client}
                        modelTarget={shownModel}
                        onFiles={() => setPanel((now) => ({ ...now, tab: "files" }))}
                        onBrowser={sections.includes("browser") ? () => openSection("browser") : undefined}
                      />
                    ),
                  },
                ]}
              />
            )}
          </Suspense>
        </ViewBoundary>
      )}
    />
  );
}

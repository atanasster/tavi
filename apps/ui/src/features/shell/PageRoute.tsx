import { Suspense } from "react";

import type { useCenterFeed } from "../center/feed.js";
import type { useUnseenReminders } from "../center/ReminderNotifications.js";
import type { DeviceViewed } from "../device/DeviceViews.js";
import type { CanvasState, CanvasStore } from "../chat/store/types.js";
import type { usePluginSlots } from "../plugin-host/use-plugin-slots.js";
import type { usePageRoute } from "./route.js";
import { settingsPage } from "./route.js";
import type { useChatNavigation } from "./use-chat-navigation.js";
import type { useOwnerFeatures } from "./use-owner-features.js";
import { reloadAfterReset } from "../startup/reset.js";
import type { SettingsClient } from "../../lib/ipc.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { Notice, Pending } from "../../ui/Parts.js";
import { useT } from "../../lib/i18n.js";

import type { SettingsWaiting } from "../settings/SettingsList.js";
import type { OpenSettings } from "../settings/SettingsLink.js";
import type { AccountActions } from "./account.js";
import { useWorkspace } from "./Workspace.js";

const centerPage = lazyModule(() => import("../center/Center.js").then((module) => module.CenterPage));
const schedule = lazyModule(() => import("../center/Schedule.js").then((module) => module.Schedule));
const ideasPage = lazyModule(() => import("../ideas/IdeasPage.js").then((module) => module.IdeasPage));
const settings = lazyModule(() => import("../settings/SettingsPage.js").then((module) => module.Settings));
const welcome = lazyModule(() => import("../welcome/Welcome.js").then((module) => module.Welcome));
const chatsPage = lazyModule(() => import("../sessions/ChatsPage.js").then((module) => module.ChatsPage));
const devicePage = lazyModule(() => import("../sessions/DevicePage.js").then((module) => module.DevicePage));
const ChatsPage = chatsPage.Route;
const DevicePage = devicePage.Route;
const CenterPage = centerPage.Route;
const Schedule = schedule.Route;
const IdeasPage = ideasPage.Route;
const Settings = settings.Route;
const Welcome = welcome.Route;

/** Each page is its own chunk, fetched the first time it is shown (`lazyModule`). */
const pages = [chatsPage, devicePage, centerPage, schedule, ideasPage, settings, welcome];

/**
 * Settles once every page `PageRoute` draws is fetched, so a test that
 * renders one reads it synchronously instead of waiting out a suspense.
 */
export function pageRoutesReady(): Promise<void> {
  return Promise.all(pages.map((page) => page.ready())).then(() => undefined);
}

/** Forgets every page chunk whose fetch failed, so the next render fetches it again. */
export function retryPageRoutes(): void {
  for (const page of pages) page.retry();
}

/**
 * The shell's routes other than the chat: a page of the chats list, a device's, Ideas, setup (Welcome), the
 * Command Center (or Schedule alone, on an owner that offers only that) and
 * Settings, each with the words for an owner that does not offer it.
 */
export function PageRoute({
  route,
  page,
  view,
  connected,
  nav,
  navigate,
  features,
  sections,
  section,
  asking,
  settingsWaiting,
  onOpenSettings,
  centered,
  scheduleOnly,
  scheduleTick,
  offersIdeas,
  offersOnboarding,
  offersReminders,
  homeChat,
  feed,
  principal,
  unseen,
  chatEditable,
  offersSkills,
  onboardingFrames,
  account,
  signedIn,
  onAccountChanged,
  unknown,
  onModelsChanged,
  client,
  state,
  store,
  rowDeeds,
  viewed,
  onView,
  deleted,
  onDeleted,
}: {
  readonly route: Exclude<ReturnType<typeof usePageRoute>["page"]["route"], "chat">;
  readonly page: ReturnType<typeof usePageRoute>["page"];
  readonly view: ReturnType<typeof usePageRoute>["page"]["view"];
  /** The owner is reachable: an unoffered route says it is not offered, not that it is waiting. */
  readonly connected: boolean;
  readonly nav: ReturnType<typeof useChatNavigation>;
  readonly navigate: ReturnType<typeof usePageRoute>["navigate"];
  readonly features: readonly string[];
  readonly sections: ReturnType<typeof useOwnerFeatures>["sections"];
  readonly section: ReturnType<typeof useOwnerFeatures>["section"];
  /** How many devices ask to be added, and how many things wait on each page of Settings, for an admin. */
  readonly asking: number;
  readonly settingsWaiting: SettingsWaiting;
  readonly onOpenSettings: OpenSettings;
  readonly centered: boolean;
  readonly scheduleOnly: boolean;
  /** Schedule alone's refetch key. */
  readonly scheduleTick: number;
  readonly offersIdeas: boolean;
  readonly offersOnboarding: boolean;
  readonly offersReminders: boolean;
  readonly homeChat: boolean;
  readonly feed: ReturnType<typeof useCenterFeed>;
  readonly principal: string | undefined;
  readonly unseen: ReturnType<typeof useUnseenReminders>;
  readonly chatEditable: boolean;
  /** Whether the owner offers the `skills` command. */
  readonly offersSkills: boolean;
  readonly account: AccountActions | undefined;
  /** Somebody signed in here, rather than opened the page from a terminal link. */
  readonly signedIn: boolean;
  /** The page's person, or whose language and zone it goes by, may be another now. */
  readonly onAccountChanged: () => void;
  /**
   * Who the page is signed in as is not known yet, and how reading it went: Ideas, setup and Settings wait for it, since
   * it says whether they are this person's, and which views there are.
   */
  readonly unknown: { readonly error: string | undefined; readonly reload: () => void } | undefined;
  readonly onboardingFrames: ReturnType<typeof usePluginSlots>["onboardingFrames"];
  /** The models changed in Settings or setup: the chat's model is read again. */
  readonly onModelsChanged: () => void;
  readonly client: Parameters<typeof reloadAfterReset>[0] & SettingsClient;
  readonly state: CanvasState;
  readonly store: CanvasStore;
  /** What a row's menu does, and the last chat that was deleted. */
  readonly rowDeeds: Parameters<typeof ChatsPage>[0]["deeds"];
  /** Which view of a device the reader asked for. */
  readonly viewed: DeviceViewed | undefined;
  readonly onView: (viewed: DeviceViewed) => void;
  readonly deleted: string | undefined;
  readonly onDeleted: (taskId: string) => void;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const {
    tryIdeaPrompt,
    tryFromWelcome,
    askFromWelcome,
    follow,
    select,
    openDevice,
    openSection,
    openRoutine,
    openReminder,
    openSchedule,
    followWithPanel,
    followWorker,
    followBrowserSession,
    ruleFocus,
    setRuleFocus,
    doHeartbeatItem,
    chatAboutHeartbeatItem,
  } = nav;
  return (
    <Suspense fallback={<Pending className="empty page-loading" />}>
      {route === "chats" && page.chats !== undefined ? (
        <ChatsPage
          key={`${workspaceId}/${page.chats}`}
          view={page.chats}
          state={state}
          store={store}
          onOpenChat={select}
          onOpenDevice={openDevice}
          deeds={rowDeeds}
          deleted={deleted}
          onDeleted={onDeleted}
        />
      ) : route === "device" && page.deviceId !== undefined ? (
        <DevicePage
          deviceId={page.deviceId}
          state={state}
          onOpenChat={select}
          viewed={viewed}
          onView={onView}
          onOpenSettings={(...to) => navigate((current) => ({ ...current, ...settingsPage(...to) }))}
          onChanged={() => void store.loadSessions()}
        />
      ) : unknown !== undefined && route !== "center" ? (
        <Pending error={unknown.error} reload={unknown.reload} className="empty page-loading" />
      ) : route === "ideas" ? (
        offersIdeas ? (
          <IdeasPage
            key={workspaceId}
            onTry={tryIdeaPrompt}
            onModels={() => navigate((current) => ({ ...current, ...settingsPage("models") }))}
            onSettings={() => navigate((current) => ({ ...current, ...settingsPage("abilities", "ideas") }))}
            onOpenTask={(taskId) => void follow(taskId)}
            onOpenMemory={sections.includes("identity") ? () => openSection("identity") : undefined}
          />
        ) : (
          <Notice className="center-unavailable">{connected ? t("shell.page.noIdeas") : t("shell.page.waiting")}</Notice>
        )
      ) : route === "welcome" ? (
        offersOnboarding ? (
          <Welcome
            key={workspaceId}
            client={client}
            workspaceId={workspaceId}
            signedIn={signedIn}
            stepId={page.stepId}
            all={page.welcomeAll === true}
            onStep={(stepId, options) => navigate((current) => ({ ...current, route: "welcome", stepId }), options)}
            onLeave={() =>
              navigate((current) => ({ ...current, route: "chat", taskId: undefined, stepId: undefined, welcomeAll: undefined }))
            }
            onSettings={(next, sub) =>
              navigate((current) => ({ ...current, ...settingsPage(next, sub), stepId: undefined, welcomeAll: undefined }))
            }
            onModelsChanged={onModelsChanged}
            onTry={tryFromWelcome}
            onAsk={askFromWelcome}
            frames={onboardingFrames}
            memory={features.includes("memory")}
          />
        ) : (
          <Notice className="center-unavailable">{connected ? t("shell.page.noSetup") : t("shell.page.waiting")}</Notice>
        )
      ) : route === "center" ? (
        centered ? (
          <CenterPage
            homeChat={homeChat}
            onDoHeartbeatItem={doHeartbeatItem}
            onChatAboutHeartbeatItem={chatAboutHeartbeatItem}
            section={section}
            feed={feed}
            principal={principal}
            routineId={page.routineId}
            runId={page.runId}
            reminderId={page.reminderId}
            scheduleId={page.scheduleId}
            change={page.scheduleForm}
            reminders={offersReminders}
            sections={sections}
            unseen={unseen}
            onSection={openSection}
            onOpenRoutine={openRoutine}
            onOpenReminder={openReminder}
            onOpenSchedule={openSchedule}
            onOpenTask={follow}
            onOpenTaskWithPanel={followWithPanel}
            onOpenWorker={followWorker}
            chatNotes={chatEditable}
            skills={offersSkills}
            onOpenBrowserSession={followBrowserSession}
            onPermissions={(ruleId) => {
              setRuleFocus(ruleId);
              navigate((current) => ({ ...current, ...settingsPage("permissions") }));
            }}
            onMemorySettings={() => navigate((current) => ({ ...current, ...settingsPage("memory") }))}
          />
        ) : scheduleOnly ? (
          <div className="center center-alone">
            <div className="center-main">
              <Schedule
                key={workspaceId}
                summary={undefined}
                revision={scheduleTick}
                routineId={page.routineId}
                runId={page.runId}
                reminderId={page.reminderId}
                scheduleId={page.scheduleId}
                change={page.scheduleForm}
                reminders={offersReminders}
                onOpenRoutine={openRoutine}
                onOpenReminder={openReminder}
                onOpenSchedule={openSchedule}
                onFollow={follow}
              />
            </div>
          </div>
        ) : (
          <Notice className="center-unavailable">{connected ? t("shell.page.noCenter") : t("shell.page.waiting")}</Notice>
        )
      ) : (
        <Settings
          view={view}
          sub={page.settingsSub}
          isUnknown={page.settingsUnknown === true}
          find={page.settingsFind}
          addDevice={page.addDevice}
          addPerson={page.addPerson}
          ruleId={ruleFocus}
          connected={connected}
          ideas={offersIdeas}
          memory={sections.includes("identity")}
          hardware={features.includes("hardware")}
          asking={asking}
          waiting={settingsWaiting}
          account={account}
          onOpen={onOpenSettings}
          onMemory={() => openSection("identity")}
          onOpenRoutine={openRoutine}
          onAccountChanged={onAccountChanged}
          pluginRevision={feed.revisions.plugin ?? 0}
          apps={{ appId: page.appId, connect: page.appConnect, rooms: page.appRooms, query: page.appsQuery }}
          onApps={(where) =>
            navigate((current) => ({
              ...current,
              ...settingsPage("apps"),
              appId: where.appId,
              appConnect: where.connect,
              appRooms: where.rooms,
            }))
          }
          onOpenTask={(taskId) => void follow(taskId)}
          onModelsChanged={onModelsChanged}
          onPluginOff={store.dropPluginStatus}
          onRunSetup={
            offersOnboarding
              ? () => navigate((current) => ({ ...current, route: "welcome", stepId: undefined, welcomeAll: true }))
              : undefined
          }
          onReset={() =>
            reloadAfterReset({
              ...(client.state === undefined ? {} : { state: client.state }),
              ...(client.onState === undefined ? {} : { onState: client.onState.bind(client) }),
            })
          }
        />
      )}
    </Suspense>
  );
}

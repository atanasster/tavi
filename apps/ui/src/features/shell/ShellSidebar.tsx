import type { Dispatch, SetStateAction } from "react";

import type { TaskListRow } from "@tavi/contracts";

import { CenterNav } from "../center/CenterNav.js";
import type { CanvasStore } from "../chat/store/types.js";
import { SessionDirectory } from "../sessions/SessionDirectory.js";
import type { SettingsWaiting } from "../settings/SettingsList.js";
import type { OpenSettings } from "../settings/SettingsLink.js";
import { SettingsNav } from "../settings/SettingsNav.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import type { Route, SettingsView } from "./route.js";
import type { shellState } from "./shell.js";
import { SidebarRail } from "./SidebarFrame.js";
import type { useChatNavigation } from "./use-chat-navigation.js";
import type { useOwnerFeatures } from "./use-owner-features.js";

/**
 * The shell's left zone: the Center's nav on the Center (a strip of tabs on a
 * phone) and Settings' on Settings (none on a phone, whose overview is the
 * list), the chat list on Chat and Ideas, each folded to its rail; nothing on
 * Setup.
 */
export function ShellSidebar({
  route,
  setup,
  sidebar,
  setSidebar,
  phone,
  section,
  summary,
  sections,
  openSection,
  state,
  store,
  homeChat,
  principal,
  current,
  select,
  foldOnPhone,
  newSession,
  newLabel,
  onDelete,
  deleted,
  newPrivateSession,
  newOwnSession,
  openHome,
  settingsView,
  ideas,
  accounts,
  known,
  settingsWaiting,
  onOpenSettings,
}: {
  readonly route: Route;
  /** Setup is a page of its own: no chats beside it. */
  readonly setup: boolean;
  /** The sidebar is open, not folded to its rail. */
  readonly sidebar: boolean;
  readonly setSidebar: Dispatch<SetStateAction<boolean>>;
  readonly phone: boolean;
  readonly section: ReturnType<typeof useOwnerFeatures>["section"];
  readonly summary: Parameters<typeof CenterNav>[0]["summary"];
  readonly sections: ReturnType<typeof useOwnerFeatures>["sections"];
  readonly openSection: ReturnType<typeof useChatNavigation>["openSection"];
  readonly state: ReturnType<CanvasStore["getSnapshot"]>;
  readonly store: CanvasStore;
  readonly homeChat: boolean;
  readonly principal: string | undefined;
  readonly current: ReturnType<typeof shellState>["current"];
  readonly select: ReturnType<typeof useChatNavigation>["select"];
  /** On a phone, picking a chat folds the sidebar again. */
  readonly foldOnPhone: () => void;
  readonly newSession: ReturnType<typeof useChatNavigation>["newSession"];
  readonly newLabel: string;
  /** Asks whether to delete a chat for good. */
  readonly onDelete: (row: TaskListRow) => void;
  /** The chat last deleted on this page. */
  readonly deleted: string | undefined;
  readonly newPrivateSession: ReturnType<typeof useChatNavigation>["newPrivateSession"];
  readonly openHome: ReturnType<typeof useChatNavigation>["openHome"];
  readonly newOwnSession: ReturnType<typeof useChatNavigation>["newOwnSession"];
  /** The Settings view on screen, and the owner offers Ideas. */
  readonly settingsView: SettingsView;
  readonly ideas: boolean;
  /** People sign in to this Tavi: what is one's own is listed apart from the household's. */
  readonly accounts: boolean;
  /** Whose page this is has been read. */
  readonly known: boolean;
  /** How many things on each page of Settings wait, for an admin. */
  readonly settingsWaiting: SettingsWaiting;
  readonly onOpenSettings: OpenSettings;
}) {
  return (
    <ViewBoundary resetKey={route} what="panel">
      {setup ? null : route === "center" ? (
        sidebar || phone ? (
          <CenterNav section={section} summary={summary} sections={sections} onSection={openSection} onCollapse={() => setSidebar(false)} />
        ) : (
          <SidebarRail panel="center" onExpand={() => setSidebar(true)} />
        )
      ) : route === "settings" ? (
        phone ? null : sidebar ? (
          <SettingsNav
            view={settingsView}
            ideas={ideas}
            accounts={accounts}
            known={known}
            waiting={settingsWaiting}
            onOpen={onOpenSettings}
            onCollapse={() => setSidebar(false)}
          />
        ) : (
          <SidebarRail panel="settings" onExpand={() => setSidebar(true)} />
        )
      ) : sidebar ? (
        <SessionDirectory
          state={state}
          store={store}
          homeChat={homeChat}
          principal={principal}
          selected={current?.key}
          onSelect={(taskId) => {
            select(taskId);
            foldOnPhone();
          }}
          onDelete={onDelete}
          deleted={deleted}
          onNew={newSession}
          newLabel={newLabel}
          onNewPrivate={newPrivateSession}
          onNewOwn={homeChat ? newOwnSession : undefined}
          onHome={() => {
            openHome();
            foldOnPhone();
          }}
          onCollapse={() => setSidebar(false)}
        />
      ) : (
        <SidebarRail
          onExpand={() => setSidebar(true)}
          onNew={newSession}
          newLabel={newLabel}
          onNewOwn={homeChat ? newOwnSession : undefined}
        />
      )}
    </ViewBoundary>
  );
}

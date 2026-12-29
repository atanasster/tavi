import { DEFAULT_WORKSPACE_ID } from "@tavi/contracts";
import { useT } from "../../lib/i18n.js";
import { withParts } from "../../ui/with-parts.js";
import { settingsViewFor, type SettingsView } from "../shell/route.js";
import { SidebarFrame } from "../shell/SidebarFrame.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { SettingsList, type SettingsWaiting } from "./SettingsList.js";
import type { OpenSettings } from "./SettingsLink.js";

/**
 * Settings' own nav, in the left column the chats list holds elsewhere. A phone has none: there the overview is the
 * list, and each page has a way back to it (`SettingsPage`).
 */
export function SettingsNav({
  view,
  ideas = false,
  accounts = false,
  known = true,
  waiting,
  onOpen,
  onCollapse,
}: {
  readonly view: SettingsView;
  /** The owner offers Ideas. */
  readonly ideas?: boolean;
  /** People sign in to this Tavi. */
  readonly accounts?: boolean;
  /** Whose page this is has been read: until then nothing is listed, rather than a member's pages to an admin. */
  readonly known?: boolean;
  readonly waiting?: SettingsWaiting;
  readonly onOpen: OpenSettings;
  readonly onCollapse?: (() => void) | undefined;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const admin = useAdmin();
  return (
    <SidebarFrame panel="settings" className="settings-nav" onCollapse={onCollapse}>
      {known ? (
        <SettingsList
          view={settingsViewFor(view, admin)}
          offer={{ admin, accounts, ideas }}
          {...(waiting === undefined ? {} : { waiting })}
          withOverview
          onOpen={onOpen}
        />
      ) : null}
      {/* Most people have the one workspace, and need not know there is such a thing. */}
      {workspaceId === DEFAULT_WORKSPACE_ID ? null : (
        <p className="scope meta-sm center-nav-foot">
          {withParts(t("settings.nav.workspace"), { workspaceId: <code>{workspaceId}</code> })}
        </p>
      )}
    </SidebarFrame>
  );
}

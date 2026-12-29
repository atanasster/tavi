import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { HOUSEHOLD_GROUPS, SETTINGS_GROUPS, SETTINGS_VIEWS, settingsViewFor, type SettingsView } from "../shell/route.js";
import { SidebarFrame } from "../shell/SidebarFrame.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { useCurrentNavInView } from "../../ui/useCurrentNavInView.js";
import { withParts } from "../../ui/with-parts.js";
import { AskingDot } from "../shell/AskingDot.js";

/**
 * Settings' own nav, in the left column the chats list holds elsewhere: the
 * views in their groups. It wears the Command Center nav's classes, so it
 * looks the same and, on a phone, becomes the same strip of tabs.
 */
export function SettingsNav({
  view: named,
  ideas = false,
  accounts = false,
  known = true,
  asking = 0,
  onView,
  onMemory,
  onCollapse,
}: {
  readonly view: SettingsView;
  /** The owner offers Ideas: Settings → Ideas is listed. */
  readonly ideas?: boolean;
  /** People sign in to this Tavi: what is one's own is listed apart from what is the household's. */
  readonly accounts?: boolean;
  /** Whose page this is has been read: until then nothing is listed, rather than a member's views to an admin. */
  readonly known?: boolean;
  /** How many devices ask to be added: Hardware wears a dot. */
  readonly asking?: number;
  readonly onView: (view: SettingsView) => void;
  /** Opens what Tavi remembers of this person, in the Command Center; not listed when absent. */
  readonly onMemory?: (() => void) | undefined;
  readonly onCollapse?: (() => void) | undefined;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const admin = useAdmin();
  const view = settingsViewFor(named, admin);
  useCurrentNavInView(view);
  const label = (value: SettingsView): string => SETTINGS_VIEWS.find((item) => item.value === value)?.label ?? value;
  return (
    <SidebarFrame panel="settings" className="center-nav settings-nav" onCollapse={onCollapse}>
      {(!known ? [] : accounts ? HOUSEHOLD_GROUPS : SETTINGS_GROUPS).map((group) => {
        const views = group.views.filter((value) => settingsViewFor(value, admin) === value && (ideas || value !== "ideas"));
        return views.length === 0 ? null : (
          <section key={group.label} className="settings-nav-group">
            <h3 className="settings-nav-heading">{group.label}</h3>
            <ul className="center-nav-list list-reset">
              {views.map((value) => (
                <li key={value}>
                  <Button
                    variant="bare"
                    className="center-nav-item"
                    aria-current={value === view ? "page" : undefined}
                    onClick={() => onView(value)}
                  >
                    <span className="center-nav-label">{label(value)}</span>
                    {value === "hardware" ? <AskingDot count={asking} /> : null}
                  </Button>
                </li>
              ))}
              {onMemory !== undefined && views.includes("account") ? (
                <li>
                  <Button variant="bare" className="center-nav-item" onClick={onMemory}>
                    <span className="center-nav-label">{t("settings.nav.memory")}</span>
                  </Button>
                </li>
              ) : null}
            </ul>
          </section>
        );
      })}
      <p className="scope meta-sm center-nav-foot">{withParts(t("settings.nav.workspace"), { workspaceId: <code>{workspaceId}</code> })}</p>
    </SidebarFrame>
  );
}

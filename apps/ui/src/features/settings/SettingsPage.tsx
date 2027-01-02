import { useEffect, useRef, type ReactNode } from "react";

import { usePhone } from "../../hooks/page.js";
import { useT } from "../../lib/i18n.js";
import { Notice, PageHead } from "../../ui/Parts.js";
import { ConnectedApps, type AppsWhere } from "../apps/ConnectedApps.js";
import { IncomingAddress } from "../apps/IncomingAddress.js";
import { IdeasSettings } from "../ideas/IdeasSettings.js";
import type { AccountActions } from "../shell/account.js";
import { SETTINGS_VIEWS, settingsSubLabel, settingsViewFor, type SettingsView } from "../shell/route.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { Abilities } from "./Abilities.js";
import { Access } from "./Access.js";
import { Advanced } from "./Advanced.js";
import { WebBrowserSettings } from "./BrowserSettings.js";
import { CredentialsSettings } from "./CredentialsSettings.js";
import { FlightsSettings } from "./FlightsSettings.js";
import { Hardware } from "./Hardware.js";
import { SoloAccount } from "./HomeDefaults.js";
import { InstructionsSettings } from "./InstructionsSettings.js";
import { MemberThings } from "./MemberThings.js";
import { MemorySettings } from "./MemorySettings.js";
import { ModelBrowser } from "./ModelBrowser.js";
import { MyAccount } from "./MyAccount.js";
import { People, PeopleOnChannels } from "./People.js";
import { PermissionsSettings } from "./PermissionsSettings.js";
import { PluginsSettings } from "./PluginsSettings.js";
import { PricesSettings } from "./PricesSettings.js";
import { SettingsUp, type OpenSettings } from "./SettingsLink.js";
import type { SettingsWaiting } from "./SettingsList.js";
import { SettingsOverview } from "./SettingsOverview.js";
import { usePointedSetting } from "./use-pointed-setting.js";
import { VideoSettings } from "./VideoSettings.js";
import { WebSearchSettings } from "./WebSearchSettings.js";
import { CommandDetails } from "./CommandDetails.js";

/** The pages of Settings, under the one route they belong to; the list of them is in the left column (`SettingsNav`). */
export function Settings({
  view: named,
  sub: namedSub,
  isUnknown = false,
  find,
  addDevice,
  addPerson,
  ruleId,
  apps = {},
  onApps = () => undefined,
  onOpen = () => undefined,
  onOpenTask,
  onMemory = () => undefined,
  onOpenRoutine,
  onModelsChanged,
  onReset,
  onRunSetup,
  onPluginOff,
  pluginRevision = 0,
  connected = true,
  ideas = false,
  memory = true,
  hardware = true,
  asking = 0,
  waiting,
  account,
  onAccountChanged = () => undefined,
}: {
  readonly view: SettingsView;
  /** The page under it: one of `SETTINGS_SUBS`, or the id of a device or a person. */
  readonly sub?: string | undefined;
  /** The address named a page that Settings has not. */
  readonly isUnknown?: boolean;
  /** The setting that a search found: its page points it out. */
  readonly find?: { readonly name: string } | undefined;
  /** Home devices is opened to add one, and which time that was asked for. */
  readonly addDevice?: number | undefined;
  /** The same of a person on People. */
  readonly addPerson?: number | undefined;
  /** A rule Permissions points out: the one an approval's "Always" row linked to. */
  readonly ruleId?: string | undefined;
  /** Where Apps is (an app, its connect sheet), and how to go elsewhere in it. */
  readonly apps?: AppsWhere;
  readonly onApps?: (where: AppsWhere) => void;
  /** Opens another page of Settings. */
  readonly onOpen?: OpenSettings;
  /** Opens a chat in place, from an app's Recent activity. */
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  /** Opens what Tavi remembers, in the Center. */
  readonly onMemory?: () => void;
  /** Opens a routine's page in Schedule. */
  readonly onOpenRoutine?: (routineId: string) => void;
  /**
   * Leaving Models may have moved the workspace's default, which the footer
   * strip names: it is re-read rather than left to disagree with this view
   * until the page is reloaded.
   */
  readonly onModelsChanged?: () => void;
  /** The owner accepted a reset: the page starts over once it is back. */
  readonly onReset?: () => void;
  /** *Go through setup again*: every Welcome step, done ones included; absent where the owner offers no setup. */
  readonly onRunSetup?: (() => void) | undefined;
  /** Plugins disabled or rejected a version of a plugin: its status lines leave the chats. */
  readonly onPluginOff?: (pluginId: string) => void;
  /** The Center feed's `plugin` revision, which Apps re-reads its list on. */
  readonly pluginRevision?: number;
  /** What the owner offers is known: it answers. */
  readonly connected?: boolean;
  /** What the owner offers: Ideas, a memory, small devices. */
  readonly ideas?: boolean;
  readonly memory?: boolean;
  readonly hardware?: boolean;
  /** How many devices ask to be added, and how many things wait on each page, for an admin. */
  readonly asking?: number;
  readonly waiting?: SettingsWaiting;
  /** People sign in to this Tavi: there are Access, and people and an account of one's own. */
  readonly account?: AccountActions | undefined;
  /** What the page says of its person may be another now: it reads them again. */
  readonly onAccountChanged?: () => void;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const admin = useAdmin();
  const phone = usePhone();
  const view = settingsViewFor(named, admin);
  // A page under one that is not this person's is not theirs either.
  const sub = view === named ? namedSub : undefined;
  const accounts = account !== undefined;
  const offer = { admin, accounts, ideas };
  usePointedSetting(find);
  // The link that was followed is often gone with the page it was on: the keyboard goes on from the new page.
  const at = `${view}/${sub ?? ""}`;
  const shown = useRef(at);
  useEffect(() => {
    if (shown.current === at) return;
    shown.current = at;
    if (find === undefined && document.activeElement === document.body) document.getElementById("main")?.focus({ preventScroll: true });
  }, [at, find]);
  const wasModels = useRef(view === "models");
  useEffect(() => {
    // Only on the way out of Models, so browsing the other two costs no read.
    if (wasModels.current && view !== "models") onModelsChanged?.();
    wasModels.current = view === "models";
  }, [view, onModelsChanged]);

  const under = settingsSubLabel(view, sub);
  const page = (): ReactNode => {
    switch (view) {
      case "overview":
        return (
          <SettingsOverview
            key={workspaceId}
            offer={offer}
            hardware={hardware}
            asking={asking}
            isUnknown={isUnknown}
            {...(waiting === undefined ? {} : { waiting })}
            onOpen={onOpen}
            onApp={(appId) => onApps({ appId })}
          />
        );
      case "account":
        return account === undefined ? <SoloAccount key={workspaceId} /> : <MyAccount account={account} onChanged={onAccountChanged} />;
      case "memory":
        return <MemorySettings key={workspaceId} offered={memory} connected={connected} onOpen={onOpen} onMemory={onMemory} />;
      case "people":
        return account === undefined ? (
          <PeopleOnChannels key={workspaceId} onOpen={onOpen} />
        ) : (
          <People key={sub ?? ""} account={account} personId={sub} add={addPerson} onOpen={onOpen} />
        );
      case "hardware":
        return admin ? <Hardware key={workspaceId} sub={sub} add={addDevice} onOpen={onOpen} /> : <MemberThings key={workspaceId} />;
      case "access":
        return accounts ? (
          <Access />
        ) : (
          <section className="settings settings-column">
            <PageHead className="settings-head" title={t("settings.access.title")} />
            <p className="setting-help">{t("settings.devices.hubOff")}</p>
            <CommandDetails of={t("settings.access.title")} command="tavi hub on" />
          </section>
        );
      case "models":
        return <ModelBrowser providerId={sub} onOpen={onOpen} />;
      case "instructions":
        // Keyed by workspace: the editor's draft belongs to one workspace's prompt,
        // and a switch must remount rather than carry it across.
        return <InstructionsSettings key={workspaceId} onOpenRoutine={onOpenRoutine} />;
      case "abilities":
        return sub === "web-search" ? (
          <WebSearchSettings key={workspaceId} />
        ) : sub === "browser" ? (
          <WebBrowserSettings key={workspaceId} household={accounts} />
        ) : sub === "flights" ? (
          <FlightsSettings key={workspaceId} />
        ) : sub === "prices" ? (
          <PricesSettings />
        ) : sub === "video" ? (
          <VideoSettings key={workspaceId} />
        ) : sub === "ideas" ? (
          ideas ? (
            <IdeasSettings key={workspaceId} />
          ) : (
            <Notice>{t(connected ? "settings.page.noIdeas" : "shell.page.waiting")}</Notice>
          )
        ) : (
          <Abilities key={workspaceId} ideas={ideas} onOpen={onOpen} />
        );
      case "apps":
        return sub === "incoming" ? (
          <IncomingAddress key={workspaceId} />
        ) : (
          <ConnectedApps
            key={workspaceId}
            revision={pluginRevision}
            where={{ ...apps, discover: sub === "discover" }}
            onWhere={onApps}
            onOpenTask={onOpenTask}
            onOpen={onOpen}
          />
        );
      case "permissions":
        return <PermissionsSettings key={workspaceId} highlight={ruleId} />;
      case "advanced":
        return sub === "plugins" ? (
          <PluginsSettings workspaceId={workspaceId} onPluginOff={onPluginOff} onOpen={onOpen} />
        ) : sub === "keys" ? (
          <CredentialsSettings />
        ) : (
          <Advanced key={workspaceId} household={accounts} onOpen={onOpen} onRunSetup={onRunSetup} onReset={onReset} />
        );
    }
  };
  // Up a page; on a phone, which has no list beside the page, from the others to the list too. An app's page, a device's,
  // a person's and a provider's have their own.
  const hasOwnUp = apps.appId !== undefined || ((view === "hardware" || view === "people" || view === "models") && sub !== undefined);
  const up = under !== undefined ? view : phone && view !== "overview" && !hasOwnUp ? "overview" : undefined;
  return (
    <>
      {up === undefined ? null : (
        <SettingsUp
          to={[up]}
          label={up === "overview" ? t("settings.overview.title") : SETTINGS_VIEWS.find(({ value }) => value === up)?.label}
          onOpen={onOpen}
        />
      )}
      {page()}
    </>
  );
}

import { useEffect, useRef, useState } from "react";

import type { AppHealth, ConnectableApp } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { Empty } from "../../ui/Empty.js";
import { LoadState, PageHead, PageNote, SearchField } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, LinkRow } from "../../ui/SettingRow.js";
import { CommandDetails } from "../settings/CommandDetails.js";
import { mcpActions } from "../settings/plugins-api.js";
import { SettingsLink, type OpenSettings } from "../settings/SettingsLink.js";
import { ANNOUNCER_ID } from "../shell/a11y.js";
import { AppLink } from "../shell/AppLink.js";
import { appsPath } from "../shell/route.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { AppDetail } from "./AppDetail.js";
import { AppIcon } from "./AppIcon.js";
import { AppRooms } from "./AppRooms.js";
import { appActions } from "./apps-api.js";
import { Discover } from "./Discover.js";
import {
  accountsLine,
  appMatches,
  GROUP_TITLES,
  groupApps,
  HEALTH_BADGE,
  healthChanges,
  nextSignInLine,
  primaryRepair,
  repairDetail,
  sharingLine,
} from "./model.js";

/**
 * Settings → Apps: the apps the owner holds, channels among them, the catalog to add more, and each app's page. All of
 * it is drawn from the owner's read model only, so an app a plugin adds appears here with no change to the page.
 */

export interface AppsWhere {
  /** The catalog: "Find an app". */
  readonly discover?: boolean | undefined;
  readonly appId?: string | undefined;
  readonly connect?: boolean | undefined;
  /** The page of its channel's rooms. */
  readonly rooms?: boolean | undefined;
  /** The catalog's search, filled in when it opens at an entry (a chat's *Add and connect*). */
  readonly query?: string | undefined;
}

/** The plugin an old link names: `?review=<pluginId>` (Center notices, `mcpReviewPath`). */
function reviewQuery(): string | undefined {
  try {
    return new URLSearchParams(window.location.search).get("review") ?? undefined;
  } catch {
    return undefined;
  }
}

/** The link is used once: its query leaves the address, so going back reaches the list. */
function dropReviewQuery(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("review");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // An address that cannot be rewritten keeps its query; the review is still used once.
  }
}

export function ConnectedApps({
  where,
  onWhere,
  onOpenTask,
  onOpen,
  revision = 0,
}: {
  readonly where: AppsWhere;
  readonly onWhere: (where: AppsWhere) => void;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  /** Opens another page of Settings: People, for who may write on a channel. */
  readonly onOpen: OpenSettings;
  /** The Center feed's `plugin` revision: an install or removal elsewhere re-reads the list. */
  readonly revision?: number;
}) {
  const [review, setReview] = useState(reviewQuery);
  // The app whose review opens with its page, and only that app.
  const [reviewFor, setReviewFor] = useState<{ readonly appId: string; readonly pluginId: string }>();
  const [connectFor, setConnectFor] = useState<{ readonly accountId?: string; readonly addAccount?: boolean }>({});
  // An app switched to its other way in keeps its id: its page is drawn anew, from what is there now.
  const [switches, setSwitches] = useState(0);
  // What taking an app out had to say: its page is gone, so the list says it.
  const [left, setLeft] = useState<string>();
  const { appId } = where;
  if (appId !== undefined && where.rooms === true) return <AppRooms key={appId} appId={appId} onApp={() => onWhere({ appId })} />;
  if (appId !== undefined) {
    return (
      <AppDetail
        key={`${appId}:${String(switches)}`}
        appId={appId}
        connecting={where.connect === true ? connectFor : undefined}
        review={reviewFor?.appId === appId ? reviewFor.pluginId : undefined}
        onConnect={(connect) => {
          setConnectFor(connect ?? {});
          onWhere({ appId, connect: connect !== undefined });
        }}
        onRooms={() => onWhere({ appId, rooms: true })}
        onOpenTask={onOpenTask}
        onOpen={onOpen}
        onOpenApp={(opened) => {
          setConnectFor({});
          setSwitches((count) => count + 1);
          onWhere({ appId: opened, connect: true });
        }}
        onGone={(said) => {
          setReviewFor(undefined);
          setLeft(said);
          onWhere({});
        }}
      />
    );
  }
  if (where.discover === true)
    return (
      <Discover
        initialQuery={where.query}
        onOpenApp={(opened, { connect = false, review: reviewed } = {}) => {
          setConnectFor({});
          setReviewFor(reviewed === undefined ? undefined : { appId: opened, pluginId: reviewed });
          onWhere({ appId: opened, connect });
        }}
      />
    );
  return (
    <AppList
      revision={revision}
      review={review}
      onReview={(opened, pluginId) => {
        setReview(undefined);
        dropReviewQuery();
        setReviewFor({ appId: opened, pluginId });
        onWhere({ appId: opened });
      }}
      left={left}
      onOpenApp={(opened) => {
        setLeft(undefined);
        onWhere({ appId: opened });
      }}
      onOpen={onOpen}
    />
  );
}

/** How many apps make the list worth searching. */
const APPS_SEARCH_FROM = 8;

function AppList({
  revision,
  review,
  left,
  onReview,
  onOpenApp,
  onOpen,
}: {
  readonly revision: number;
  readonly review: string | undefined;
  /** What an app just taken out had to say. */
  readonly left: string | undefined;
  readonly onReview: (appId: string, pluginId: string) => void;
  readonly onOpenApp: (appId: string) => void;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  // A plugin installed or removed elsewhere shows here without a reload.
  const { data, error, loading, reload } = useLoaded(() => appActions.list(client, workspaceId), [revision]);
  const { busy, note, tone, run, say } = useAction(reload);
  useEffect(() => say(left), [say, left]);
  const [query, setQuery] = useState("");
  const [pausing, setPausing] = useState(false);
  const apps = data?.apps ?? [];
  // A health change is said once, through the page's one live region; the first read says nothing.
  const healths = useRef<ReadonlyMap<string, AppHealth> | undefined>(undefined);
  useEffect(() => {
    if (data === undefined) return;
    const said = healthChanges(healths.current, data.apps);
    healths.current = new Map(data.apps.map((app) => [app.appId, app.health]));
    const region = said.length === 0 ? null : document.getElementById(ANNOUNCER_ID);
    if (region !== null) region.textContent = `${said.join(". ")}.`;
  }, [data]);
  // An old link names a plugin: its app's page opens, with that review.
  useEffect(() => {
    if (review === undefined) return;
    const app = apps.find((candidate) => candidate.source.pluginIds.includes(review));
    if (app !== undefined) onReview(app.appId, review);
  }, [review, apps, onReview]);
  const shown = groupApps(apps.filter((app) => appMatches(app, query)));
  const pausable = apps.some((app) => app.source.kind === "mcp" && app.health !== "off");
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("apps.page.title")} description={t("apps.page.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data !== undefined && apps.length === 0 ? <Empty>{t("apps.list.empty")}</Empty> : null}
      {apps.length < APPS_SEARCH_FROM ? null : (
        <SearchField value={query} placeholder={t("apps.list.search")} label={t("apps.list.search")} onChange={setQuery} />
      )}
      {apps.length > 0 && shown.length === 0 ? <Empty>{t("apps.list.noMatch", { query })}</Empty> : null}
      {shown.map(({ group, apps: members }) => (
        <SettingGroup key={group} title={t(GROUP_TITLES[group])}>
          {members.map((app) => (
            <AppRow key={app.appId} app={app} onOpen={() => onOpenApp(app.appId)} />
          ))}
        </SettingGroup>
      ))}
      <SettingGroup title={t("apps.list.more")}>
        <SettingsLink to={["apps", "discover"]} label={translateCore("nav.apps.discover")} help={t("apps.discover.help")} onOpen={onOpen} />
        <SettingsLink to={["apps", "incoming"]} label={translateCore("nav.apps.incoming")} help={t("apps.incoming.help")} onOpen={onOpen} />
        {pausable ? (
          <ActionRow
            label={t("apps.pause.title")}
            help={t("apps.pause.help")}
            busy={busy !== undefined}
            deeds={[{ label: t("apps.pause.action"), asks: true, onPress: () => setPausing(true) }]}
            details={<CommandDetails of={t("apps.pause.title")} command="tavi mcp off" />}
          />
        ) : null}
      </SettingGroup>
      {pausing ? (
        <Confirm
          title={t("apps.pause.confirmTitle")}
          message={t("apps.pause.confirm")}
          action={t("apps.pause.confirmAction")}
          onClose={() => setPausing(false)}
          onConfirm={() => run("mcp:off", async () => mapOutcome(await mcpActions.off(client), () => t("apps.pause.done")))}
        />
      ) : null}
    </section>
  );
}

function AppRow({ app, onOpen }: { readonly app: ConnectableApp; readonly onOpen: () => void }) {
  const t = useT();
  const timeZone = useTimeZone();
  const repair = primaryRepair(app);
  const accounts = accountsLine(app);
  // What is wrong comes first; an account named like its app (a channel's) says nothing the name does not.
  const about =
    app.health === "ready" || repair === undefined
      ? [accounts === app.name || app.accounts.length === 0 ? app.summary : accounts, nextSignInLine(app, timeZone)]
      : [repairDetail(repair)];
  return (
    <LinkRow
      icon={<AppIcon category={app.category} icon={app.icon} />}
      label={app.name}
      help={about.filter((line) => line !== undefined && line !== "").join(" · ")}
      value={app.health === "ready" ? sharingLine(app) : t(HEALTH_BADGE[app.health].textKey)}
      link={(className, children) => (
        <AppLink className={className} href={appsPath({ appId: app.appId })} onFollow={onOpen}>
          {children}
        </AppLink>
      )}
    />
  );
}

import { useEffect, useState } from "react";

import type { AppCategory, CatalogEntry, CatalogRef, ConnectableApp } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { mapOutcome, type Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Empty } from "../../ui/Empty.js";
import { Icon } from "../../ui/Icon.js";
import { LoadState, PageHead, PageNote, SearchField } from "../../ui/Parts.js";
import { AddServerForm, DiscoverPanel } from "../settings/McpServers.js";
import { mcpActions } from "../settings/plugins-api.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { useWorkspace } from "../shell/Workspace.js";
import { AppIcon } from "./AppIcon.js";
import { appActions, type PreviewRef } from "./apps-api.js";
import { ChannelSheet } from "./ChannelSheet.js";
import { ConnectSheet, type ConnectedAccount } from "./ConnectSheet.js";
import { CATEGORY_WORDS } from "./model.js";

/**
 * *Find an app*: every app Tavi knows how to connect, by what it is for. A press shows what the app would do and
 * asks what setting it up needs; nothing is added until that is done. A server of somebody else's, from the public
 * registry or by its address, is added by its own button, each of its tools reviewed before Tavi may use it. A plain
 * visit sends nothing out.
 */

/** The order the kinds are listed in: what a home connects first comes first. */
const CATEGORY_ORDER: readonly AppCategory[] = [
  "chat",
  "calendar",
  "email",
  "tasks",
  "notes",
  "files",
  "home",
  "business",
  "search",
  "dev",
  "other",
];

/** How long typing settles before the catalog is asked again. */
const SEARCH_SETTLE_MS = 350;

/** The sheet that is open: an app as it would be, or a channel by its keys. */
type Sheet =
  | { readonly kind: "app"; readonly app: ConnectableApp; readonly entry: PreviewRef }
  | { readonly kind: "channel"; readonly providerId: string; readonly name: string };

const canPreview = (ref: CatalogRef): ref is PreviewRef => ref.kind === "preset" || ref.kind === "channel";

export function Discover({
  initialQuery = "",
  onOpenApp,
}: {
  readonly initialQuery?: string | undefined;
  readonly onOpenApp: (appId: string, how?: { readonly connect?: boolean; readonly review?: string }) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const names = useChannelNames();
  const [typed, setTyped] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  // Tavi's own entries come from the owner's catalog, filtered here; the registry is searched by its own panel below.
  const { data, error, loading, reload } = useLoaded(() => appActions.catalog(client, workspaceId, ""));
  const { busy: running, note, tone, run } = useAction(reload);
  const busy = running !== undefined;
  const [sheet, setSheet] = useState<Sheet>();
  const words = query.trim().toLowerCase();
  const entries = (data?.catalog.sections ?? [])
    .filter((section) => section.section !== "registry")
    .flatMap((section) => section.entries)
    .filter((entry) => words === "" || `${entry.name} ${entry.summary}`.toLowerCase().includes(words));
  const kinds = CATEGORY_ORDER.map((category) => ({ category, entries: entries.filter((entry) => entry.category === category) })).filter(
    (kind) => kind.entries.length > 0,
  );

  const show = async (entry: PreviewRef): Promise<Outcome<undefined>> => {
    const shown = await appActions.preview(client, workspaceId, entry);
    if (shown.ok) setSheet({ kind: "app", app: shown.value.app, entry });
    return mapOutcome(shown, () => undefined);
  };
  const press = (entry: CatalogEntry): void => {
    const { ref } = entry;
    if (entry.installed && entry.appId !== undefined) return onOpenApp(entry.appId);
    // A channel set up with keys has a sheet of its own: its keys typed and tested, then the person paired.
    if (ref.kind === "channel" && entry.auth !== "oauth")
      return setSheet({ kind: "channel", providerId: ref.providerId, name: entry.name });
    if (canPreview(ref)) void run(`show:${entry.name}`, () => show(ref), { reload: false });
  };
  // A server added here opens on the app the owner made of it, found by its plugin id.
  const addServer = async (slug: string, form: Parameters<typeof mcpActions.add>[2]): Promise<boolean> => {
    let pluginId: string | undefined;
    await run("mcp:add", async () => {
      const added = await mcpActions.addServer(client, slug, form);
      if (!added.ok) return added;
      pluginId = added.value.pluginId;
      return { ok: true, value: added.value.message };
    });
    if (pluginId === undefined) return false;
    const listed = await appActions.list(client, workspaceId);
    const app = listed.ok
      ? listed.value.apps.find((candidate) => pluginId !== undefined && candidate.source.pluginIds.includes(pluginId))
      : undefined;
    // One with nothing to sign in to goes straight to the review of its tools.
    if (app !== undefined) onOpenApp(app.appId, app.auth.kind === "none" ? { review: pluginId } : { connect: true });
    return true;
  };
  const connected = ({ appId }: ConnectedAccount, review?: string): void => {
    names.refresh();
    onOpenApp(appId, review === undefined ? {} : { review });
  };
  return (
    <section className="settings settings-column apps-discover">
      <PageHead className="settings-head" title={translateCore("nav.apps.discover")} description={t("apps.discover.about")} />
      <SearchField value={typed} placeholder={t("apps.discover.search")} label={t("apps.discover.search")} onChange={setTyped} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data !== undefined && kinds.length === 0 ? <Empty>{t("apps.discover.noMatch", { query })}</Empty> : null}
      {kinds.map(({ category, entries: members }) => (
        <section key={category} aria-labelledby={`apps-kind-${category}`} className="setting-group">
          <h2 id={`apps-kind-${category}`}>{t(CATEGORY_WORDS[category])}</h2>
          <ul className="setting-rows list-reset apps-catalog">
            {members.map((entry) => (
              <li key={`${entry.ref.kind}:${entry.name}`}>
                <CatalogRow entry={entry} busy={busy} onPress={() => press(entry)} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      <section aria-labelledby="apps-registry" className="setting-group">
        <h2 id="apps-registry">{t("apps.discover.registry")}</h2>
        <p className="setting-help">{t("apps.discover.registryNote")}</p>
        <DiscoverPanel busy={busy} onAdd={addServer} />
        <details className="apps-by-address">
          <summary className="disclosure">{t("apps.discover.byAddress")}</summary>
          <AddServerForm busy={busy} onAdd={addServer} />
        </details>
      </section>
      {sheet === undefined ? null : sheet.kind === "app" ? (
        <ConnectSheet
          key={sheet.entry.kind === "preset" ? sheet.entry.id : sheet.entry.providerId}
          client={client}
          workspaceId={workspaceId}
          app={sheet.app}
          entry={sheet.entry}
          onOtherWay={(preset) => show({ kind: "preset", id: preset })}
          onClose={() => {
            setSheet(undefined);
            reload();
          }}
          onConnected={connected}
          {...(sheet.entry.kind === "preset" ? { onReview: (done) => connected(done, done.accountId) } : {})}
        />
      ) : (
        <ChannelSheet
          client={client}
          workspaceId={workspaceId}
          providerId={sheet.providerId}
          name={sheet.name}
          onClose={() => setSheet(undefined)}
          onDone={(connectionId) => {
            setSheet(undefined);
            void appActions.list(client, workspaceId).then((listed) => {
              const app = listed.ok
                ? listed.value.apps.find(({ accounts }) => accounts.some(({ accountId }) => accountId === connectionId))
                : undefined;
              if (app === undefined) reload();
              else connected({ appId: app.appId, accountId: connectionId });
            });
          }}
        />
      )}
    </section>
  );
}

/** One app of the catalog: the whole row opens it, or what it would be. */
function CatalogRow({ entry, busy, onPress }: { readonly entry: CatalogEntry; readonly busy: boolean; readonly onPress: () => void }) {
  const t = useT();
  const there = entry.installed && entry.appId !== undefined;
  return (
    <Button
      variant="bare"
      className="setting-row setting-link"
      disabled={busy}
      aria-haspopup={there ? undefined : "dialog"}
      onClick={onPress}
    >
      <AppIcon category={entry.category} icon={entry.icon} />
      <span className="setting-words">
        <span className="setting-name">{entry.name}</span>
        <span className="setting-help">{entry.summary}</span>
      </span>
      {there ? <span className="setting-value">{t(entry.notSetUp === true ? "apps.health.notSetUp" : "apps.discover.added")}</span> : null}
      <Icon name="chevron-down" />
    </Button>
  );
}

import { useCallback, useState } from "react";

import { signsIn, type AppAccountView, type AppRepair, type ConnectableApp } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { usePoll } from "../../hooks/use-poll.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ValueRow } from "../../ui/SettingRow.js";
import { SwitchField } from "../../ui/SwitchField.js";
import { load, request } from "../settings/channels-api.js";
import { CommandDetails } from "../settings/CommandDetails.js";
import { McpLogsModal, McpReviewModal } from "../settings/McpServers.js";
import { mcpActions, pluginActions } from "../settings/plugins-api.js";
import { SettingsUp, type OpenSettings } from "../settings/SettingsLink.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { useWorkspace } from "../shell/Workspace.js";
import { AccountRows, Option } from "./AccountRows.js";
import { AppIcon } from "./AppIcon.js";
import { appActions } from "./apps-api.js";
import {
  channelAccountOf,
  ChannelDialogs,
  ChannelRows,
  connectionTrouble,
  setConnectionEnabled,
  useActivityWords,
  type ChannelAccountView,
  type ChannelDialog,
} from "./ChannelAccount.js";
import { ChannelSheet } from "./ChannelSheet.js";
import { ConnectSheet } from "./ConnectSheet.js";
import {
  authorsWords,
  groupOf,
  GROUP_TITLES,
  isolationWords,
  keptByWords,
  lendingAccess,
  pageFix,
  rawDetail,
  repairDetail,
  repairsOf,
  repairTitle,
  testedWords,
  type PageFix,
} from "./model.js";
import { RecentActivity } from "./RecentActivity.js";
import { SettingsDialog } from "./SettingsForm.js";
import { ToolDecisions } from "./ToolDecisions.js";
import { useSwitchWay } from "./use-switch-way.js";

/**
 * One app's page: what to put right first, then each account it is connected with, what Tavi may do with it, what it
 * did, and where its data goes. A channel's own settings stand on it too. Drawn from the owner's read model alone, so
 * any app shows here the same way.
 */

/** What a site profile lets Tavi do there, in a few words. */
const SITE_MODE_WORDS: Readonly<Record<"read" | "assist-only" | "stage" | "none" | "person-opens", UiKey>> = {
  read: "apps.site.read",
  "assist-only": "apps.site.assistOnly",
  stage: "apps.site.stage",
  none: "apps.site.none",
  "person-opens": "apps.site.personOpens",
};

/** The lending question, by what the account's tools do. */
const LEND_MESSAGE = { read: "apps.lend.messageRead", change: "apps.lend.messageChange", send: "apps.lend.messageSend" } as const;

/** What a repair's button says: the row's name has the rest. */
const FIX_WORDS: Readonly<Record<PageFix, UiKey>> = {
  connect: "apps.fix.connect",
  review: "apps.fix.review",
  enable: "apps.fix.enable",
  test: "apps.fix.test",
  sharing: "apps.fix.sharing",
  settings: "apps.fix.settings",
  connection: "apps.fix.settings",
};

/** A key that is missing or refused is given, not signed in with. */
const fixWord = (app: ConnectableApp, repair: AppRepair, how: PageFix): UiKey =>
  how === "connect" && repair.kind === "finish-setup" && app.auth.kind === "api-key" ? "apps.fix.setup" : FIX_WORDS[how];

/** How often a channel is read again while its page is open: it stops and starts by itself. */
const CHANNEL_REFRESH_MS = 15_000;

/** The dialog open over the page, and whose it is. */
type Open =
  | { readonly kind: "review" | "logs"; readonly pluginId: string }
  | { readonly kind: "disconnect" | "lend" | "settings"; readonly accountId: string }
  | { readonly kind: "channel"; readonly accountId: string; readonly dialog: ChannelDialog }
  | { readonly kind: "add-channel"; readonly providerId: string }
  | { readonly kind: "remove" };

export function AppDetail({
  appId,
  connecting,
  review,
  onConnect,
  onRooms,
  onOpenTask,
  onOpen,
  onOpenApp,
  onGone,
}: {
  readonly appId: string;
  /** The connect sheet is open (`/connect`), for this account or a new one. */
  readonly connecting: { readonly accountId?: string | undefined; readonly addAccount?: boolean } | undefined;
  /** A plugin whose review opens on arrival (an old Center link's `?review=`). */
  readonly review?: string | undefined;
  readonly onConnect: (connect: { readonly accountId?: string; readonly addAccount?: boolean } | undefined) => void;
  /** Opens the page of its channel's rooms. */
  readonly onRooms: () => void;
  /** Opens a chat in place; absent, its link loads the page. */
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onOpen: OpenSettings;
  /** Opens another app's page, connecting: the one that took this one's place. */
  readonly onOpenApp: (appId: string) => void;
  /** The app is no longer there, with what taking it out had to say. */
  readonly onGone: (said: string | undefined) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const names = useChannelNames();
  const shown = useLoaded(() => appActions.show(client, appId, workspaceId));
  const app = shown.data?.app;
  const isChannel = app?.source.kind === "channel";
  const channels = useLoaded(() => load(client, workspaceId, false), [], { enabled: isChannel });
  const reload = useCallback(() => {
    shown.reload();
    channels.reload();
  }, [shown.reload, channels.reload]);
  usePoll(reload, CHANNEL_REFRESH_MS, { enabled: isChannel }, [reload]);
  const { busy: running, note, tone, run, say } = useAction(reload);
  const busy = running !== undefined;
  const [open, setOpen] = useState<Open | undefined>(review === undefined ? undefined : { kind: "review", pluginId: review });
  const close = (): void => setOpen(undefined);
  const switchWay = useSwitchWay(({ appId: switched }) => onOpenApp(switched));

  const accountNamed = (accountId: string | undefined): AppAccountView | undefined =>
    app?.accounts.find((candidate) => candidate.accountId === accountId);
  const channelOf = (accountId: string): ChannelAccountView | undefined =>
    isChannel ? channelAccountOf(channels.data, accountId) : undefined;

  /** Turns an account on or off; off, it keeps everything. */
  const setOn = (app: ConnectableApp, accountId: string, on: boolean): Promise<void> =>
    run(`${on ? "enable" : "disable"}:${accountId}`, async () => {
      const connection = channelOf(accountId)?.connection;
      if (connection !== undefined)
        return mapOutcome(await request<unknown>(client, setConnectionEnabled(connection, on)), () =>
          t(on ? "apps.detail.turnedOn" : "apps.detail.turnedOff", { app: connection.label }),
        );
      return app.source.kind === "mcp"
        ? mcpActions.setEnabled(client, { id: accountId, name: app.name }, on, workspaceId)
        : pluginActions.setEnabled(client, { id: accountId, name: app.name }, on);
    });
  const test = (app: ConnectableApp, accountId: string, who: string): void =>
    void run(`test:${accountId}`, async () =>
      mapOutcome(await appActions.test(client, workspaceId, app.appId, accountId), (value) => testedWords(who, value)),
    );
  const fix = (app: ConnectableApp, repair: AppRepair, how: PageFix): void => {
    const target = repair.accountId ?? app.accounts[0]?.accountId ?? app.source.pluginIds[0];
    if (how === "connect") return onConnect(repair.accountId === undefined ? {} : { accountId: repair.accountId });
    if (target === undefined) return;
    switch (how) {
      case "review":
        return setOpen({ kind: "review", pluginId: target });
      case "settings":
        return setOpen({ kind: "settings", accountId: target });
      case "connection":
        return setOpen({ kind: "channel", accountId: target, dialog: "settings" });
      case "enable":
        return void setOn(app, target, true);
      case "test":
        return test(app, target, app.name);
      case "sharing":
        return void run(`sharing:${target}`, async () =>
          mapOutcome(await appActions.sharing(client, workspaceId, app.appId, target, "shared"), () =>
            t("apps.detail.sharedAgain", { app: app.name }),
          ),
        );
    }
  };

  return (
    <section className="settings settings-column">
      <SettingsUp to={["apps"]} label={t("apps.page.title")} onOpen={onOpen} />
      <LoadState error={shown.error} reload={reload} loading={shown.loading && app === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {app === undefined ? null : (
        <>
          <PageHead
            className="settings-head"
            title={
              <span className="apps-page-title">
                <AppIcon category={app.category} icon={app.icon} /> {app.name}
              </span>
            }
            description={
              authorsWords(app) && app.summaryByTavi !== true ? (
                <span data-source="author">{t("apps.detail.authorSays", { summary: app.summary })}</span>
              ) : (
                app.summary
              )
            }
          />
          {app.warnings.map((warning) => (
            <Notice key={warning}>{warning}</Notice>
          ))}
          {app.repairs.length === 0 ? null : (
            <SettingGroup title={t(GROUP_TITLES[groupOf(app.health) === "paused" ? "paused" : "needs-you"])}>
              {repairsOf(app).map((repair) => {
                const how = pageFix(app, repair);
                const title = repairTitle(repair);
                const raw =
                  rawDetail(repair) ??
                  (repair.accountId === undefined ? undefined : connectionTrouble(channelOf(repair.accountId)?.connection)) ??
                  accountNamed(repair.accountId)?.lastError?.message;
                return (
                  <ActionRow
                    key={`${repair.kind}:${repair.accountId ?? ""}`}
                    label={title}
                    help={how === undefined ? `${repairDetail(repair)} ${t("apps.fix.onComputer")}` : repairDetail(repair)}
                    busy={busy}
                    deeds={
                      how === undefined
                        ? []
                        : [
                            {
                              label: t(fixWord(app, repair, how)),
                              name: `${t(fixWord(app, repair, how))}: ${title}`,
                              asks: how !== "enable" && how !== "test" && how !== "sharing",
                              onPress: () => fix(app, repair, how),
                            },
                          ]
                    }
                    details={
                      <CommandDetails of={title} command={repair.cli}>
                        {raw}
                      </CommandDetails>
                    }
                  />
                );
              })}
            </SettingGroup>
          )}
          {app.accounts.map((account) => {
            const { accountId } = account;
            const channel = channelOf(accountId);
            const setUp = !app.repairs.some((repair) => repair.kind === "finish-setup" && repair.accountId === accountId);
            const signedOut =
              app.source.kind === "mcp" && app.auth.kind === "oauth" ? account.signedInAt === undefined : account.health === "not-set-up";
            return (
              <SettingGroup
                key={accountId}
                title={app.accounts.length === 1 ? t("apps.detail.account") : (account.identity ?? account.label)}
              >
                <Account
                  app={app}
                  account={account}
                  channel={channel}
                  busy={busy}
                  // A server that signs in to nothing and asks for no keys has nothing to reconnect; a channel's keys are in its settings.
                  onReconnect={app.auth.kind === "none" || account.readOnly ? undefined : () => onConnect({ accountId })}
                  // A key not given yet, or refused, has nothing to test until it is given again.
                  onTest={app.source.kind === "mcp" && setUp ? () => test(app, accountId, account.identity ?? account.label) : undefined}
                  onDisconnect={
                    (signsIn(app.auth) && !signedOut) || (app.source.kind === "mcp" && app.auth.kind !== "oauth" && app.accounts.length > 1)
                      ? () => setOpen({ kind: "disconnect", accountId })
                      : undefined
                  }
                  onLend={() => setOpen({ kind: "lend", accountId })}
                  onSettings={
                    app.settings.length === 0 || isChannel || account.readOnly ? undefined : () => setOpen({ kind: "settings", accountId })
                  }
                  onRooms={onRooms}
                  onDialog={(dialog) => setOpen({ kind: "channel", accountId, dialog })}
                  onOpen={onOpen}
                  reload={reload}
                />
              </SettingGroup>
            );
          })}
          <Ways
            app={app}
            busy={busy}
            // A channel that is no longer installed takes no other account.
            canAdd={
              !isChannel ||
              channels.data === undefined ||
              app.accounts.some((account) => channelOf(account.accountId)?.descriptor !== undefined)
            }
            onAdd={() =>
              signsIn(app.auth)
                ? onConnect({ addAccount: true })
                : setOpen({
                    kind: "add-channel",
                    providerId: channelOf(app.accounts[0]?.accountId ?? "")?.connection.providerId ?? app.appId,
                  })
            }
            onSwitch={(preset) =>
              void run(`switch:${preset}`, async () => mapOutcome(await switchWay.add({ kind: "preset", id: preset }), () => undefined), {
                reload: false,
              })
            }
          />
          {app.sites === undefined || app.sites.length === 0 ? null : (
            <SettingGroup title={t("apps.detail.sites")} about={t("apps.detail.sitesNote")}>
              {app.sites.map((site) => (
                <Option
                  key={site.siteId}
                  label={site.name}
                  help={[
                    `${t(SITE_MODE_WORDS[site.navigate ? site.mode : "person-opens"])} (${site.hosts.join(", ")}).`,
                    site.reason,
                    ...(site.watchable ? [t("apps.detail.siteWatchable")] : []),
                  ].join(" ")}
                  on={site.on}
                  save={async (on) => {
                    const set = await appActions.sites(client, workspaceId, app.appId, site.siteId, on);
                    if (set.ok) reload();
                    return set;
                  }}
                />
              ))}
            </SettingGroup>
          )}
          <ToolDecisions
            tools={app.tools}
            {...(app.source.kind === "mcp"
              ? {
                  onReview: ({ toolId }) => {
                    const pluginId = app.source.pluginIds.find((candidate) => toolId.startsWith(`${candidate}.`));
                    if (pluginId !== undefined) setOpen({ kind: "review", pluginId });
                  },
                }
              : {})}
            onPick={async (tool, target) => {
              const set = await appActions.permission(client, workspaceId, app.appId, tool.toolId, target);
              if (set.ok) reload();
              return set;
            }}
          />
          <RecentActivity appId={app.appId} onOpenTask={onOpenTask} />
          <DataAndPrivacy app={app} />
          <Advanced
            app={app}
            busy={busy}
            canTurnOff={({ accountId, on }) => {
              const channel = channelOf(accountId);
              // A connection whose channel is no longer installed is only removed.
              if (channel !== undefined && channel.descriptor === undefined) return false;
              return channel?.connection.enabled ?? on === true;
            }}
            onReview={(pluginId) => setOpen({ kind: "review", pluginId })}
            onLogs={(pluginId) => setOpen({ kind: "logs", pluginId })}
            onTurnOff={(accountId) => void setOn(app, accountId, false)}
            onRemove={() => setOpen({ kind: "remove" })}
          />
          {connecting === undefined ? null : (
            <ConnectSheet
              client={client}
              workspaceId={workspaceId}
              app={app}
              accountId={connecting.accountId}
              addAccount={connecting.addAccount === true}
              onClose={() => {
                onConnect(undefined);
                reload();
              }}
              onConnected={() => {
                onConnect(undefined);
                reload();
              }}
              {...(app.source.kind === "mcp"
                ? {
                    onReview: ({ accountId }) => {
                      onConnect(undefined);
                      reload();
                      setOpen({ kind: "review", pluginId: accountId });
                    },
                  }
                : {})}
            />
          )}
          {switchWay.dialog}
          <Dialogs
            app={app}
            open={open}
            channel={open?.kind === "channel" ? channelOf(open.accountId) : undefined}
            run={run}
            onSaved={(said) => {
              close();
              say(said);
              names.refresh();
              reload();
            }}
            onClose={close}
            reload={reload}
            onGone={(said) => {
              names.refresh();
              onGone(said);
            }}
          />
        </>
      )}
    </section>
  );
}

/** An account's rows, and its channel's after them. */
function Account({
  channel,
  onRooms,
  onDialog,
  onOpen,
  ...account
}: Omit<Parameters<typeof AccountRows>[0], "said" | "onRemove"> & {
  readonly channel: ChannelAccountView | undefined;
  readonly onRooms: () => void;
  readonly onDialog: (dialog: ChannelDialog) => void;
  readonly onOpen: OpenSettings;
}) {
  const said = useActivityWords(channel?.connection.status);
  return (
    <>
      <AccountRows {...account} said={said} onRemove={channel === undefined ? undefined : () => onDialog("remove")} />
      {channel === undefined ? null : (
        <ChannelRows view={channel} appId={account.app.appId} busy={account.busy} onRooms={onRooms} onDialog={onDialog} onOpen={onOpen} />
      )}
    </>
  );
}

/** Another account beside the ones there, or the same one reached another way. */
function Ways({
  app,
  busy,
  canAdd,
  onAdd,
  onSwitch,
}: {
  readonly app: ConnectableApp;
  readonly busy: boolean;
  readonly canAdd: boolean;
  readonly onAdd: () => void;
  readonly onSwitch: (preset: NonNullable<ConnectableApp["otherWays"]>[number]["preset"]) => void;
}) {
  const t = useT();
  const adds = canAdd && (app.source.kind === "channel" || (app.auth.kind === "oauth" && app.source.preset !== undefined));
  const ways = app.otherWays ?? [];
  if (!adds && ways.length === 0) return null;
  return (
    <SettingGroup title={t("apps.detail.ways")}>
      {adds ? (
        <ActionRow
          label={t("apps.detail.another")}
          help={t("apps.detail.anotherHelp")}
          busy={busy}
          deeds={[{ label: t("apps.detail.addAccount"), asks: true, onPress: onAdd }]}
        />
      ) : null}
      {ways.map(({ preset, auth }) => (
        <ActionRow
          key={preset}
          label={t(auth === "api-key" ? "apps.way.token" : "apps.way.signIn")}
          help={t(auth === "api-key" ? "apps.way.tokenHelp" : "apps.way.signInHelp")}
          busy={busy}
          deeds={[{ label: t("apps.way.use"), asks: true, onPress: () => onSwitch(preset) }]}
        />
      ))}
    </SettingGroup>
  );
}

/** What one of an app's plugins is called: by the account that it serves, or as the app is. */
function pluginNamed(app: ConnectableApp, pluginId: string): string {
  const account = app.accounts.find(({ accountId }) => accountId === pluginId);
  return app.accounts.length < 2 || account === undefined ? app.name : (account.identity ?? account.label);
}

function Advanced({
  app,
  busy,
  canTurnOff,
  onReview,
  onLogs,
  onTurnOff,
  onRemove,
}: {
  readonly app: ConnectableApp;
  readonly busy: boolean;
  readonly canTurnOff: (account: AppAccountView) => boolean;
  readonly onReview: (pluginId: string) => void;
  readonly onLogs: (pluginId: string) => void;
  readonly onTurnOff: (accountId: string) => void;
  readonly onRemove: () => void;
}) {
  const t = useT();
  const { source } = app;
  const several = app.accounts.length > 1;
  return (
    <SettingGroup title={t("apps.detail.advanced")}>
      <ValueRow
        label={t("apps.detail.source")}
        help={[
          t(
            source.kind === "mcp"
              ? "apps.detail.sourceMcp"
              : source.kind === "channel"
                ? "apps.detail.sourceChannel"
                : "apps.detail.sourcePlugin",
          ),
          ...(source.verified === "tavi-preset"
            ? [t("apps.detail.sourcePreset")]
            : source.verified === "unreviewed"
              ? [t("apps.detail.sourceUnreviewed")]
              : []),
        ].join(" ")}
        details={
          source.pluginIds.length === 0 ? undefined : (
            <Details of={t("apps.detail.source")}>
              <p>
                <code>{source.pluginIds.join(", ")}</code>
              </p>
            </Details>
          )
        }
      />
      {source.kind !== "mcp"
        ? null
        : source.pluginIds.map((pluginId) => (
            <ActionRow
              key={pluginId}
              label={
                source.pluginIds.length > 1 ? t("apps.detail.toolsOf", { plugin: pluginNamed(app, pluginId) }) : t("apps.detail.itsTools")
              }
              help={t("apps.detail.itsToolsHelp")}
              busy={busy}
              deeds={[
                { label: t("apps.detail.reviewTools"), asks: true, onPress: () => onReview(pluginId) },
                { label: t("apps.detail.viewLog"), asks: true, onPress: () => onLogs(pluginId) },
              ]}
            />
          ))}
      {app.accounts.filter(canTurnOff).map((account) => {
        const label = several ? t("apps.detail.pauseOne", { name: account.identity ?? account.label }) : t("apps.detail.pause");
        return (
          <ActionRow
            key={account.accountId}
            label={label}
            help={t(source.kind === "channel" ? "apps.detail.pauseChannelHelp" : "apps.detail.pauseHelp")}
            busy={busy}
            deeds={[
              {
                label: t("apps.detail.turnOff"),
                name: `${t("apps.detail.turnOff")}: ${label}`,
                onPress: () => onTurnOff(account.accountId),
              },
            ]}
          />
        );
      })}
      {/* A channel's accounts are removed one by one, each saying what goes with it. */}
      {source.kind === "channel" ? null : (
        <ActionRow
          label={t("apps.detail.remove", { app: app.name })}
          help={t("apps.detail.removeHelp")}
          busy={busy}
          deeds={[{ label: t("apps.removeApp.open"), asks: true, danger: true, onPress: onRemove }]}
        />
      )}
    </SettingGroup>
  );
}

/** The dialog that is open over the page, if one is. */
function Dialogs({
  app,
  open,
  channel,
  run,
  onSaved,
  onClose,
  onGone,
  reload,
}: {
  readonly app: ConnectableApp;
  readonly open: Open | undefined;
  readonly channel: ChannelAccountView | undefined;
  readonly run: ReturnType<typeof useAction>["run"];
  /** Something was saved in the dialog, which closes. */
  readonly onSaved: (note: string) => void;
  readonly onClose: () => void;
  readonly onGone: (said: string | undefined) => void;
  readonly reload: () => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  if (open === undefined) return null;
  const account = "accountId" in open ? app.accounts.find((candidate) => candidate.accountId === open.accountId) : undefined;
  switch (open.kind) {
    case "review":
      return (
        <McpReviewModal
          pluginId={open.pluginId}
          name={pluginNamed(app, open.pluginId)}
          onClose={onClose}
          onDone={() => {
            onClose();
            reload();
          }}
        />
      );
    case "logs":
      return <McpLogsModal pluginId={open.pluginId} name={pluginNamed(app, open.pluginId)} onClose={onClose} />;
    case "settings":
      return account === undefined ? null : (
        <SettingsDialog
          title={t("apps.settings.title", { name: app.accounts.length > 1 ? (account.identity ?? account.label) : app.name })}
          fields={app.settings}
          onSave={(values) => appActions.configure(client, workspaceId, app.appId, { values, accountId: account.accountId })}
          onSaved={() => onSaved(t("apps.detail.saved"))}
          onClose={onClose}
        />
      );
    case "add-channel":
      return (
        <ChannelSheet
          client={client}
          workspaceId={workspaceId}
          providerId={open.providerId}
          name={app.name}
          onClose={onClose}
          onDone={() => onSaved(t("apps.channel.added", { channel: app.name }))}
        />
      );
    case "channel":
      return channel === undefined ? null : (
        <ChannelDialogs
          view={channel}
          dialog={open.dialog}
          onClose={onClose}
          onSaved={onSaved}
          onRemove={(work) =>
            run(`remove:${open.accountId}`, async () => {
              const removed = await work();
              // The last one takes the page with it: the list says what is left.
              if (removed.ok && app.accounts.length === 1) onGone(removed.value);
              return removed;
            })
          }
          reload={reload}
        />
      );
    case "disconnect":
      return account === undefined ? null : <Disconnect app={app} account={account} run={run} onClose={onClose} />;
    case "lend":
      return account === undefined ? null : (
        <Confirm
          title={t("apps.lend.title", { account: account.identity ?? app.name })}
          message={t(LEND_MESSAGE[lendingAccess(app)], {
            app: app.name,
            identity: account.identity === undefined ? "" : ` (${account.identity})`,
            with: app.auth.kind === "api-key" ? t("apps.lend.withKey") : signsIn(app.auth) ? t("apps.lend.withSignIn") : "",
          })}
          action={t("apps.lend.action")}
          grave={false}
          onClose={onClose}
          onConfirm={() =>
            run(`people:${account.accountId}`, () =>
              mcpActions.people(client, { id: account.accountId, name: app.name }, true, workspaceId),
            )
          }
        />
      );
    case "remove":
      return (
        <Confirm
          title={t("apps.removeApp.title", { app: app.name })}
          message={t("apps.removeApp.message", { app: app.name })}
          action={t("apps.removeApp.action")}
          onClose={onClose}
          onConfirm={() =>
            run("remove", async () => {
              const out = mapOutcome(await appActions.remove(client, workspaceId, app.appId), () =>
                t("apps.removeApp.done", { app: app.name }),
              );
              if (out.ok) onGone(out.value);
              return out;
            })
          }
        />
      );
  }
}

/** Signing an account out. An app's first account stays, to be signed in again; another may go with its sign-in. */
function Disconnect({
  app,
  account,
  run,
  onClose,
}: {
  readonly app: ConnectableApp;
  readonly account: AppAccountView;
  readonly run: ReturnType<typeof useAction>["run"];
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [removeToo, setRemoveToo] = useState(false);
  const secondary = app.accounts.length > 1 && app.accounts[0]?.accountId !== account.accountId;
  return (
    <Confirm
      title={t("apps.disconnect.title", { account: account.identity ?? account.label })}
      message={disconnectWords(app, account)}
      action={t("apps.disconnect.action")}
      onClose={onClose}
      onConfirm={() =>
        run(`disconnect:${account.accountId}`, async () => {
          const out = await appActions.disconnect(client, workspaceId, app.appId, account.accountId, secondary && removeToo);
          return mapOutcome(out, () => t(secondary && removeToo ? "apps.disconnect.doneRemoved" : "apps.disconnect.done"));
        })
      }
    >
      {secondary ? <SwitchField label={t("apps.disconnect.removeToo")} on={removeToo} onToggle={() => setRemoveToo(!removeToo)} /> : null}
    </Confirm>
  );
}

/** What a disconnect does, said before it is done: one revoke can end other apps' sign-ins, so it waits for the last. */
function disconnectWords(app: ConnectableApp, account: AppAccountView): string {
  const kept = account.keptBy ?? [];
  const revoke = kept.length === 0 ? translateNow("apps.disconnect.revoked") : keptByWords(kept, app.publisher);
  return translateNow("apps.disconnect.message", { app: app.name, revoke });
}

/** Where an app's calls go. One whose address is not given yet goes nowhere so far, which is not the same as staying here. */
function whereCallsGo(app: ConnectableApp): string {
  const where = app.egress.anyNetwork
    ? translateNow("apps.privacy.anyNetwork")
    : app.egress.hosts.length > 0
      ? app.egress.hosts.join(", ")
      : translateNow(app.source.isolation === "remote" ? "apps.connect.callsGoYours" : "apps.privacy.nowhere");
  return app.egress.lan ? translateNow("apps.privacy.andLan", { where }) : where;
}

function DataAndPrivacy({ app }: { readonly app: ConnectableApp }) {
  const t = useT();
  const scopes = signsIn(app.auth) ? app.auth.scopes : [];
  const missing = new Set(app.accounts.flatMap((account) => account.missingScopes));
  return (
    <SettingGroup title={t("apps.detail.privacy")}>
      {scopes.length === 0 ? null : (
        <ValueRow
          label={t(authorsWords(app) ? "apps.privacy.accessAuthor" : "apps.privacy.access")}
          help={scopes
            .map((scope) => (missing.has(scope.scope) ? t("apps.privacy.notAllowed", { scope: scope.says }) : scope.says))
            .join(" · ")}
        />
      )}
      <ValueRow label={t("apps.privacy.where")} help={whereCallsGo(app)} />
      <ValueRow label={t("apps.privacy.runs")} help={isolationWords(app)} />
      {app.credentials.length === 0 ? null : (
        <ValueRow
          label={t("apps.privacy.credentials")}
          help={app.credentials
            .map((credential) => (credential.raw ? t("apps.privacy.raw", { credential: credential.name }) : credential.name))
            .join(", ")}
        />
      )}
      <ValueRow
        label={t("apps.privacy.returns")}
        help={[
          t(app.trust.output === "untrusted" ? "apps.privacy.untrusted" : "apps.privacy.trusted"),
          ...(app.trust.confidentiality === "personal" ? [t("apps.privacy.personal")] : []),
          t("apps.privacy.kept"),
        ].join(" ")}
      />
    </SettingGroup>
  );
}

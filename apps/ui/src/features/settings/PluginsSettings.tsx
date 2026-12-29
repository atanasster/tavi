import { useState } from "react";

import { MAX_PLUGIN_HOOK_DECISIONS, MAX_PLUGIN_HOOK_FAILURES, pluginRunningVersion, type PluginView } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import type { MenuItem } from "../../ui/Menu.js";
import { Failure, LoadState, PageHead, PageNote, StatusBadge } from "../../ui/Parts.js";
import { SettingFold, SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, SwitchRow, ValueRow } from "../../ui/SettingRow.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { CanvasPluginsSettings } from "./CanvasPluginsSettings.js";
import { CommandDetails } from "./CommandDetails.js";
import { InstallPluginModal, PluginSettingsModal } from "./PluginModals.js";
import { PluginLines, PluginReview, withCode } from "./PluginReview.js";
import {
  addedPlugins,
  addsNow,
  needsLook,
  needsTerminal,
  newInVersion,
  phaseSaid,
  pluginName,
  proposedOf,
  runsUnconfined,
  waitingVersion,
  whatStops,
  type PluginVersionView,
} from "./plugin-words.js";
import { pluginActions } from "./plugins-api.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";

/** What a page of Settings may do with a plugin on its row. */
interface PluginDeeds {
  readonly busy: boolean;
  /** Turns it on. Turning one off asks first, saying what stops. */
  readonly turnOn: (plugin: PluginView) => Promise<Outcome<unknown>>;
  readonly askOff: (plugin: PluginView) => void;
  readonly configure: (plugin: PluginView) => void;
  readonly remove: (plugin: PluginView) => void;
}

/**
 * Settings → Advanced → Plugins: what waits for a review, what a person added, where each one shows, and Tavi's own,
 * folded away. The owner decides every rule; this page only asks it.
 */
export function PluginsSettings({
  workspaceId,
  onPluginOff,
  onOpen,
}: {
  readonly workspaceId?: string | undefined;
  /**
   * The owner disabled `pluginId`: the page takes its status lines off the
   * chats (a rejected proposal never ran, so it has none), since the clear it publishes
   * reaches no chat between turns.
   */
  readonly onPluginOff?: ((pluginId: string) => void) | undefined;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => pluginActions.list(client, workspaceId));
  const { busy, note, tone, run, say } = useAction(reload);
  const [installing, setInstalling] = useState(false);
  const [reviewing, setReviewing] = useState<{ readonly pluginId: string; readonly version: string }>();
  const [configuring, setConfiguring] = useState<PluginView>();
  const [turningOff, setTurningOff] = useState<PluginView>();
  const [removing, setRemoving] = useState<PluginView>();
  const plugins = data?.plugins ?? [];
  const added = addedPlugins(plugins);
  const waiting = added.flatMap((plugin) => proposedOf(plugin).map((version) => ({ plugin, version })));
  // One approved only on Tavi's computer waits on the terminal: read again while one does, and on return to the page.
  usePoll(reload, LIVE_POLL_MS, { enabled: waiting.some(({ version }) => needsTerminal(version)), visibility: true }, [reload]);
  const builtin = plugins.filter(({ kind }) => kind === "builtin").toSorted((a, b) => pluginName(a).localeCompare(pluginName(b)));
  const optional = builtin.filter(({ core }) => !core);
  const core = builtin.filter((plugin) => plugin.core);
  const off = optional.filter((plugin) => !plugin.enabled && plugin.installed !== false).length;
  // Gone from what waits once it is decided, here or in a terminal.
  const review = waiting.find(({ plugin, version }) => plugin.id === reviewing?.pluginId && version.version === reviewing.version);

  /** `work`, whose own words are then the page's note. */
  const done = async (work: Promise<Outcome<string | undefined>>): Promise<Outcome<string | undefined>> => {
    const outcome = await work;
    if (outcome.ok) {
      say(outcome.value);
      reload();
    }
    return outcome;
  };
  const turnOff = async (plugin: PluginView): Promise<Outcome<string | undefined>> => {
    const outcome = await pluginActions.setEnabled(client, plugin, false);
    if (outcome.ok) onPluginOff?.(plugin.id);
    return outcome;
  };
  const deeds: PluginDeeds = {
    busy: busy !== undefined,
    turnOn: (plugin) => done(pluginActions.setEnabled(client, plugin, true)),
    askOff: setTurningOff,
    configure: setConfiguring,
    remove: setRemoving,
  };
  const row = (plugin: PluginView) => <PluginRow key={plugin.id} plugin={plugin} deeds={deeds} />;
  /** Turns off a plugin that is on, then removes it: the owner removes only one that is off. Both answers are said. */
  const removeIt = async (plugin: PluginView): Promise<Outcome<string | undefined>> => {
    if (!plugin.enabled) return await pluginActions.remove(client, plugin);
    const off = await turnOff(plugin);
    if (!off.ok) return off;
    const removed = await pluginActions.remove(client, plugin);
    const said = (last: string | undefined) => [off.value, last].filter(Boolean).join(" ");
    if (removed.ok) return { ok: true, value: said(removed.value) };
    reload();
    return { ...removed, message: said(removed.message) };
  };

  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.plugins.title")} description={t("settings.plugins.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined ? null : (
        <>
          {waiting.length === 0 ? null : (
            <SettingGroup title={t("settings.plugins.toReview")} about={t("settings.plugins.toReviewAbout")} list>
              {waiting.map(({ plugin, version }) => (
                <ReviewRow
                  key={`${plugin.id}@${version.version}`}
                  plugin={plugin}
                  version={version}
                  busy={deeds.busy}
                  onReview={() => setReviewing({ pluginId: plugin.id, version: version.version })}
                />
              ))}
            </SettingGroup>
          )}
          {added.length === 0 ? null : (
            <SettingGroup title={t("settings.plugins.added")} list>
              {added.flatMap((plugin) => {
                const version = waitingVersion(plugin);
                return version === undefined
                  ? [row(plugin)]
                  : [
                      row(plugin),
                      <SwitchVersionRow
                        key={`${plugin.id}@${version}`}
                        plugin={plugin}
                        version={version}
                        busy={deeds.busy}
                        onSwitch={() => void run(`switch:${plugin.id}`, () => pluginActions.switchTo(client, plugin, version))}
                      />,
                    ];
              })}
            </SettingGroup>
          )}
          <SettingGroup title={t("settings.plugins.addTitle")}>
            <ActionRow
              label={t("settings.plugins.fromFolder")}
              help={t("settings.plugins.fromFolderHelp")}
              busy={deeds.busy}
              deeds={[
                {
                  label: t("settings.plugins.install"),
                  name: t("settings.plugins.installName"),
                  asks: true,
                  onPress: () => setInstalling(true),
                },
              ]}
              details={<CommandDetails of={t("settings.plugins.fromFolder")} command="tavi plugins install <folder>" />}
            />
            <SettingsLink
              to={["apps"]}
              onOpen={onOpen}
              label={t("settings.plugins.mcpServers")}
              help={t("settings.plugins.mcpServersHelp")}
            />
          </SettingGroup>
          {workspaceId === undefined ? null : (
            // Read again whenever a plugin is turned on or off, approved or rejected.
            <CanvasPluginsSettings
              key={`${workspaceId}:${plugins.map((plugin) => `${plugin.id}@${plugin.activeVersion ?? ""}:${plugin.enabled ? 1 : 0}:${plugin.versions.map((v) => v.reviewState).join(",")}`).join("|")}`}
              workspaceId={workspaceId}
              names={new Map(plugins.map((plugin) => [plugin.id, pluginName(plugin)]))}
            />
          )}
          {/* One that is not as it should be opens its fold, so its row is seen. */}
          <SettingFold
            title={t("settings.plugins.builtIn")}
            about={
              off === 0
                ? t("settings.plugins.builtInAbout")
                : `${t("settings.plugins.builtInAbout")} ${t("settings.plugins.off", { count: off })}`
            }
            count={optional.length}
            open={optional.some(needsLook)}
          >
            {optional.map(row)}
          </SettingFold>
          {core.length === 0 ? null : (
            <SettingFold
              title={t("settings.plugins.core")}
              about={t("settings.plugins.coreAbout")}
              count={core.length}
              open={core.some(needsLook)}
            >
              {core.map(row)}
            </SettingFold>
          )}
        </>
      )}

      {review === undefined ? null : (
        <PluginReview
          plugin={review.plugin}
          version={review.version}
          onClose={() => setReviewing(undefined)}
          decide={(approve) => done(pluginActions.decide(client, review.plugin, review.version.version, approve))}
        />
      )}
      {installing ? (
        <InstallPluginModal onClose={() => setInstalling(false)} install={(path) => done(pluginActions.install(client, path))} />
      ) : null}
      {configuring === undefined ? null : (
        <PluginSettingsModal
          plugin={configuring}
          onClose={() => setConfiguring(undefined)}
          save={(set, unset, instances) => done(pluginActions.configure(client, configuring, set, unset, instances))}
        />
      )}
      {turningOff === undefined ? null : (
        <Confirm
          title={t("settings.plugins.offTitle", { name: pluginName(turningOff) })}
          message={t(turningOff.words === undefined ? "settings.plugins.stops.lead" : "settings.plugins.offMessage")}
          action={t("settings.action.turnOff")}
          grave={false}
          onClose={() => setTurningOff(undefined)}
          more={<PluginLines lines={whatStops(t, turningOff)} />}
          onConfirm={() => run(`off:${turningOff.id}`, () => turnOff(turningOff))}
        />
      )}
      {removing === undefined ? null : (
        <Confirm
          title={t("settings.plugins.removeTitle", { name: pluginName(removing) })}
          message={
            removing.versions.some((version) => (version.channels ?? []).some((channel) => channel.retention === "purge-on-remove"))
              ? t("settings.plugins.removePurge", { name: pluginName(removing) })
              : t("settings.plugins.removeMessage", { name: pluginName(removing) })
          }
          action={t("settings.action.remove")}
          onClose={() => setRemoving(undefined)}
          more={
            removing.enabled ? (
              <>
                <p>{t("settings.plugins.stops.lead")}</p>
                <PluginLines lines={whatStops(t, removing)} />
              </>
            ) : undefined
          }
          onConfirm={() => run(`remove:${removing.id}`, () => removeIt(removing))}
        />
      )}
    </section>
  );
}

/** A version that waits: whether it asks for more than the one that runs, before its review is opened. */
function ReviewRow({
  plugin,
  version,
  busy,
  onReview,
}: {
  readonly plugin: PluginView;
  readonly version: PluginVersionView;
  readonly busy: boolean;
  readonly onReview: () => void;
}) {
  const t = useT();
  const name = `${pluginName(plugin)} ${version.version}`;
  const fresh = newInVersion(plugin, version);
  return (
    <ActionRow
      label={name}
      help={
        fresh === undefined
          ? t("settings.plugins.firstVersion")
          : fresh.length === 0
            ? t("settings.plugins.newVersionSame")
            : t("settings.plugins.newVersionMore", { count: fresh.length })
      }
      busy={busy}
      deeds={[{ label: t("settings.plugins.review"), name: t("settings.plugins.reviewName", { name }), asks: true, onPress: onReview }]}
    />
  );
}

/** A version approved for a plugin that runs an earlier one: it goes on with that until somebody moves it. */
function SwitchVersionRow({
  plugin,
  version,
  busy,
  onSwitch,
}: {
  readonly plugin: PluginView;
  readonly version: string;
  readonly busy: boolean;
  readonly onSwitch: () => void;
}) {
  const t = useT();
  const name = `${pluginName(plugin)} ${version}`;
  return (
    <ActionRow
      label={name}
      help={t("settings.plugins.switchHelp", { version: plugin.activeVersion ?? "" })}
      busy={busy}
      deeds={[{ label: t("settings.plugins.switch"), name: t("settings.plugins.switchName", { name }), onPress: onSwitch }]}
    />
  );
}

const hasSettings = (plugin: PluginView): boolean =>
  Object.keys(plugin.configFields).length > 0 ||
  (pluginRunningVersion(plugin)?.capabilities?.length ?? 0) > 0 ||
  (plugin.instances?.length ?? 0) > 0;

/** A plugin: what it does and whether it is on. What it is made of, and its id, are folded away. */
function PluginRow({ plugin, deeds }: { readonly plugin: PluginView; readonly deeds: PluginDeeds }) {
  const t = useT();
  const setting = useSetting(plugin.enabled, async (on) => {
    if (on) return await deeds.turnOn(plugin);
    deeds.askOff(plugin);
    return ASKED;
  });
  const name = pluginName(plugin);
  const reaches =
    plugin.reaches === undefined || plugin.reaches.length === 0
      ? undefined
      : t("settings.plugins.reaches", { hosts: plugin.reaches.join(", ") });
  const does = plugin.words === undefined ? withCode(plugin.description) : [plugin.words.does, reaches].filter(Boolean).join(" ");
  const common = {
    label: name,
    help: does === "" ? undefined : does,
    mark: { id: `plugin-row-${plugin.id}`, pointed: false },
  };
  if (plugin.installed === false)
    return (
      <ValueRow
        {...common}
        value={t("settings.plugins.notInstalled")}
        details={<CommandDetails of={name} command={`tavi plugins install ${plugin.id}`} />}
      />
    );
  const phase = phaseSaid(plugin);
  const state = (
    <>
      {phase === undefined ? null : <StatusBadge status={phase} />}
      {runsUnconfined(plugin) ? <span className="badge badge-warning">{t("settings.plugins.unconfined")}</span> : null}
    </>
  );
  const details = <PluginDetails plugin={plugin} name={name} />;
  if (plugin.core) return <ValueRow {...common} value={state} details={details} />;
  const more: readonly MenuItem[] = [
    ...(hasSettings(plugin) ? [{ label: t("settings.plugins.settings"), onSelect: () => deeds.configure(plugin) }] : []),
    ...(plugin.kind === "builtin" ? [] : [{ label: t("settings.plugins.remove"), danger: true, onSelect: () => deeds.remove(plugin) }]),
  ];
  const approved = plugin.kind === "builtin" || plugin.versions.some(({ reviewState }) => reviewState === "approved");
  if (!approved)
    return (
      <ActionRow
        {...common}
        state={t(proposedOf(plugin).length > 0 ? "settings.plugins.awaitsReview" : "settings.plugins.rejected")}
        busy={deeds.busy}
        deeds={[]}
        more={more}
        details={details}
      />
    );
  return <SwitchRow {...common} setting={setting} disabled={deeds.busy} state={state} more={more} details={details} />;
}

/** For whoever looks closer: its id and version, everything it adds, where it runs, and what its hooks did. */
function PluginDetails({ plugin, name }: { readonly plugin: PluginView; readonly name: string }) {
  const t = useT();
  const lines = [
    ...(plugin.words === undefined ? [] : [plugin.description]),
    // Awaiting its first review, its version's own words are in the review.
    ...(plugin.kind === "builtin" || plugin.activeVersion !== undefined || plugin.enabled ? addsNow(plugin) : []),
    ...(plugin.kind !== "external" || !plugin.runsOwnerCode || (plugin.activeVersion === undefined && plugin.isolation === undefined)
      ? []
      : [runsUnconfined(plugin) ? t("settings.plugins.inProcess") : t("settings.plugins.worker")]),
  ];
  return (
    <Details of={name}>
      <p>
        <code>{plugin.id}</code> {plugin.activeVersion}
      </p>
      {lines.length === 0 ? null : <PluginLines lines={lines} />}
      {plugin.error === undefined ? null : <Failure alert={false}>{plugin.error}</Failure>}
      {plugin.mods === undefined && plugin.commands === undefined ? null : <HookActivity plugin={plugin} name={name} />}
    </Details>
  );
}

/**
 * What a plugin's hooks and commands did, read with `show` once it is asked for: how many decisions and failures — of
 * the kept rows, once the oldest are pruned — the latest few, and each event's own hook time in the running owner.
 */
function HookActivity({ plugin, name }: { readonly plugin: PluginView; readonly name: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={open}
        aria-label={t("settings.plugins.hookActivityLabel", { name })}
        onClick={() => setOpen(!open)}
      >
        {t("settings.plugins.hookActivity")}
      </Button>
      {open ? <HookActivityLines pluginId={plugin.id} name={name} /> : null}
    </>
  );
}

function HookActivityLines({ pluginId, name }: { readonly pluginId: string; readonly name: string }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const timeZone = useTimeZone();
  const { data, error } = useLoaded(() => pluginActions.show(client, pluginId, workspaceId));
  if (error !== undefined) return <Failure alert={false}>{error}</Failure>;
  if (data === undefined) return null;
  const activity = data.plugin.hookActivity;
  const latency = data.plugin.hookLatency ?? [];
  const happened = activity !== undefined && (activity.decisions > 0 || activity.failures > 0 || activity.recent.length > 0);
  if (!happened && latency.length === 0) return <p>{t("settings.plugins.hooks.none")}</p>;
  return (
    <>
      {!happened ? null : (
        <p>
          {t("settings.plugins.hooks.activity", {
            decisions: t("settings.plugins.hooks.decisions", { count: activity.decisions }),
            failures: t("settings.plugins.hooks.failures", { count: activity.failures }),
          })}
          {activity.pruned === true
            ? ` ${t("settings.plugins.hooks.pruned", { decisions: String(MAX_PLUGIN_HOOK_DECISIONS), failures: String(MAX_PLUGIN_HOOK_FAILURES) })}`
            : null}
        </p>
      )}
      {latency.length === 0 ? null : (
        <ul className="plugin-lines" aria-label={t("settings.plugins.hooks.timeLabel", { name })}>
          {latency.map((row) => (
            <li key={row.event}>
              {t("settings.plugins.hooks.time", {
                event: row.event,
                median: String(row.medianMs),
                worst: String(row.worstMs),
                count: row.samples,
              })}
            </li>
          ))}
        </ul>
      )}
      {!happened || activity.recent.length === 0 ? null : (
        <ul className="plugin-lines" aria-label={t("settings.plugins.hooks.recentLabel", { name })}>
          {activity.recent.map((row, index) => (
            <li key={`${row.at}:${index}`}>
              {when(row.at, timeZone)} {row.kind} {row.event}
              {row.tool === undefined ? "" : ` ${row.tool}`}: {row.detail}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

import { useRef, useState } from "react";

import {
  BUILTIN_ROLE_PLUGINS,
  channelDisclosure,
  PLUGIN_UI_MAX_MESSAGES_PER_SECOND,
  PluginUiAnswerSchema,
  WorkspaceSettingsAnswerSchema,
  resolveContributions,
  uiPlacementsFor,
  type PluginUiContribution,
  type PluginUiEntry,
  type PluginUiSlot,
  type UiPlacementsSetting,
  type UiRolesSetting,
  type WorkspaceSettingsAnswer,
} from "@tavi/contracts";

import { useFloodedPlugins } from "../plugin-host/floods.js";
import { ask, type Outcome, type SettingsClient } from "../../lib/ipc.js";
import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore, translateNow, useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { Failure, LoadState } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { useWriteSettings } from "./use-workspace-settings.js";

/**
 * Settings → Advanced → Plugins → Where plugins show:
 * which plugin is the **Browser view** for this workspace, and where each UI
 * contribution is shown. The same document `tavi plugins ui` writes
 * (`uiRoles`, `uiPlacements`), each write a compare-and-set on the revision
 * read, so a change made elsewhere meanwhile is a conflict, not undone.
 *
 * Choosing a plugin that receives a channel (the browser's pages) asks again,
 * showing its disclosure: approving a plugin is not consent to let it watch
 * the browser. A chosen plugin that can no longer fill the role (disabled,
 * rejected, removed) is reported, and the built-in fills it meanwhile.
 * Everything applies at once, without a restart.
 */

interface CanvasData {
  readonly entries: readonly PluginUiEntry[];
  readonly settings: WorkspaceSettingsAnswer;
}

async function loadCanvas(client: SettingsClient, workspaceId: string): Promise<Outcome<CanvasData>> {
  const [ui, settings] = await Promise.all([
    ask<unknown>(client, "plugins", { action: "ui", workspaceId }),
    ask<unknown>(client, "workspace-settings", { action: "get", workspaceId }),
  ]);
  if (!ui.ok) return ui;
  if (!settings.ok) return settings;
  const entries = PluginUiAnswerSchema.safeParse(ui.value);
  const document = WorkspaceSettingsAnswerSchema.safeParse(settings.value);
  if (!entries.success || !document.success) return { ok: false, message: translateNow("settings.canvas.unreadable") };
  return { ok: true, value: { entries: entries.data.entries, settings: document.data } };
}

/** The places a contribution can be put, as the picker offers them. */
const PLACES: readonly {
  readonly value: string;
  readonly label: UiKey;
  readonly slots: readonly PluginUiSlot[] | "hidden" | undefined;
}[] = [
  { value: "manifest", label: "settings.canvas.place.manifest", slots: undefined },
  { value: "top", label: "settings.canvas.place.top", slots: ["chat.panel.top"] },
  { value: "tab", label: "settings.canvas.place.tab", slots: ["chat.panel.tab"] },
  { value: "both", label: "settings.canvas.place.both", slots: ["chat.panel.top", "chat.panel.tab"] },
  // The Center's and Welcome's own slots: every place a person may assign. The takeover overlay is never one.
  { value: "browser", label: "settings.canvas.place.browser", slots: ["center.browser"] },
  { value: "heartbeat", label: "settings.canvas.place.heartbeat", slots: ["center.heartbeat"] },
  { value: "welcome", label: "settings.canvas.place.welcome", slots: ["onboarding.step"] },
  { value: "hidden", label: "settings.canvas.place.hidden", slots: "hidden" },
];

/** The picker's value for an override; `custom` for one these choices do not express (set with `tavi plugins ui place`). */
function placeOf(override: UiPlacementsSetting[string] | undefined): string {
  if (override === undefined) return "manifest";
  if (override === "hidden") return "hidden";
  const slots = override.slots
    .map((placement) => placement.slot)
    .sort()
    .join(",");
  return PLACES.find((place) => Array.isArray(place.slots) && [...place.slots].sort().join(",") === slots)?.value ?? "custom";
}

/** Keyed by its caller on the workspace and the plugins' states, so it reads again when either changes. */
export function CanvasPluginsSettings({
  workspaceId,
  names,
}: {
  readonly workspaceId: string;
  /** What each plugin is called, by its id. */
  readonly names: ReadonlyMap<string, string>;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(() => loadCanvas(client, workspaceId));
  return (
    <SettingGroup title={t("settings.plugins.canvas")} about={t("settings.canvas.about")}>
      <LoadState error={error} reload={reload} loading={loading && data === undefined} />
      {data === undefined ? null : (
        <CanvasRows
          data={data}
          nameOf={(pluginId) => names.get(pluginId) ?? pluginId}
          reload={reload}
          replace={(settings) => replace({ ...data, settings })}
        />
      )}
    </SettingGroup>
  );
}

function CanvasRows({
  data,
  nameOf,
  reload,
  replace,
}: {
  readonly data: CanvasData;
  readonly nameOf: (pluginId: string) => string;
  readonly reload: () => void;
  readonly replace: (settings: WorkspaceSettingsAnswer) => void;
}) {
  const { client, workspaceId } = useWorkspace();
  const held = useWriteSettings({ answer: data.settings, reload, replace });
  const write: WriteCanvas = async (key, change) => {
    const outcome = await held.write((current) => {
      const value = change(current.settings);
      return ask<WorkspaceSettingsAnswer>(client, "workspace-settings", {
        ...(value === undefined ? { action: "unset" } : { action: "set", value: JSON.stringify(value) }),
        workspaceId,
        key,
        expectedRevision: current.revision,
      });
    });
    return !outcome.ok && outcome.code === "CONFLICT" ? { ok: false, message: translateNow("settings.canvas.conflict") } : outcome;
  };
  return (
    <>
      <BrowserView data={data} nameOf={nameOf} write={write} />
      {data.entries.flatMap((entry) =>
        entry.ui.contributions.map((contribution) => (
          <Placement
            key={`${entry.pluginId}/${contribution.id}`}
            entry={entry}
            contribution={contribution}
            placements={data.settings.settings.uiPlacements}
            nameOf={nameOf}
            write={write}
          />
        )),
      )}
    </>
  );
}

/** Changes one of the two settings from what it is as the change goes out, which an earlier change may just have moved. */
type WriteCanvas = (
  key: "uiRoles" | "uiPlacements",
  change: (now: WorkspaceSettingsAnswer["settings"]) => UiRolesSetting | UiPlacementsSetting | undefined,
) => Promise<Outcome<unknown>>;

/** Which plugin shows what the browser does. Another than Tavi's own is asked about first when it receives the pages. */
function BrowserView({
  data: { entries, settings },
  nameOf,
  write,
}: {
  readonly data: CanvasData;
  readonly nameOf: (pluginId: string) => string;
  readonly write: WriteCanvas;
}) {
  const t = useT();
  const [asking, setAsking] = useState<{ readonly pluginId: string; readonly disclosure: string }>();
  const { fallbacks } = resolveContributions(entries, settings.settings);
  const candidates = entries.filter((entry) => entry.ui.contributions.some((contribution) => contribution.role === "browser-view"));
  const builtin = BUILTIN_ROLE_PLUGINS["browser-view"];
  const chosen = settings.settings.uiRoles?.["browser-view"] ?? builtin;
  const setRole = (pluginId: string): Promise<Outcome<unknown>> =>
    write("uiRoles", ({ uiRoles }) => {
      const roles: Record<string, string> = { ...(uiRoles ?? {}) };
      if (pluginId === builtin) delete roles["browser-view"];
      else roles["browser-view"] = pluginId;
      return Object.keys(roles).length === 0 ? undefined : (roles as UiRolesSetting);
    });
  const confirmed = useRef(false);
  const setting = useSetting(chosen, async (pluginId) => {
    const contribution = entries
      .find((entry) => entry.pluginId === pluginId)
      ?.ui.contributions.find((candidate) => candidate.role === "browser-view");
    const yes = confirmed.current;
    confirmed.current = false;
    if (yes || pluginId === builtin || pluginId === "off" || contribution === undefined || contribution.channels.length === 0)
      return await setRole(pluginId);
    setAsking({ pluginId, disclosure: channelDisclosure(contribution.channels, contribution.disclosure, translateCore) });
    return ASKED;
  });
  const fallback = fallbacks.find(({ role }) => role === "browser-view");
  return (
    <>
      <ChoiceRow
        label={t("settings.canvas.browserView")}
        help={
          fallback === undefined ? (
            t("settings.canvas.browserViewHelp")
          ) : (
            <Failure as="span" role="status">
              {t(fallback.using === undefined ? "settings.canvas.fallbackNone" : "settings.canvas.fallbackBuiltIn", {
                name: nameOf(fallback.wanted),
              })}
            </Failure>
          )
        }
        setting={setting}
      >
        {candidates.some((entry) => entry.pluginId === builtin) ? (
          <option value={builtin}>{t("settings.canvas.builtIn")}</option>
        ) : chosen === builtin ? (
          <option value={builtin}>{t("settings.canvas.builtInUnavailable")}</option>
        ) : null}
        {candidates
          .filter((entry) => entry.pluginId !== builtin)
          .map((entry) => (
            <option key={entry.pluginId} value={entry.pluginId}>
              {nameOf(entry.pluginId)}
            </option>
          ))}
        {/* A chosen plugin that can no longer fill the role still shows as chosen. */}
        {chosen !== builtin && chosen !== "off" && !candidates.some((entry) => entry.pluginId === chosen) ? (
          <option value={chosen}>{t("settings.canvas.unavailable", { name: nameOf(chosen) })}</option>
        ) : null}
        <option value="off">{t("settings.canvas.off")}</option>
      </ChoiceRow>
      {asking === undefined ? null : (
        <Confirm
          title={t("settings.canvas.useTitle", { name: nameOf(asking.pluginId) })}
          message={t("settings.canvas.wouldSee", { name: nameOf(asking.pluginId), disclosure: asking.disclosure })}
          action={t("settings.canvas.use")}
          grave={false}
          onClose={() => setAsking(undefined)}
          onConfirm={async () => {
            confirmed.current = true;
            setting.set(asking.pluginId);
          }}
        />
      )}
    </>
  );
}

/** Where one thing that a plugin adds is shown. */
function Placement({
  entry,
  contribution,
  placements,
  nameOf,
  write,
}: {
  readonly entry: PluginUiEntry;
  readonly contribution: PluginUiContribution;
  readonly placements: UiPlacementsSetting | undefined;
  readonly nameOf: (pluginId: string) => string;
  readonly write: WriteCanvas;
}) {
  const t = useT();
  const key = `${entry.pluginId}/${contribution.id}`;
  const flooded = useFloodedPlugins().has(key);
  const placed = placeOf(placements?.[key]);
  const setting = useSetting(placed, (value) =>
    write("uiPlacements", ({ uiPlacements }) => {
      const next: Record<string, UiPlacementsSetting[string]> = { ...(uiPlacements ?? {}) };
      const slots = PLACES.find((candidate) => candidate.value === value)?.slots;
      if (slots === undefined) delete next[key];
      else if (slots === "hidden") next[key] = "hidden";
      else next[key] = { slots: uiPlacementsFor(slots, contribution.placements) };
      return Object.keys(next).length === 0 ? undefined : (next as UiPlacementsSetting);
    }),
  );
  return (
    <ChoiceRow
      label={contribution.title}
      help={
        flooded ? (
          <Failure as="span" role="status">
            {t("settings.canvas.flooded", { max: String(PLUGIN_UI_MAX_MESSAGES_PER_SECOND) })}
          </Failure>
        ) : (
          t("settings.canvas.from", { name: nameOf(entry.pluginId) })
        )
      }
      setting={setting}
      details={
        <Details of={contribution.title}>
          <p>
            <code>{key}</code>
          </p>
          {contribution.channels.length === 0
            ? t("settings.canvas.receivesNothing")
            : channelDisclosure(contribution.channels, contribution.disclosure, translateCore)}
        </Details>
      }
    >
      {PLACES.filter(
        // A Welcome step receives no channel: one that does would be dropped there, so it is not offered.
        (option) => option.value !== "welcome" || contribution.channels.length === 0,
      ).map((option) => (
        <option key={option.value} value={option.value}>
          {t(option.label)}
        </option>
      ))}
      {placed === "custom" ? (
        <option value="custom" disabled>
          {t("settings.canvas.chosenElsewhere")}
        </option>
      ) : null}
    </ChoiceRow>
  );
}

import { DEFAULT_TOOL_DEFERRAL, ToolDeferralSchema } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ChoiceRow } from "../../ui/SettingRow.js";
import { CommandDetails } from "./CommandDetails.js";
import { credentialActions } from "./credentials-api.js";
import { pluginCounts } from "./plugin-words.js";
import { pluginActions } from "./plugins-api.js";
import { ResetInstance } from "./ResetInstance.js";
import { useWorkspace } from "../shell/Workspace.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";
import { useSaveSetting, useWorkspaceSettings, type HeldSettings } from "./use-workspace-settings.js";

/** Settings → Advanced: what most people never need, and last of all deleting everything. */
export function Advanced({
  household,
  onOpen,
  onRunSetup,
  onReset,
}: {
  /** People sign in to this Tavi: erasing everybody's things is left to its computer. */
  readonly household: boolean;
  readonly onOpen: OpenSettings;
  /** Setup's every step again (`/welcome?all=1`, the canvas's `tavi setup`); absent where the owner offers no setup. */
  readonly onRunSetup?: (() => void) | undefined;
  /** The owner accepted a reset: the page starts over once it is back. */
  readonly onReset?: (() => void) | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { section, state, reload, replace } = useWorkspaceSettings();
  // What each page holds, said on its row once it is known: a row leads there without it.
  const plugins = useLoaded(() => pluginActions.list(client, workspaceId)).data?.plugins;
  const keys = useLoaded(() => credentialActions.list(client)).data?.credentials;
  const { added, builtin, waiting } = pluginCounts(plugins ?? []);
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.advanced.title")} description={t("settings.advanced.description")} />
      <SettingGroup title={t("settings.advanced.pages")}>
        <SettingsLink
          to={["advanced", "plugins"]}
          label={t("settings.plugins.title")}
          help={
            plugins === undefined
              ? t("settings.advanced.plugins")
              : [
                  ...(added === 0 ? [] : [t("settings.advanced.pluginsAdded", { count: added })]),
                  t("settings.advanced.pluginsBuiltIn", { count: builtin }),
                ].join(" · ")
          }
          value={
            waiting === 0 ? undefined : <span className="badge badge-warning">{t("settings.advanced.toReview", { count: waiting })}</span>
          }
          onOpen={onOpen}
        />
        <SettingsLink
          to={["advanced", "keys"]}
          label={t("settings.credentials.title")}
          help={t("settings.advanced.keys")}
          value={keys?.length}
          onOpen={onOpen}
        />
        {section?.answer.effective.toolDeferral === undefined ? null : (
          <RarelyUsedTools answer={section.answer} reload={reload} replace={replace} />
        )}
      </SettingGroup>
      {state}
      <SettingGroup title={t("settings.advanced.startOver")}>
        {onRunSetup === undefined ? null : (
          <ActionRow
            label={t("settings.general.setup")}
            help={t("settings.general.setupHint")}
            deeds={[{ label: t("settings.general.runSetup"), onPress: onRunSetup }]}
          />
        )}
        <ResetInstance onReset={onReset} household={household} />
      </SettingGroup>
    </section>
  );
}

const TOOL_DEFERRAL_LABELS: { readonly auto: UiKey; readonly on: UiKey; readonly off: UiKey } = {
  auto: "settings.tools.deferral.auto",
  on: "settings.tools.deferral.on",
  off: "settings.tools.deferral.off",
};

/** Whether a chat looks up its rarely used tools, or is offered them all (`models.toolDeferral`). */
function RarelyUsedTools(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const mode = useSetting<string>(held.answer.effective.toolDeferral ?? DEFAULT_TOOL_DEFERRAL, (next) =>
    save("toolDeferral", next === DEFAULT_TOOL_DEFERRAL ? undefined : next),
  );
  const label = t("settings.tools.deferral.title");
  return (
    <ChoiceRow
      label={label}
      help={t("settings.tools.deferral.help")}
      setting={mode}
      details={<CommandDetails of={label} command="tavi config set models.toolDeferral auto" />}
    >
      {ToolDeferralSchema.options.map((option) => (
        <option key={option} value={option}>
          {t(TOOL_DEFERRAL_LABELS[option])}
        </option>
      ))}
    </ChoiceRow>
  );
}

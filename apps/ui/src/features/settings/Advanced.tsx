import { useT } from "../../lib/i18n.js";
import { PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { ToolDeferralChoice } from "./GeneralToolSettings.js";
import { ResetInstance } from "./ResetInstance.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";
import { useWorkspaceSettings } from "./use-workspace-settings.js";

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
  const { section, state } = useWorkspaceSettings();
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.advanced.title")} description={t("settings.advanced.description")} />
      <SettingGroup title={t("settings.advanced.pages")}>
        <SettingsLink
          to={["advanced", "plugins"]}
          label={t("settings.plugins.title")}
          help={t("settings.advanced.plugins")}
          onOpen={onOpen}
        />
        <SettingsLink
          to={["advanced", "keys"]}
          label={t("settings.credentials.title")}
          help={t("settings.advanced.keys")}
          onOpen={onOpen}
        />
        {onRunSetup === undefined ? null : (
          <ActionRow
            label={t("settings.general.setup")}
            help={t("settings.general.setupHint")}
            deeds={[{ label: t("settings.general.runSetup"), onPress: onRunSetup }]}
          />
        )}
      </SettingGroup>
      {state}
      {section?.answer.effective.toolDeferral === undefined ? null : <ToolDeferralChoice {...section} />}
      <ResetInstance onReset={onReset} household={household} />
    </section>
  );
}

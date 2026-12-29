import { DEFAULT_VIDEO_KEEP_DAYS, MAX_VIDEO_KEEP_DAYS } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { SwitchRow, TextRow } from "../../ui/SettingRow.js";
import { CommandDetails } from "./CommandDetails.js";
import { useSaveSetting, useWorkspaceSettings, type HeldSettings } from "./use-workspace-settings.js";

/** A number of days that the owner takes. */
const validDays = (typed: string): boolean => /^\d+$/u.test(typed) && Number(typed) >= 1 && Number(typed) <= MAX_VIDEO_KEEP_DAYS;

/** Settings → Abilities → Video: whether Tavi reads videos, and how long those from outside are kept. */
export function VideoSettings() {
  const t = useT();
  const { section, state, off, reload, replace } = useWorkspaceSettings();
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.tools.video.title")} description={t("settings.tools.video.about")} />
      {state}
      {section === undefined ? null : off("tavi.video") ? (
        <p>{t("settings.abilities.pluginOff")}</p>
      ) : (
        <Rows answer={section.answer} reload={reload} replace={replace} />
      )}
    </section>
  );
}

function Rows(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const { effective } = held.answer;
  const reads = useSetting(effective.videoEnabled !== false, (on) => save("videoEnabled", on ? undefined : "off"));
  const days = useSetting(String(effective.videoKeepDays ?? DEFAULT_VIDEO_KEEP_DAYS), (next) => save("videoKeepDays", next));
  return (
    <SettingGroup title={t("settings.tools.video.group")}>
      <SwitchRow
        label={t("settings.tools.video.check")}
        help={t(reads.value ? "settings.tools.video.on" : "settings.tools.video.off")}
        setting={reads}
        details={<CommandDetails of={t("settings.tools.video.check")} command="tavi config set video.enabled off" />}
      />
      <TextRow
        label={t("settings.tools.video.keep")}
        help={t("settings.tools.video.keepHint", { max: MAX_VIDEO_KEEP_DAYS })}
        setting={days}
        inputMode="numeric"
        maxLength={String(MAX_VIDEO_KEEP_DAYS).length}
        valid={validDays}
      />
    </SettingGroup>
  );
}

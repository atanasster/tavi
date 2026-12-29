import { isSetFromAfar, SETTING_LEVELS, stricterLevel, type SettingLevel, type ShownDeviceSetting } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { LoadState, Notice } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow, SwitchRow } from "../../ui/SettingRow.js";
import { DeviceSettingRow, nameOf } from "./DeviceSettingRow.js";
import { useDeviceSettings, type ChangeSetting } from "./use-device-settings.js";

/** Everything a device can be set to, each with who may change it. */
export function DeviceSettings({ id }: { readonly id: string }) {
  const t = useT();
  const { data, error, loading, reload, change } = useDeviceSettings(id);
  return (
    <>
      <LoadState error={error} reload={reload} loading={loading} />
      {data === undefined || data.connected ? null : <Notice>{t("settings.device.away")}</Notice>}
      {data?.settings.map((one) => (
        <SettingGroup key={`${one.board ?? ""}/${one.id}`} title={nameOf(t, one)}>
          <DeviceSettingRow setting={one} label={t("settings.device.value")} change={change} />
          {isSetFromAfar(one.level) && !one.held ? <Pinned setting={one} change={change} /> : null}
          <Level setting={one} change={change} />
        </SettingGroup>
      ))}
    </>
  );
}

interface Its {
  readonly setting: ShownDeviceSetting;
  readonly change: ChangeSetting;
}

function Pinned({ setting, change }: Its) {
  const t = useT();
  const pinned = useSetting(setting.pinned, async (next) => await change(setting, { pinned: next }));
  return <SwitchRow label={t("settings.device.pin")} help={t("settings.device.pinHint")} setting={pinned} />;
}

function Level({ setting, change }: Its) {
  const t = useT();
  const level = useSetting<string>(setting.level, async (next) => await change(setting, { level: next as SettingLevel }));
  return (
    <ChoiceRow label={t("settings.device.level")} setting={level}>
      {SETTING_LEVELS.filter((one) => stricterLevel(one, setting.leastLevel) === one).map((one) => (
        <option key={one} value={one}>
          {t(`settings.device.level.${one}`)}
        </option>
      ))}
    </ChoiceRow>
  );
}

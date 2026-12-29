import type { DeviceWatch, ServedDeviceInfo } from "@tavi/contracts";

import { useLocale, useT } from "../../lib/i18n.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ValueRow } from "../../ui/SettingRow.js";
import { useTimeZone } from "../shell/Workspace.js";
import { nowRows } from "./hardware-now.js";
import { stateWords, watchName } from "./DeviceWatches.js";

/** How things are at a device: what it measures and notices, its doors and alarms, its battery. */
export function DeviceNow({
  device,
  watches,
  isAway,
}: {
  readonly device: ServedDeviceInfo;
  readonly watches: readonly DeviceWatch[];
  /** Tavi was not reached just now: nobody knows how its doors and alarms are. */
  readonly isAway: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const timeZone = useTimeZone();
  const { reports } = device;
  const several = reports.length > 1;
  const rows = reports.flatMap((report) =>
    nowRows(t, locale, timeZone, report).map((row) => ({
      ...row,
      key: `${report.board ?? ""}/${row.key}`,
      label: several && report.board !== null ? t("settings.device.ofBoard", { name: row.label, board: report.board }) : row.label,
    })),
  );
  if (rows.length + watches.length === 0) return null;
  return (
    <SettingGroup title={t("settings.hardware.now")}>
      {watches.map((one) => (
        <ValueRow
          key={`watch ${one.board ?? ""}/${one.id}`}
          label={watchName(t, one, watches)}
          value={stateWords(t, one, isAway, timeZone)}
        />
      ))}
      {rows.map(({ key, label, value, help }) => (
        <ValueRow key={key} label={label} value={value} {...(help === undefined ? {} : { help })} />
      ))}
    </SettingGroup>
  );
}

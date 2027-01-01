import type { DeviceWatch, HardwareReport } from "@tavi/contracts";

import { useLocale, useT } from "../../lib/i18n.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ReadingControl } from "../../ui/controls/ReadControls.js";
import { ValueRow } from "../../ui/SettingRow.js";
import { useTimeZone } from "../shell/Workspace.js";
import { nowRows } from "./hardware-now.js";
import { stateWords, watchName } from "./DeviceWatches.js";

/** How things are at a device: what it measures and notices, its doors and alarms, its battery. */
export function DeviceNow({
  device,
  reports,
  watches,
  isAway,
  power,
  connection,
  isSignalElsewhere = false,
}: {
  readonly device: string;
  readonly reports: readonly Omit<HardwareReport, "names">[];
  readonly watches: readonly DeviceWatch[];
  /** Tavi was not reached just now: nobody knows how its doors and alarms are. */
  readonly isAway: boolean;
  /** What it runs on, said where it does not say how full its battery is. */
  readonly power?: string | undefined;
  /** Whether it is connected, where the page says it nowhere else. */
  readonly connection?: string | undefined;
  /** The Wi-Fi signal has a place of its own on the page. */
  readonly isSignalElsewhere?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const timeZone = useTimeZone();
  const several = reports.length > 1;
  const rows = reports.flatMap((report) =>
    nowRows(t, locale, timeZone, device, report)
      .filter(({ key }) => !(isSignalElsewhere && key === "signal"))
      .map((row) => ({
        ...row,
        key: `${report.board ?? ""}/${row.key}`,
        label: several && report.board !== null ? t("settings.device.ofBoard", { name: row.label, board: report.board }) : row.label,
      })),
  );
  const runsOn = rows.some(({ key }) => key.endsWith("/battery")) ? undefined : power;
  if (rows.length + watches.length === 0 && runsOn === undefined && connection === undefined) return null;
  return (
    <SettingGroup title={t("settings.hardware.now")}>
      {connection === undefined ? null : <ValueRow label={t("device.now.connection")} value={connection} />}
      {watches.map((one) => (
        <ValueRow
          key={`watch ${one.board ?? ""}/${one.id}`}
          label={watchName(t, one, watches)}
          value={stateWords(t, one, isAway, timeZone)}
        />
      ))}
      {rows.map((row) =>
        "reading" in row ? (
          <ReadingControl
            key={row.key}
            view={row.reading.view}
            now={{ value: row.reading.value, ...(row.isOld ? { stale: true as const } : {}) }}
            label={row.label}
            help={row.help}
          />
        ) : (
          <ValueRow key={row.key} label={row.label} value={row.value} {...(row.help === undefined ? {} : { help: row.help })} />
        ),
      )}
      {runsOn === undefined ? null : <ValueRow label={t("device.power")} value={runsOn} />}
    </SettingGroup>
  );
}

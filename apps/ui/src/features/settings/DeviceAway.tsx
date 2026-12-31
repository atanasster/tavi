import type { ServedDeviceInfo } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import { DeviceKeeps } from "./DeviceKeeps.js";

const NEVER = "never";
/** The days there are to choose from; another that was said in the terminal is one of them too. */
const DAYS = [1, 3, 7, 14, 30, 60, 90, 180];

/** What is set of a device that comes and goes: when its person is told that it stays away, and whether what it said is kept. */
export function DeviceAway({
  device,
  save,
}: {
  readonly device: Pick<ServedDeviceInfo, "missedAfterDays" | "keepsSaid" | "comes" | "hasFaults">;
  readonly save: (next: { readonly missedAfterDays?: number | null; readonly keepsSaid?: boolean }) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const { missedAfterDays, comes } = device;
  const missed = useSetting(
    missedAfterDays === null ? NEVER : String(missedAfterDays),
    async (next) => await save({ missedAfterDays: next === NEVER ? null : Number(next) }),
  );
  const days = [...new Set([...DAYS, ...(missedAfterDays === null ? [] : [missedAfterDays])])].toSorted((one, other) => one - other);
  return (
    <SettingGroup title={t("settings.hardware.comes")} about={t("settings.hardware.comesAbout")}>
      <ChoiceRow
        label={t("settings.hardware.missed")}
        help={t(comes?.untold === true && missedAfterDays !== null ? "settings.hardware.missedUntold" : "settings.hardware.missedHelp")}
        setting={missed}
      >
        {days.map((count) => (
          <option key={count} value={String(count)}>
            {t("settings.hardware.missedAfter", { count })}
          </option>
        ))}
        <option value={NEVER}>{t("settings.hardware.missedNever")}</option>
      </ChoiceRow>
      <DeviceKeeps device={device} save={async (keepsSaid) => await save({ keepsSaid })} />
    </SettingGroup>
  );
}

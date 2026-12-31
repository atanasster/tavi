import type { HardwareManifest, ServedDeviceInfo } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { SwitchRow } from "../../ui/SettingRow.js";
import { SwitchField } from "../../ui/SwitchField.js";

/** What a device says that is kept for later: its last figures, for one that comes and goes, its faults, or both. */
type Kept = "said" | "faults" | "both";
const LABELS = {
  said: "settings.hardware.keeps",
  faults: "settings.hardware.keepsFaults",
  both: "settings.hardware.keepsBoth",
} as const satisfies Record<Kept, UiKey>;
const HELPS = {
  said: "settings.hardware.keepsHelp",
  faults: "settings.hardware.keepsFaultsHelp",
  both: "settings.hardware.keepsBothHelp",
} as const satisfies Record<Kept, UiKey>;
const ASKS = {
  said: "settings.hardware.keepsAsk",
  faults: "settings.hardware.keepsFaultsAsk",
  both: "settings.hardware.keepsBothAsk",
} as const satisfies Record<Kept, UiKey>;

const keptWhere = (comes: boolean, hasFaults: boolean): Kept | undefined =>
  comes ? (hasFaults ? "both" : "said") : hasFaults ? "faults" : undefined;

/** Which of it is kept of one that says this of itself, once that is approved; none, there is nothing to ask. */
export const keptOf = (declares: HardwareManifest["declares"]): Kept | undefined =>
  declares === undefined ? undefined : keptWhere(declares.comes === true, declares.faults.length > 0);

/** Whether what a device said is kept, on its page. */
export function DeviceKeeps({
  device: { keepsSaid, comes, hasFaults },
  save,
}: {
  readonly device: Pick<ServedDeviceInfo, "keepsSaid" | "comes" | "hasFaults">;
  readonly save: (keepsSaid: boolean) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const keeps = useSetting(keepsSaid, save);
  const kept = keptWhere(comes !== undefined, hasFaults === true);
  return kept === undefined ? null : <SwitchRow label={t(LABELS[kept])} help={t(HELPS[kept])} setting={keeps} />;
}

/** Asks it, as what the device says of itself is approved. */
export function KeepsField({
  kept,
  on,
  onChange,
}: {
  readonly kept: Kept;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  const t = useT();
  return <SwitchField label={t(LABELS[kept])} hint={t(ASKS[kept])} on={on} onToggle={() => onChange(!on)} />;
}

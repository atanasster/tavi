import {
  controlNote,
  nameAsWords,
  settingNow,
  settingCannot,
  settingView,
  type CapabilityValue,
  type ControlView,
  type SettingValue,
  type ShownDeviceSetting,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import { translateCore, useLocale, useT } from "../../lib/i18n.js";
import { Control } from "../../ui/controls/Control.js";
import type { ChangeSetting } from "./use-device-settings.js";

type Translate = ReturnType<typeof useT>;

/**
 * What a setting is called: by its maker, but for the one that Tavi knows of itself. One that its maker gave no title is
 * its program's own name as words, as a card of the home says it, and not `new_network`.
 */
export const nameOf = (t: Translate, { id, title, board }: ShownDeviceSetting): string => {
  const name = title ?? (id === "volume" ? t("settings.device.volume") : nameAsWords(id));
  return board === null ? name : t("settings.device.ofBoard", { name, board });
};

/** What it is to be, as far as anybody knows: what was wanted last, or else what the device says or its maker chose. */
const valueOf = ({ wanted, said, default: made }: ShownDeviceSetting): SettingValue | undefined => wanted ?? said?.value ?? made;

/** It may be changed from here now. */
export const isSettable = (setting: ShownDeviceSetting): boolean => settingCannot(setting) === undefined;

/** What its control does not say: how it is at the device, where that is something else, and why it cannot be changed. */
function settingWords(t: Translate, locale: Locale, view: ControlView, setting: ShownDeviceSetting): string | undefined {
  const { said, level } = setting;
  // What is in force against what was chosen is one sentence wherever a control of the home stands, and so here.
  const inForce = controlNote(translateCore, locale, view, settingNow(setting));
  const words = [
    ...(inForce === undefined ? (said === undefined ? [t("settings.device.unsaid")] : []) : [inForce]),
    ...(said === undefined || said.status === "applied" ? [] : [t(`settings.device.status.${said.status}`)]),
    // Why the device alone changes it is this page's to say: the view says only that it does.
    ...(view.cannot === undefined
      ? []
      : [
          t(
            view.cannot.why === "unapproved"
              ? "settings.device.held"
              : `settings.device.only.${level === "private" ? "private" : "safety"}`,
          ),
        ]),
  ];
  return words.length === 0 ? undefined : words.join(" ");
}

/** What of a device is set every day: how loud it is, and how bright. */
export const isEveryday = ({ id }: Pick<ShownDeviceSetting, "id">): boolean => id === "volume" || id === "brightness";

/**
 * One setting's row. Which control it has is the owner's rule for any capability of a home, by the form of its value alone;
 * what is said under it is this page's: what is wanted against what is in force, and why it cannot be changed from here.
 */
export function DeviceSettingRow({
  device,
  setting,
  label,
  change,
}: {
  readonly device: string;
  readonly setting: ShownDeviceSetting;
  readonly label: string;
  readonly change: ChangeSetting;
}) {
  const t = useT();
  const locale = useLocale();
  const view = settingView(device, setting);
  const value = valueOf(setting);
  return (
    <Control
      view={view}
      now={value === undefined ? undefined : { value }}
      // A setting is a yes or no, a figure or a word. A colour was sent nowhere, and is not said to be saved.
      set={async (next: CapabilityValue) =>
        typeof next === "object" ? { ok: false, message: translateCore("control.unknown") } : await change(setting, { value: next })
      }
      label={label}
      help={settingWords(t, locale, view, setting)}
    />
  );
}

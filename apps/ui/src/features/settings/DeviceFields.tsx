import { DEVICE_ABOUT_MAX } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Field } from "../../ui/Field.js";

/** The longest name of a device, and of where it stands. */
export const NAME_MAX = 40;

/** What the household calls a device, where it stands, and what it is in their words; empty for none. */
export interface DeviceWords {
  readonly name: string;
  readonly area: string;
  readonly about: string;
}

export const trimmed = ({ name, area, about }: DeviceWords): DeviceWords => ({
  name: name.trim(),
  area: area.trim(),
  about: about.trim(),
});

/** The fields of a device's name, place and own sentence. */
export function DeviceFields({ value, onChange }: { readonly value: DeviceWords; readonly onChange: (next: DeviceWords) => void }) {
  const t = useT();
  return (
    <>
      <Field label={t("settings.hardware.name")}>
        <input
          name="name"
          value={value.name}
          maxLength={NAME_MAX}
          autoComplete="off"
          onChange={(event) => onChange({ ...value, name: event.target.value })}
        />
      </Field>
      <Field label={t("settings.hardware.place")} hint={t("settings.hardware.placeHint")}>
        <input
          name="area"
          value={value.area}
          maxLength={NAME_MAX}
          autoComplete="off"
          onChange={(event) => onChange({ ...value, area: event.target.value })}
        />
      </Field>
      <Field label={t("settings.hardware.about")} hint={t("settings.hardware.aboutHint")}>
        <input
          name="about"
          value={value.about}
          maxLength={DEVICE_ABOUT_MAX}
          autoComplete="off"
          onChange={(event) => onChange({ ...value, about: event.target.value })}
        />
      </Field>
    </>
  );
}

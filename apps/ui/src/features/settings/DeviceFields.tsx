import { DEVICE_ABOUT_MAX, HomeNameSchema } from "@tavi/contracts";
import { useId } from "react";

import { translateCore, useT } from "../../lib/i18n.js";
import { Field } from "../../ui/Field.js";

/** The longest name of a device, and of a room. */
export const NAME_MAX = 40;

/** What the household calls a device, the room it stands in, and what it is in their words; empty for none. */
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

/** The fields of a device's name, room and own sentence. A room is one of the home's, or a new one that is added to them. */
export function DeviceFields({
  value,
  rooms,
  onChange,
}: {
  readonly value: DeviceWords;
  readonly rooms: readonly string[];
  readonly onChange: (next: DeviceWords) => void;
}) {
  const t = useT();
  const listId = useId();
  const area = value.area.trim();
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
      <Field
        label={t("settings.hardware.place")}
        hint={t("settings.hardware.placeHint")}
        error={area === "" || HomeNameSchema.safeParse(area).success ? undefined : translateCore("things.tick.roomBad")}
      >
        <input
          name="area"
          value={value.area}
          list={listId}
          autoComplete="off"
          onChange={(event) => onChange({ ...value, area: event.target.value })}
        />
      </Field>
      <datalist id={listId}>
        {rooms.map((room) => (
          <option key={room} value={room} />
        ))}
      </datalist>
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

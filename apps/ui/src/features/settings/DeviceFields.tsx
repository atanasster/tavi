import { DEVICE_ABOUT_MAX, HomeNameSchema, NamedDeviceNameSchema } from "@tavi/contracts";
import { useId } from "react";

import { translateCore, useT } from "../../lib/i18n.js";
import { Field } from "../../ui/Field.js";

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

/** Why what was typed is no name of a device, in the reader's language; none where it is one, or nothing was typed yet. */
export const deviceNameBad = (typed: string): string | undefined =>
  typed.trim() === "" || NamedDeviceNameSchema.safeParse(typed).success ? undefined : translateCore("error.hardware.badName");

/** Why what was typed is no name of a room; none where it is one, or the device stands in none. */
export const roomNameBad = (typed: string): string | undefined =>
  typed.trim() === "" || HomeNameSchema.safeParse(typed.trim()).success ? undefined : translateCore("things.tick.roomBad");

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
  return (
    <>
      <Field label={t("settings.hardware.name")} error={deviceNameBad(value.name)}>
        <input name="name" value={value.name} autoComplete="off" onChange={(event) => onChange({ ...value, name: event.target.value })} />
      </Field>
      <Field label={t("settings.hardware.place")} hint={t("settings.hardware.placeHint")} error={roomNameBad(value.area)}>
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

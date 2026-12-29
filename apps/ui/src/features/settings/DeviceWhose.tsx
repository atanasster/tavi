import { HOUSEHOLD_PRINCIPAL_ID, isHousehold, type DeviceTakers, type DeviceWhose } from "@tavi/contracts";
import type { ReactNode } from "react";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import { usePerson } from "../shell/Workspace.js";

/** Everybody at home, then each person, the reader as "me": the `<option>`s of a select, which reads them itself. */
function useTakers({ people }: Pick<DeviceTakers, "people">): readonly ReactNode[] {
  const t = useT();
  const me = usePerson();
  return [
    <option key={HOUSEHOLD_PRINCIPAL_ID} value={HOUSEHOLD_PRINCIPAL_ID}>
      {t("settings.hardware.whose.everyone")}
    </option>,
    ...people.map(({ id, name }) => (
      <option key={id} value={id}>
        {id === me ? t("settings.hardware.whose.me") : name}
      </option>
    )),
  ];
}

/** What it comes to that a device is this person's, or everybody's. */
function useMeaning({ people }: Pick<DeviceTakers, "people">): (whose: string) => string {
  const t = useT();
  const me = usePerson();
  return (whose) =>
    isHousehold(whose)
      ? t("settings.hardware.whose.everyoneHint")
      : whose === me
        ? t("settings.hardware.whose.meHint")
        : t("settings.hardware.whose.personHint", { name: people.find(({ id }) => id === whose)?.name ?? whose });
}

/** Whose a device is, on its page: whom it answers as, and what that means for whoever stands in front of it. */
export function DeviceWhoseRow({ whose, give }: { readonly whose: DeviceWhose; readonly give: (to: string) => Promise<Outcome<unknown>> }) {
  const t = useT();
  const setting = useSetting(whose.answersAs, give);
  const meaning = useMeaning(whose);
  const takers = useTakers(whose);
  return (
    <ChoiceRow label={t("settings.hardware.whose")} help={meaning(setting.value)} setting={setting}>
      {takers}
    </ChoiceRow>
  );
}

/** The same, asked of a device that is let in. */
export function DeviceWhoseField({
  takers,
  value,
  onChange,
}: {
  readonly takers: DeviceTakers;
  readonly value: string;
  readonly onChange: (whose: string) => void;
}) {
  const t = useT();
  const meaning = useMeaning(takers);
  const options = useTakers(takers);
  return (
    <Field label={t("settings.hardware.whose")} hint={meaning(value)}>
      {(control) => (
        <Select {...control} value={value} onChange={({ target }) => onChange(target.value)}>
          {options}
        </Select>
      )}
    </Field>
  );
}

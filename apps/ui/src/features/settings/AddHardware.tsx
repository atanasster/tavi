import { useState } from "react";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { NAME_MAX } from "./DeviceFields.js";

/** Asks what the home calls a new device. */
export function AddHardware({
  add,
  onClose,
}: {
  readonly add: (name: string) => Promise<string | undefined>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const { saving, failure, submit } = useFormSubmit(name.trim() !== "", async () => await add(name.trim()), onClose);
  return (
    <Modal title={t("settings.hardware.addTitle")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p>{t("settings.hardware.addAbout")}</p>
        <Field label={t("settings.hardware.name")} hint={t("settings.hardware.nameHint")}>
          <input name="name" value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving || name.trim() === ""}>
            {t("settings.hardware.addYes")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

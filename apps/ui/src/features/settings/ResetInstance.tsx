import { useState } from "react";

import { RESET_INSTANCE_CONFIRMATION } from "@tavi/contracts";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { ActionRow, ValueRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import { FormFailure } from "./FormParts.js";
import { resetInstance } from "./workspace-api.js";

/**
 * Everything Tavi keeps, deleted as if it had just been installed. It cannot be undone, so the person types the word
 * first; Tavi then stops, deletes and starts again with nothing, and the page starts over once it is back.
 */
export function ResetInstance({
  onReset,
  household = false,
}: {
  readonly onReset?: (() => void) | undefined;
  /** People sign in to this Tavi: deleting everybody's things is left to its computer. */
  readonly household?: boolean | undefined;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [resetting, setResetting] = useState(false);
  const label = t("settings.reset.title");
  const details = (
    <CommandDetails of={label} command="tavi reset --yes">
      {withParts(t("settings.reset.more"), { backup: <Command>tavi backup</Command> })}
    </CommandDetails>
  );
  if (household)
    return <ValueRow label={label} help={t("settings.reset.household")} value={t("settings.action.onComputer")} details={details} />;
  return (
    <>
      <ActionRow
        label={label}
        help={t("settings.reset.help")}
        state={resetting ? <span role="status">{t("settings.reset.resetting")}</span> : undefined}
        deeds={resetting ? [] : [{ label: t("settings.action.deleteOpen"), asks: true, danger: true, onPress: () => setAsking(true) }]}
        details={details}
      />
      {asking ? (
        <ResetDialog
          onClose={() => setAsking(false)}
          onDone={() => {
            setResetting(true);
            onReset?.();
          }}
        />
      ) : null}
    </>
  );
}

function ResetDialog({ onClose, onDone }: { readonly onClose: () => void; readonly onDone: () => void }) {
  const t = useT();
  const { client } = useWorkspace();
  const [typed, setTyped] = useState("");
  const confirmed = typed === RESET_INSTANCE_CONFIRMATION;
  const { saving, failure, submit } = useFormSubmit(
    confirmed,
    async () => {
      const outcome = await resetInstance(client);
      if (!outcome.ok) return outcome.message;
      onDone();
      return undefined;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.reset.confirmTitle")} busy={saving} onClose={onClose}>
      <form
        className="form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p>{t("settings.reset.confirmBody")}</p>
        <Field label={withParts(t("settings.reset.type"), { word: <code>{RESET_INSTANCE_CONFIRMATION}</code> })}>
          <input
            value={typed}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
        <FormFailure message={failure} />
        <div className="actions">
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t("ui.confirm.cancel")}
          </Button>
          <Button variant="destructive" type="submit" disabled={saving || !confirmed}>
            {saving ? t("settings.reset.working") : t("settings.reset.title")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

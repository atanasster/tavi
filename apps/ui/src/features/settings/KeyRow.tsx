import { useState, type ReactNode } from "react";

import { useAction, useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { Modal } from "../../ui/Modal.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import { credentialActions } from "./credentials-api.js";
import { FormActions, FormFailure } from "./FormParts.js";
import { KeyField } from "./PasswordInput.js";

/** Whether a key is stored under `reference`, never the key: `undefined` until the owner has said, or why it could not. */
export function useKeyStored(reference: string): {
  readonly stored: boolean | undefined;
  readonly error: string | undefined;
  readonly reload: () => void;
} {
  const { client } = useWorkspace();
  const { data, error, reload } = useLoaded(() => credentialActions.list(client));
  const listed = data?.credentials;
  return { stored: Array.isArray(listed) ? listed.includes(reference) : undefined, error, reload };
}

/** A service's own key, on a row: added or replaced in a dialog, and never shown again. */
export function KeyRow({
  label,
  help,
  reference,
  stored,
  onChanged,
}: {
  readonly label: string;
  readonly help: ReactNode;
  readonly reference: string;
  /** From `useKeyStored`. */
  readonly stored: boolean;
  readonly onChanged: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { busy, note, tone, run, clear } = useAction(onChanged);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <ActionRow
        label={label}
        help={help}
        busy={busy !== undefined}
        error={tone === "failure" ? note : undefined}
        state={stored ? t("settings.key.stored") : undefined}
        deeds={[{ label: t(stored ? "settings.key.replace" : "settings.key.add"), asks: true, onPress: () => setAdding(true) }]}
        more={
          stored
            ? [
                {
                  label: t("settings.key.remove"),
                  danger: true,
                  onSelect: () =>
                    void run("remove", async () => mapOutcome(await credentialActions.remove(client, reference), () => undefined)),
                },
              ]
            : []
        }
        details={<CommandDetails of={label} command={`tavi credentials set ${reference}`} />}
      />
      {adding ? (
        <KeyDialog
          label={label}
          reference={reference}
          onClose={() => setAdding(false)}
          onStored={() => {
            clear();
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}

/** Asks for one key's value and stores it: what is there is replaced, and never shown. */
export function KeyDialog({
  label,
  reference,
  onClose,
  onStored,
}: {
  readonly label: string;
  readonly reference: string;
  readonly onClose: () => void;
  readonly onStored: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const [key, setKey] = useState("");
  const { saving, failure, submit } = useFormSubmit(
    key.trim() !== "",
    async () => {
      const stored = await credentialActions.set(client, { reference, value: key });
      if (!stored.ok) return stored.message;
      onStored();
      return undefined;
    },
    onClose,
  );
  return (
    <Modal title={label} busy={saving} onClose={onClose}>
      <form
        className="form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <KeyField label={label} id={`${reference}-key`} value={key} onChange={setKey} />
        <FormFailure message={failure} />
        <FormActions
          saving={saving}
          disabled={saving || key.trim() === ""}
          cancelDisabled={saving}
          label={t("settings.rhumb.store")}
          busyLabel={t("settings.rhumb.storing")}
          onCancel={onClose}
        />
      </form>
    </Modal>
  );
}

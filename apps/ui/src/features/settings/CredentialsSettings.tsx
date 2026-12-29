import { useState } from "react";

import type { CredentialUse } from "@tavi/contracts";

import { useAction, useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { mapOutcome, type Outcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ValueRow } from "../../ui/SettingRow.js";
import { HEALTH_BADGE } from "../apps/model.js";
import { useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import {
  credentialActions,
  validateCredentialForm,
  type CredentialEncryptionStatus,
  type CredentialFormValues,
} from "./credentials-api.js";
import { FormActions, FormFailure } from "./FormParts.js";
import { isSignIn, keyNames, stopsWithout, usedBy } from "./key-words.js";
import { KeyDialog } from "./KeyRow.js";
import { PasswordInput } from "./PasswordInput.js";

/** A stored key as its row names it. */
interface StoredKey {
  readonly reference: string;
  readonly name: string;
  readonly uses: readonly CredentialUse[];
}

const NO_USE: readonly CredentialUse[] = [];

/**
 * Settings → Advanced → Stored keys: each key Tavi keeps, named by what uses it, with how that is now. A value is
 * typed into a masked field, crosses once to where it is kept, and is never read back: the list says what is stored,
 * never what it holds.
 */
export function CredentialsSettings() {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => credentialActions.list(client, { uses: true }));
  const { busy, note, tone, run, say } = useAction(reload);
  const [replacing, setReplacing] = useState<StoredKey>();
  const [deleting, setDeleting] = useState<StoredKey>();
  const [adding, setAdding] = useState(false);
  const references = data?.credentials ?? [];
  // An owner that could not read the apps says nothing of any: that is not the same as unused.
  const known = data?.uses !== undefined;
  const usesOf = (reference: string): readonly CredentialUse[] => data?.uses?.[reference] ?? NO_USE;
  const names = keyNames(t, references, usesOf);
  const keys = references
    .map((reference): StoredKey => ({ reference, name: names.get(reference) ?? reference, uses: usesOf(reference) }))
    // Those that nothing uses last: they are the ones to look through and delete.
    .sort((a, b) => Number(a.uses.length === 0) - Number(b.uses.length === 0) || a.name.localeCompare(b.name));
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.credentials.title")} description={t("settings.credentials.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined ? null : (
        <>
          <SettingGroup title={t("settings.keys.stored")} list>
            {keys.length === 0 ? <ValueRow label={t("settings.keys.none")} /> : null}
            {keys.map((key) => (
              <KeyOnRow
                key={key.reference}
                of={key}
                known={known}
                busy={busy !== undefined}
                onReplace={() => setReplacing(key)}
                onDelete={() => setDeleting(key)}
              />
            ))}
          </SettingGroup>
          <SettingGroup title={t("settings.keys.kept")}>
            {data.encryption === undefined ? null : <Encryption status={data.encryption} />}
            <ActionRow
              label={t("settings.keys.add")}
              help={t("settings.keys.addHelp")}
              deeds={[{ label: t("settings.key.add"), name: t("settings.keys.addName"), asks: true, onPress: () => setAdding(true) }]}
              details={<CommandDetails of={t("settings.keys.add")} command="tavi credentials set <name> --file <path>" />}
            />
            {data.unusable.length === 0 ? null : (
              <ValueRow
                label={t("settings.keys.unusable")}
                help={t("settings.keys.unusableHelp")}
                value={data.unusable.length}
                details={
                  <Details of={t("settings.keys.unusable")}>
                    <code>{data.unusable.join(", ")}</code>
                  </Details>
                }
              />
            )}
          </SettingGroup>
        </>
      )}
      {replacing === undefined ? null : (
        <KeyDialog
          label={replacing.name}
          reference={replacing.reference}
          onClose={() => setReplacing(undefined)}
          onStored={() => {
            say(t("settings.keys.replaced", { name: replacing.name }));
            reload();
          }}
        />
      )}
      {deleting === undefined ? null : (
        <Confirm
          title={t("settings.keys.deleteTitle", { name: deleting.name })}
          message={`${stopsWithout(t, deleting.uses, known)} ${t("settings.keys.forGood")}`}
          action={t("settings.action.delete")}
          onClose={() => setDeleting(undefined)}
          onConfirm={() =>
            run("delete", async () => {
              const removed = await credentialActions.remove(client, deleting.reference);
              return mapOutcome(removed, () => t("settings.keys.deleted", { name: deleting.name }));
            })
          }
        />
      )}
      {adding ? (
        <AddKeyDialog
          stored={references}
          onClose={() => setAdding(false)}
          save={async (values) => {
            const outcome = await credentialActions.set(client, values);
            if (outcome.ok) {
              say(outcome.value);
              reload();
            }
            return outcome;
          }}
        />
      ) : null}
    </section>
  );
}

function KeyOnRow({
  of: { reference, name, uses },
  known,
  busy,
  onReplace,
  onDelete,
}: {
  readonly of: StoredKey;
  readonly known: boolean;
  readonly busy: boolean;
  readonly onReplace: () => void;
  readonly onDelete: () => void;
}) {
  const t = useT();
  const health = uses.find((use) => use.health !== undefined && use.health !== "ready")?.health;
  const signIn = isSignIn(reference, uses);
  const badge = health === undefined ? undefined : HEALTH_BADGE[health];
  return (
    <ActionRow
      label={name}
      help={known ? usedBy(t, uses) : undefined}
      state={badge === undefined ? undefined : <span className={`badge badge-${badge.tone}`}>{t(badge.textKey)}</span>}
      busy={busy}
      deeds={
        signIn ? [] : [{ label: t("settings.key.replace"), name: t("settings.keys.replaceName", { name }), asks: true, onPress: onReplace }]
      }
      more={[{ label: t("settings.action.deleteOpen"), danger: true, onSelect: onDelete }]}
      details={
        <Details of={name}>
          <code>{reference}</code>
          {signIn ? (
            <p>{t(uses.some(({ by }) => by === "models") ? "settings.keys.signInAgainModels" : "settings.keys.signInAgain")}</p>
          ) : null}
        </Details>
      }
    />
  );
}

/** Whether the keys are encrypted where they are kept, and where the key to them is, as `tavi credentials key` says it. */
function Encryption({ status }: { readonly status: CredentialEncryptionStatus }) {
  const t = useT();
  const label = t("settings.keys.encryption");
  if (status.kept === "none")
    return (
      <ValueRow
        label={label}
        help={t("settings.keys.plainHelp")}
        value={<span className="badge badge-warning">{t("settings.keys.plain")}</span>}
        details={<CommandDetails of={label} command="tavi credentials encrypt" />}
      />
    );
  return (
    <ValueRow
      label={label}
      help={
        status.kept === "keychain"
          ? status.keychain === undefined
            ? t("settings.credentials.encryptedOsKeychain")
            : t("settings.credentials.encryptedKeychain", { keychain: status.keychain })
          : t(status.kept === "systemd" ? "settings.credentials.encryptedSystemd" : "settings.credentials.encryptedFile")
      }
      value={t("settings.keys.encrypted")}
      details={<CommandDetails of={label} command="tavi credentials key" />}
    />
  );
}

/** A key typed in under a name of its own, which a plugin's settings or a command then name. */
function AddKeyDialog({
  stored,
  save,
  onClose,
}: {
  readonly stored: readonly string[];
  readonly save: (values: CredentialFormValues) => Promise<Outcome<string | undefined>>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [values, setValues] = useState<CredentialFormValues>({ reference: "", value: "" });
  const errors = validateCredentialForm(values);
  const valid = Object.keys(errors).length === 0;
  const { touched, saving, failure, submit } = useFormSubmit(
    valid,
    async () => {
      const outcome = await save(values);
      return outcome.ok ? undefined : outcome.message;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.keys.add")} busy={saving} onClose={onClose}>
      <form
        className="form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t("settings.credentials.reference")} error={touched ? errors.reference : undefined}>
          <input
            autoComplete="off"
            autoCapitalize="none"
            value={values.reference}
            placeholder={t("settings.credentials.referencePlaceholder")}
            onChange={(event) => setValues({ ...values, reference: event.target.value })}
          />
        </Field>
        {/* Storing it replaces the value there is: said before it is done. */}
        {stored.includes(values.reference) ? <Notice>{t("settings.credentials.replaces", { reference: values.reference })}</Notice> : null}
        <Field label={t("settings.credentials.value")} error={touched ? errors.value : undefined}>
          {(control) => (
            <PasswordInput
              id={control.id}
              value={values.value}
              placeholder={t("settings.secret.paste")}
              invalid={control["aria-invalid"] === true}
              describedBy={control["aria-describedby"]}
              onChange={(value) => setValues({ ...values, value })}
            />
          )}
        </Field>
        <FormFailure message={failure} />
        <FormActions
          saving={saving}
          disabled={saving || (touched && !valid)}
          cancelDisabled={saving}
          label={t("settings.rhumb.store")}
          busyLabel={t("settings.rhumb.storing")}
          onCancel={onClose}
        />
      </form>
    </Modal>
  );
}

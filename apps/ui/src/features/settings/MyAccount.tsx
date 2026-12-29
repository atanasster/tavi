import { useEffect, useState } from "react";

import type { PeopleMeResult, PeoplePayload, WorkspaceSettingsAnswer } from "@tavi/contracts";
import { isLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from "@tavi/contracts/i18n";

import { useAction, useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { currentLocale, setLocale, useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { Field } from "../../ui/Field.js";
import { NewPassword } from "../../ui/NewPassword.js";
import { Failure, LoadState, PageHead, PageNote } from "../../ui/Parts.js";
import { Modal } from "../../ui/Modal.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ChoiceRow, TextRow } from "../../ui/SettingRow.js";
import { KeptUsername } from "../../ui/KeptUsername.js";
import type { AccountActions } from "../shell/account.js";
import { useWorkspace } from "../shell/Workspace.js";
import { personRenamed } from "../startup/person.js";
import { BrowserProfile } from "./BrowserSettings.js";
import { FormActions } from "./FormParts.js";
import { SignedInOn } from "./MyDevices.js";
import { timeZoneOptions, workspaceSettingsActions } from "./workspace-api.js";

type Profile = Omit<Extract<PeoplePayload, { action: "profile" }>, "action">;

/** The option of a picker that chooses nothing of one's own. */
const HOUSEHOLD = "";

/** Set as a new language is saved: the page is drawn anew in it, and the new one still says it was. */
let savedAnew = false;

/**
 * Settings → My account: what this person is called, their password, the language and time zone Tavi uses with them,
 * where they are signed in, and what its browser keeps for them.
 */
export function MyAccount({ account, onChanged }: { readonly account: AccountActions; readonly onChanged: () => void }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const me = useLoaded(() => ask<PeopleMeResult>(client, "people", { action: "me" }));
  const household = useLoaded<WorkspaceSettingsAnswer>(() => workspaceSettingsActions.load(client, workspaceId));
  const { busy, note, tone, run, say } = useAction(() => undefined);
  const [passwords, setPasswords] = useState(0);
  const person = me.data?.person;
  const { effective } = household.data ?? {};
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.account.title")} description={t("settings.account.description")} />
      <LoadState
        error={me.error ?? household.error}
        reload={me.error === undefined ? household.reload : me.reload}
        loading={person === undefined || effective === undefined}
      >
        <PageNote tone={tone} note={note} />
      </LoadState>
      {person === undefined || effective === undefined ? null : (
        <>
          <You
            person={person}
            household={effective}
            onSaved={() => {
              me.reload();
              onChanged();
            }}
            onPassword={() => {
              // It signed the other devices out.
              setPasswords((count) => count + 1);
              say(t("settings.account.passwordChanged"));
            }}
          />
          <SignedInOn account={account} busy={busy} run={run} readAgain={passwords} />
          {household.data?.disabledPlugins?.includes("tavi.browser") === true ? null : <BrowserProfile busy={busy} run={run} />}
        </>
      )}
    </section>
  );
}

function You({
  person,
  household,
  onSaved,
  onPassword,
}: {
  readonly person: PeopleMeResult["person"];
  /** What applies to whoever chose nothing of their own. */
  readonly household: WorkspaceSettingsAnswer["effective"];
  readonly onSaved: () => void;
  readonly onPassword: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const [asking, setAsking] = useState(false);
  const save = async (change: Profile): Promise<Outcome<PeopleMeResult>> => {
    const saved = await ask<PeopleMeResult>(client, "people", { action: "profile", ...change });
    if (saved.ok) onSaved();
    return saved;
  };
  const name = useSetting(person.name, async (next) => {
    const saved = await save({ name: next });
    if (saved.ok && saved.value.person.name !== person.name) personRenamed(person.name, saved.value.person.name);
    return saved;
  });
  const language = useSetting<string>(
    person.language ?? HOUSEHOLD,
    async (next) => {
      const saved = await save({ language: isLocale(next) ? next : null });
      if (saved.ok) {
        const spoken = saved.value.person.language ?? household.locale ?? "en";
        savedAnew = spoken !== currentLocale();
        await setLocale(spoken);
      }
      return saved;
    },
    { justSaved: savedAnew },
  );
  useEffect(() => {
    savedAnew = false;
  }, []);
  const timezone = useSetting<string>(person.timezone ?? HOUSEHOLD, (next) => save({ timezone: next === HOUSEHOLD ? null : next }));
  return (
    <SettingGroup title={t("settings.account.you")}>
      <TextRow
        label={t("settings.account.name")}
        help={t("settings.account.nameHint")}
        name="person"
        autoComplete="nickname"
        setting={name}
      />
      <ActionRow
        label={t("settings.account.password")}
        help={t("settings.account.passwordAbout")}
        deeds={[
          {
            label: t("settings.account.passwordChange"),
            name: t("settings.account.passwordChangeLabel"),
            asks: true,
            onPress: () => setAsking(true),
          },
        ]}
      />
      <ChoiceRow label={t("settings.language.label")} help={t("settings.account.languageHint")} setting={language}>
        <option value={HOUSEHOLD}>{t("settings.account.household", { value: LOCALE_NAMES[household.locale ?? "en"] })}</option>
        {SUPPORTED_LOCALES.map((locale) => (
          <option key={locale} value={locale}>
            {LOCALE_NAMES[locale]}
          </option>
        ))}
      </ChoiceRow>
      <ChoiceRow
        label={t("settings.general.timezone")}
        help={t("settings.account.timezoneHint")}
        search={t("settings.general.searchZones")}
        setting={timezone}
      >
        <option value={HOUSEHOLD}>{t("settings.account.household", { value: household.timezone })}</option>
        {timeZoneOptions(person.timezone ?? household.timezone).map((zone) => (
          <option key={zone} value={zone}>
            {zone}
          </option>
        ))}
      </ChoiceRow>
      {asking ? <ChangePassword name={person.name} onClose={() => setAsking(false)} onDone={onPassword} /> : null}
    </SettingGroup>
  );
}

/** A new password, with the present one to show that it is this person who asks. */
function ChangePassword({ name, onClose, onDone }: { readonly name: string; readonly onClose: () => void; readonly onDone: () => void }) {
  const t = useT();
  const { client } = useWorkspace();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const { saving, failure, submit } = useFormSubmit(
    current !== "" && next !== "",
    async () => {
      const answer = await ask(client, "people", { action: "password", current, next });
      if (!answer.ok) return answer.message;
      onDone();
      return undefined;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.account.passwordSubmit")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <KeptUsername name={name} />
        <Field label={t("settings.account.passwordNow")}>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
        <NewPassword label={t("settings.account.passwordNext")} value={next} onChange={setNext} />
        {failure === undefined ? null : <Failure>{failure}</Failure>}
        <FormActions
          saving={saving}
          label={t("settings.account.passwordSubmit")}
          onCancel={onClose}
          cancelDisabled={saving}
          disabled={saving || current === "" || next === ""}
        />
      </form>
    </Modal>
  );
}

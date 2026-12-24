import { useEffect, useState } from "react";

import type { PeopleMeResult, PeoplePayload, WorkspaceSettingsAnswer } from "@tavi/contracts";
import { isLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from "@tavi/contracts/i18n";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { currentLocale, setLocale, translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { NewPassword } from "../../ui/NewPassword.js";
import { LoadState, PageHead, PageNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { KeptUsername } from "../../ui/KeptUsername.js";
import { useWorkspace } from "../shell/Workspace.js";
import { personRenamed } from "../startup/person.js";
import { BrowserProfile } from "./BrowserSettings.js";
import { timeZoneOptions, workspaceSettingsActions } from "./workspace-api.js";

type Profile = Omit<Extract<PeoplePayload, { action: "profile" }>, "action">;

/** The option of a picker that chooses nothing of one's own. */
const HOUSEHOLD = "";

/** Set as a new language is saved: the page is drawn anew in it, and the new one still says it was. */
let savedAnew = false;

/** Settings → My account: what this person is called, the language and time zone Tavi uses with them, their password, and what its browser keeps for them. */
export function MyAccount({ onChanged }: { readonly onChanged: () => void }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const me = useLoaded(() => ask<PeopleMeResult>(client, "people", { action: "me" }));
  const household = useLoaded<WorkspaceSettingsAnswer>(() => workspaceSettingsActions.load(client, workspaceId));
  const { busy, note, tone, run } = useAction(me.reload);
  const [anew, setAnew] = useState(savedAnew);
  useEffect(() => {
    savedAnew = false;
  }, []);
  const [name, setName] = useState("");
  const person = me.data?.person;
  useEffect(() => setName(person?.name ?? ""), [person?.name]);

  const save = async (change: Profile): Promise<void> => {
    setAnew(false);
    await run("profile", async (): Promise<Outcome<string>> => {
      const saved = await ask<PeopleMeResult>(client, "people", { action: "profile", ...change });
      if (!saved.ok) return saved;
      const next = saved.value.person;
      if (change.language !== undefined) {
        const spoken = next.language ?? household.data?.effective.locale ?? "en";
        savedAnew = spoken !== currentLocale();
        await setLocale(spoken);
      }
      if (person !== undefined && next.name !== person.name) personRenamed(person.name, next.name);
      onChanged();
      return { ok: true, value: translateNow("settings.account.saved") };
    });
  };
  const { effective } = household.data ?? {};
  return (
    <section className="settings">
      <PageHead className="settings-head" title={t("settings.account.title")} description={t("settings.account.description")} />
      <LoadState
        error={me.error ?? household.error}
        reload={me.error === undefined ? household.reload : me.reload}
        loading={person === undefined || effective === undefined}
      >
        <PageNote tone={tone} note={note ?? (anew ? t("settings.account.saved") : undefined)} />
      </LoadState>
      {person === undefined || effective === undefined ? null : (
        <>
          <form
            className="form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() !== "" && name.trim() !== person.name) void save({ name: name.trim() });
            }}
          >
            <Field label={t("settings.account.name")} hint={t("settings.account.nameHint")}>
              <input name="person" autoComplete="nickname" value={name} onChange={(event) => setName(event.target.value)} />
            </Field>
            <div className="actions">
              <Button type="submit" disabled={busy !== undefined || name.trim() === "" || name.trim() === person.name}>
                {t("settings.action.save")}
              </Button>
            </div>
          </form>
          <div className="form">
            <Field label={t("settings.language.label")} hint={t("settings.account.languageHint")}>
              {({ id, "aria-describedby": describedBy }) => (
                <Select
                  id={id}
                  {...(describedBy === undefined ? {} : { "aria-describedby": describedBy })}
                  value={person.language ?? HOUSEHOLD}
                  disabled={busy !== undefined}
                  onChange={({ target }) => void save({ language: isLocale(target.value) ? target.value : null })}
                >
                  <option value={HOUSEHOLD}>{t("settings.account.household", { value: LOCALE_NAMES[effective.locale ?? "en"] })}</option>
                  {SUPPORTED_LOCALES.map((locale) => (
                    <option key={locale} value={locale}>
                      {LOCALE_NAMES[locale]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t("settings.general.timezone")} hint={t("settings.account.timezoneHint")}>
              {({ id, "aria-describedby": describedBy }) => (
                <Select
                  id={id}
                  {...(describedBy === undefined ? {} : { "aria-describedby": describedBy })}
                  value={person.timezone ?? HOUSEHOLD}
                  searchable
                  focusSearch
                  searchPlaceholder={t("settings.general.searchZones")}
                  disabled={busy !== undefined}
                  onChange={({ target }) => void save({ timezone: target.value === HOUSEHOLD ? null : target.value })}
                >
                  <option value={HOUSEHOLD}>{t("settings.account.household", { value: effective.timezone })}</option>
                  {timeZoneOptions(person.timezone ?? effective.timezone).map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <ChangePassword name={person.name} />
          {household.data?.disabledPlugins?.includes("tavi.browser") === true ? null : <BrowserProfile busy={busy} run={run} />}
        </>
      )}
    </section>
  );
}

function ChangePassword({ name }: { readonly name: string }) {
  const t = useT();
  const { client } = useWorkspace();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const { busy, note, tone, run } = useAction(() => undefined);
  const change = async (): Promise<void> =>
    await run("password", async () => {
      const answer = mapOutcome(await ask(client, "people", { action: "password", current, next }), () =>
        translateNow("settings.account.passwordChanged"),
      );
      if (answer.ok) {
        setCurrent("");
        setNext("");
      }
      return answer;
    });
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy === undefined && current !== "" && next !== "") void change();
      }}
    >
      <h2>{t("settings.account.password")}</h2>
      <p className="muted">{t("settings.account.passwordAbout")}</p>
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
      <PageNote tone={tone} note={note} />
      <div className="actions">
        <Button type="submit" disabled={busy !== undefined || current === "" || next === ""}>
          {t("settings.account.passwordSubmit")}
        </Button>
      </div>
    </form>
  );
}

import { useEffect } from "react";

import { isLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from "@tavi/contracts/i18n";

import { useSetting } from "../../hooks/use-setting.js";
import { currentLocale, setLocale, useT } from "../../lib/i18n.js";
import { Command } from "../../ui/Command.js";
import { PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { useSaveSetting, useWorkspaceSettings, type HeldSettings } from "./use-workspace-settings.js";
import { timeZoneOptions } from "./workspace-api.js";

/** The option of the time zones that follows the computer Tavi runs on. */
const COMPUTER = "";

/** Set as a new language is saved: the page is drawn anew in it, and the new one still says it was. */
let savedAnew = false;

/**
 * The language Tavi speaks and the time zone it tells the time in, as the workspace has them: one person's own where
 * nobody signs in, and otherwise what applies to whoever chose none under Account.
 */
export function HomeDefaults({ household = false }: { /** People sign in to this Tavi. */ readonly household?: boolean }) {
  const { section, state, reload, replace } = useWorkspaceSettings();
  return (
    <>
      {state}
      {section === undefined ? null : <Defaults answer={section.answer} reload={reload} replace={replace} household={household} />}
    </>
  );
}

function Defaults({ household, ...held }: HeldSettings & { readonly household: boolean }) {
  const t = useT();
  const { effective, settings, hostTimezone } = held.answer;
  const save = useSaveSetting(held);
  const language = useSetting<string>(
    effective.locale ?? "en",
    async (next) => {
      if (!isLocale(next)) return { ok: true, value: undefined };
      const saved = await save("locale", next);
      // The reader may have a language of their own where people sign in: the page stays in it.
      if (saved.ok && !household) {
        savedAnew = next !== currentLocale();
        await setLocale(next);
      }
      return saved;
    },
    { justSaved: savedAnew },
  );
  useEffect(() => {
    savedAnew = false;
  }, []);
  const timezone = useSetting<string>(settings.timezone ?? COMPUTER, (next) => save("timezone", next === COMPUTER ? undefined : next));
  return (
    <SettingGroup
      title={t(household ? "settings.home.title" : "settings.account.you")}
      {...(household ? { about: t("settings.home.about") } : {})}
    >
      {effective.locale === undefined ? null : (
        <ChoiceRow label={t("settings.language.label")} help={t("settings.language.hint")} setting={language}>
          {SUPPORTED_LOCALES.map((locale) => (
            <option key={locale} value={locale}>
              {LOCALE_NAMES[locale]}
            </option>
          ))}
        </ChoiceRow>
      )}
      <ChoiceRow
        label={t("settings.general.timezone")}
        help={t("settings.account.timezoneHint")}
        setting={timezone}
        search={t("settings.general.searchZones")}
      >
        <option value={COMPUTER}>{t("settings.home.computerZone", { zone: hostTimezone })}</option>
        {timeZoneOptions(settings.timezone ?? hostTimezone).map((zone) => (
          <option key={zone} value={zone}>
            {zone}
          </option>
        ))}
      </ChoiceRow>
    </SettingGroup>
  );
}

/** Settings → Account where nobody signs in: there is one person, and no password, name or device to see to. */
export function SoloAccount() {
  const t = useT();
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.account.title")} description={t("settings.account.solo")} />
      <HomeDefaults />
      <p className="setting-help">{withParts(t("settings.devices.hubOff"), { command: <Command>tavi hub on</Command> })}</p>
    </section>
  );
}

import { SERPAPI_CREDENTIAL_REF } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { LoadError, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { SwitchRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { CommandDetails } from "./CommandDetails.js";
import { KeyRow, useKeyStored } from "./KeyRow.js";
import { useSaveSetting, useWorkspaceSettings, type HeldSettings } from "./use-workspace-settings.js";

/** Where a free SerpApi key is had: 250 searches a month. */
const SERPAPI_SIGN_UP_URL = "https://serpapi.com/users/sign_up";

/**
 * Settings → Abilities → Flights: Kiwi.com's public search, and Google Flights beside it, read from its own page for
 * one-way trips or through SerpApi, with the reader's key, for return trips too.
 */
export function FlightsSettings() {
  const t = useT();
  const { section, state, off, reload, replace } = useWorkspaceSettings();
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.tools.flights.title")} description={t("settings.tools.flights.about")} />
      {state}
      {section === undefined ? null : off("tavi.flights") ? (
        <p>{t("settings.abilities.pluginOff")}</p>
      ) : (
        <Rows answer={section.answer} reload={reload} replace={replace} />
      )}
    </section>
  );
}

function Rows(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const { effective } = held.answer;
  const search = useSetting(effective.travelFlightSearch !== false, (on) => save("travelFlightSearch", on ? undefined : "off"));
  const google = useSetting(effective.travelGoogleFlights !== false, (on) => save("travelGoogleFlights", on ? undefined : "off"));
  const { stored, error, reload: reloadKey } = useKeyStored(SERPAPI_CREDENTIAL_REF);
  return (
    <SettingGroup title={t("settings.tools.flights.where")}>
      <SwitchRow
        label={t("settings.tools.flights.kiwi")}
        help={t(search.value ? "settings.tools.flights.on" : "settings.tools.flights.off")}
        setting={search}
        details={<CommandDetails of={t("settings.tools.flights.kiwi")} command="tavi config set travel.flightSearch off" />}
      />
      <SwitchRow
        label={t("settings.tools.flights.google")}
        help={t(stored === true ? "settings.tools.flights.googleKey" : "settings.tools.flights.googlePage")}
        setting={google}
        disabled={!search.value}
        details={<CommandDetails of={t("settings.tools.flights.google")} command="tavi config set travel.googleFlights off" />}
      />
      {error === undefined ? null : <LoadError error={error} reload={reloadKey} />}
      {stored === undefined || !search.value || !google.value ? null : (
        <KeyRow
          label={t("settings.tools.flights.key")}
          help={withParts(t("settings.tools.flights.noKey"), {
            serpapi: (
              <a href={SERPAPI_SIGN_UP_URL} target="_blank" rel="noreferrer">
                SerpApi
              </a>
            ),
          })}
          reference={SERPAPI_CREDENTIAL_REF}
          stored={stored}
          onChanged={reloadKey}
        />
      )}
    </SettingGroup>
  );
}

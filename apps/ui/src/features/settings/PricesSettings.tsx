import { FINNHUB_CREDENTIAL_REF } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { LoadState, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { withParts } from "../../ui/with-parts.js";
import { KeyRow, useKeyStored } from "./KeyRow.js";

const FINNHUB_SIGN_UP_URL = "https://finnhub.io/register";

/** Settings → Abilities → Share prices: the reader's Finnhub key, with which a price is one quick answer. */
export function PricesSettings() {
  const t = useT();
  const { stored, error, reload } = useKeyStored(FINNHUB_CREDENTIAL_REF);
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.tools.prices.title")} description={t("settings.tools.prices.about")} />
      <LoadState error={error} reload={reload} loading={stored === undefined} />
      {stored === undefined ? null : (
        <SettingGroup title={t("settings.tools.prices.where")}>
          <KeyRow
            label={t("settings.tools.prices.key")}
            help={
              stored
                ? t("settings.tools.prices.withKey")
                : withParts(t("settings.tools.prices.noKey"), {
                    finnhub: (
                      <a href={FINNHUB_SIGN_UP_URL} target="_blank" rel="noreferrer">
                        Finnhub
                      </a>
                    ),
                  })
            }
            reference={FINNHUB_CREDENTIAL_REF}
            stored={stored}
            onChanged={reload}
          />
        </SettingGroup>
      )}
    </section>
  );
}

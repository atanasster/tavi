import { useState } from "react";

import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Field } from "../../ui/Field.js";
import { Notice } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { linkAddresses, type LinkAddress, type Reach } from "./link-addresses.js";

const REACH_WORDS: Readonly<Record<Reach, { readonly name: UiKey; readonly who: UiKey }>> = {
  own: { name: "settings.household.reach.own", who: "settings.household.reach.ownWho" },
  home: { name: "settings.household.reach.home", who: "settings.household.reach.homeWho" },
  tailscale: { name: "settings.household.reach.tailscale", who: "settings.household.reach.tailscaleWho" },
  here: { name: "settings.household.reach.here", who: "settings.household.reach.hereWho" },
};

interface ChosenAddress {
  readonly addresses: readonly LinkAddress[];
  /** The one chosen: the first until another is. */
  readonly reach: Reach | undefined;
  readonly url: string;
  readonly choose: (reach: Reach) => void;
}

/** The address a link made on this page carries: one for each place it can be opened, to choose among. */
export function useLinkAddress(urls: readonly string[], origin: string = window.location.origin): ChosenAddress {
  const addresses = linkAddresses(origin, urls);
  const [reach, choose] = useState(addresses[0]?.reach);
  const chosen = addresses.find((one) => one.reach === reach) ?? addresses[0];
  return { addresses, reach: chosen?.reach, url: chosen?.url ?? origin, choose };
}

/** Where a link opens, for whoever `name` it is for, or the reader without one; with more than one place, the choice. */
export function LinkAddressChoice({ link, name }: { readonly link: ChosenAddress; readonly name?: string }) {
  const t = useT();
  const { addresses, reach, choose } = link;
  if (reach === undefined) return null;
  const who =
    reach === "tailscale" && name === undefined
      ? t("settings.household.reach.tailscaleYou")
      : t(REACH_WORDS[reach].who, { name: name ?? "", url: link.url });
  if (addresses.length < 2) return <Notice>{who}</Notice>;
  return (
    <div className="form">
      <Field label={t("settings.household.reach")} hint={who} hintClassName="settings-description">
        {({ id, "aria-describedby": describedBy }) => (
          <Select
            id={id}
            {...(describedBy === undefined ? {} : { "aria-describedby": describedBy })}
            value={reach}
            onChange={(event) => choose(event.target.value as Reach)}
          >
            {addresses.map((one) => (
              <option key={one.reach} value={one.reach}>
                {t(REACH_WORDS[one.reach].name)}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  );
}

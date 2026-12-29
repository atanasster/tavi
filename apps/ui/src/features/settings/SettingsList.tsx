import { useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Icon, type IconName } from "../../ui/Icon.js";
import { Empty } from "../../ui/Empty.js";
import { SearchField } from "../../ui/Parts.js";
import { AppLink } from "../shell/AppLink.js";
import { SETTINGS_GROUPS, SETTINGS_VIEWS, settingsPath, type SettingsView } from "../shell/route.js";
import { findSettings, offeredSettings, type SettingsOffer } from "./settings-index.js";
import type { OpenSettings } from "./SettingsLink.js";
import { useNamedPages } from "./use-named-pages.js";

const VIEW_ICONS: Readonly<Record<SettingsView, IconName>> = {
  overview: "sliders",
  account: "user",
  memory: "memory",
  people: "users",
  hardware: "house",
  access: "link",
  models: "cpu",
  instructions: "instructions",
  abilities: "sparkles",
  apps: "plug",
  permissions: "shield",
  advanced: "wrench",
};

/** How many things on a page wait for this person. */
export type SettingsWaiting = Partial<Readonly<Record<SettingsView, number>>>;

/**
 * Every page of Settings in its groups, under a search that finds one, or a setting on one, by what people call it.
 * It stands in the left column, and on a phone on the overview, which is then the list itself.
 */
export function SettingsList({
  view,
  offer,
  waiting = {},
  withOverview = false,
  onOpen,
}: {
  /** The page on screen, or none where the list is the page. */
  readonly view: SettingsView | undefined;
  readonly offer: SettingsOffer;
  readonly waiting?: SettingsWaiting;
  /** The overview is listed too, above the groups. */
  readonly withOverview?: boolean;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const searching = typed.trim() !== "";
  const named = useNamedPages({ on: searching && offer.admin, accounts: offer.accounts });
  const found = searching ? findSettings(typed, offer, named.pages) : [];
  // Nothing is said not to be there while the names are being read, or when some could not be.
  const nothing = named.loading ? "ui.parts.loading" : named.failed ? "settings.nav.nothingRead" : "settings.nav.nothing";
  const offered: readonly SettingsView[] = offeredSettings(offer);
  const open: OpenSettings = (...where) => {
    setTyped("");
    onOpen(...where);
  };
  const item = (value: SettingsView) => {
    const count = waiting[value] ?? 0;
    return (
      <li key={value}>
        <AppLink className="settings-item" href={settingsPath(value)} current={value === view} onFollow={() => open(value)}>
          <Icon name={VIEW_ICONS[value]} size="sm" />
          <span className="settings-item-label">{SETTINGS_VIEWS.find((entry) => entry.value === value)?.label}</span>
          {count === 0 ? null : (
            <span className="center-count waiting meta-sm">
              <span aria-hidden="true">{count}</span>
              <span className="visually-hidden">{t("settings.nav.waiting", { count })}</span>
            </span>
          )}
        </AppLink>
      </li>
    );
  };
  return (
    <div className="settings-list">
      <search>
        <SearchField value={typed} placeholder={t("settings.nav.search")} label={t("settings.nav.search")} onChange={setTyped} />
      </search>
      <p className="visually-hidden" role="status">
        {searching ? (found.length === 0 ? t(nothing) : t("settings.nav.found", { count: found.length })) : ""}
      </p>
      {searching ? (
        found.length === 0 ? (
          <Empty>{t(nothing)}</Empty>
        ) : (
          <ul className="list-reset" aria-label={t("settings.nav.results")}>
            {found.map(({ view: at, sub, label, where, row }) => (
              <li key={`${at}/${sub ?? ""}/${label}`}>
                <AppLink className="settings-item" href={settingsPath(at, sub)} onFollow={() => open(at, sub, row ? label : undefined)}>
                  <span className="settings-item-label">
                    {label}
                    {where.length === 0 ? null : <span className="meta-sm settings-item-where">{where.join(" → ")}</span>}
                  </span>
                </AppLink>
              </li>
            ))}
          </ul>
        )
      ) : (
        <>
          {withOverview ? <ul className="list-reset">{item("overview")}</ul> : null}
          {SETTINGS_GROUPS.map(({ label, views }) => {
            const listed = views.filter((value) => offered.includes(value));
            const id = `settings-group-${views[0]}`;
            return listed.length === 0 ? null : (
              <section key={views[0]} className="settings-list-group" aria-labelledby={id}>
                <p id={id} className="eyebrow">
                  {label}
                </p>
                <ul className="list-reset" aria-labelledby={id}>
                  {listed.map(item)}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}

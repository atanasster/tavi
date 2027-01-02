import { useLayoutEffect, useRef, type ReactNode } from "react";

import { thingLines, type ConnectableApp } from "@tavi/contracts";

import { usePhone } from "../../hooks/page.js";
import { useT } from "../../lib/i18n.js";
import { Notice, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { LinkRow } from "../../ui/SettingRow.js";
import { andList, groupOf, primaryRepair, repairDetail, repairTitle } from "../apps/model.js";
import { AppLink } from "../shell/AppLink.js";
import { appsPath, SETTINGS_VIEWS, type SettingsView } from "../shell/route.js";
import { chosenTarget } from "./models-api.js";
import { offeredSettings, settingsAbout, type SettingsOffer } from "./settings-index.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";
import { SettingsList, type SettingsWaiting } from "./SettingsList.js";
import { useOverview, type Overview } from "./use-overview.js";

/**
 * Settings' first page: what needs this person, and how things are now, each a way to its page. On a phone it is the
 * list of the pages too, there being no column for it.
 */
export function SettingsOverview({
  offer,
  hardware,
  asking,
  isUnknown = false,
  waiting,
  onOpen,
  onApp,
}: {
  readonly offer: SettingsOffer;
  /** The owner offers small devices. */
  readonly hardware: boolean;
  /** How many devices ask to be added. */
  readonly asking: number;
  /** The address named a page that there is not. */
  readonly isUnknown?: boolean;
  readonly waiting?: SettingsWaiting;
  readonly onOpen: OpenSettings;
  readonly onApp: (appId: string) => void;
}) {
  const t = useT();
  const phone = usePhone();
  const { admin, accounts } = offer;
  const { overview, scrolled, keepScroll } = useOverview({ admin, accounts, hardware });
  const page = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (page.current !== null) page.current.scrollTop = scrolled;
    // Once, as it opens: from then on it is the reader's.
  }, []);
  const needs = admin ? needsOf(overview, asking, { onOpen, onApp }) : [];
  return (
    <section ref={page} className="settings settings-column" onScroll={(event) => keepScroll(event.currentTarget.scrollTop)}>
      <PageHead
        className="settings-head"
        title={t("settings.overview.title")}
        {...(phone ? {} : { description: t(admin ? "settings.overview.description" : "settings.overview.member") })}
      />
      {isUnknown ? <Notice>{t("settings.overview.unknown")}</Notice> : null}
      {needs.length === 0 ? null : (
        <div className="settings-needs">
          <SettingGroup title={t("settings.overview.needs", { count: needs.length })}>{needs}</SettingGroup>
        </div>
      )}
      {phone ? (
        <SettingsList view={undefined} offer={offer} {...(waiting === undefined ? {} : { waiting })} onOpen={onOpen} />
      ) : admin ? (
        <Glance overview={overview} accounts={accounts} onOpen={onOpen} />
      ) : (
        <SettingGroup title={t("settings.overview.yours")}>
          {offeredSettings(offer).map((view) => (
            <SettingsLink key={view} to={[view]} label={labelOf(view)} help={settingsAbout(view, admin)} onOpen={onOpen} />
          ))}
        </SettingGroup>
      )}
    </section>
  );
}

const labelOf = (view: SettingsView): string => SETTINGS_VIEWS.find(({ value }) => value === view)?.label ?? view;

/** A row for each thing that waits: a model to choose, an app to put right, a device that asks or is to be looked at. */
function needsOf(
  { target, apps, devices, units }: Overview,
  asking: number,
  { onOpen, onApp }: { readonly onOpen: OpenSettings; readonly onApp: (appId: string) => void },
): readonly ReactNode[] {
  const waits =
    (devices?.filter(({ manifests }) => manifests.some(({ state }) => state !== "approved")).length ?? 0) + (units?.length ?? 0);
  return [
    ...(target?.unconfigured === true && target.afterRestart === undefined ? [<NoModel key="model" onOpen={onOpen} />] : []),
    ...(apps ?? []).flatMap((app) => {
      if (groupOf(app.health) !== "needs-you") return [];
      return [<BrokenApp key={app.appId} app={app} onApp={onApp} />];
    }),
    ...(asking === 0 && waits === 0 ? [] : [<WaitingDevices key="devices" asking={asking} waits={waits} onOpen={onOpen} />]),
  ];
}

function NoModel({ onOpen }: { readonly onOpen: OpenSettings }) {
  const t = useT();
  return <SettingsLink to={["models"]} label={t("settings.overview.noModel")} help={t("settings.overview.noModelHint")} onOpen={onOpen} />;
}

function BrokenApp({ app, onApp }: { readonly app: ConnectableApp; readonly onApp: (appId: string) => void }) {
  const repair = primaryRepair(app);
  return (
    <LinkRow
      label={repair === undefined ? app.name : repairTitle(repair)}
      {...(repair === undefined ? {} : { help: repairDetail(repair) })}
      link={(className, children) => (
        <AppLink className={className} href={appsPath({ appId: app.appId })} onFollow={() => onApp(app.appId)}>
          {children}
        </AppLink>
      )}
    />
  );
}

function WaitingDevices({ asking, waits, onOpen }: { readonly asking: number; readonly waits: number; readonly onOpen: OpenSettings }) {
  const t = useT();
  const said = [
    ...(asking === 0 ? [] : [t("settings.hardware.asks.count", { count: asking })]),
    ...(waits === 0 ? [] : [t("settings.hardware.waiting", { count: waits })]),
  ];
  return <SettingsLink to={["hardware"]} label={said[0] ?? ""} {...(said[1] === undefined ? {} : { help: said[1] })} onOpen={onOpen} />;
}

/** One line for each part of this Tavi: how it is now, once that is read. */
function Glance({
  overview: { target, apps, devices, things, people, access },
  accounts,
  onOpen,
}: {
  readonly overview: Overview;
  readonly accounts: boolean;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const model = target === undefined ? undefined : (chosenTarget(target) ?? t("settings.overview.notChosen"));
  const working = apps?.filter(({ health }) => health === "ready").length;
  const away = devices?.filter(({ answers, parts }) => parts.length > 0 && !answers).map(({ name }) => name) ?? [];
  // Several that are one light count as the one that their page shows.
  const lights = thingLines(things ?? []).length;
  const places =
    access === undefined
      ? undefined
      : [
          t("settings.access.here"),
          ...(access.mode === "hub" ? [t("settings.access.home")] : []),
          ...(access.tailscale === undefined ? [] : [t("settings.access.tailscale")]),
          ...(access.publicUrl === undefined ? [] : [t("settings.access.own")]),
        ];
  const row = (view: Exclude<SettingsView, "overview">, value: string | undefined, help: string = settingsAbout(view)) => (
    <SettingsLink to={[view]} label={labelOf(view)} help={help} {...(value === undefined ? {} : { value })} onOpen={onOpen} />
  );
  return (
    <SettingGroup title={t("settings.overview.glance")}>
      {row("models", model)}
      {row(
        "apps",
        working === undefined ? undefined : t(working === 0 ? "settings.overview.noApps" : "settings.overview.apps", { count: working }),
      )}
      {row(
        "hardware",
        // That there is none is known once both were read.
        devices === undefined || (devices.length === 0 && things === undefined)
          ? undefined
          : [
              ...(devices.length > 0 ? [t("settings.overview.devices", { count: devices.length })] : []),
              ...(lights > 0 ? [t("settings.overview.lights", { count: lights })] : []),
            ].join(", ") || t("settings.overview.noDevices"),
        away.length === 0 ? undefined : t("settings.overview.away", { count: away.length, names: andList(away) }),
      )}
      {row(
        "people",
        // With nobody signing in, there is still the one whose Tavi this is.
        people === undefined ? undefined : t("settings.overview.people", { count: people.length + (accounts ? 0 : 1) }),
        people === undefined ? undefined : andList(accounts ? people : [t("settings.overview.you"), ...people]),
      )}
      {accounts
        ? row(
            "access",
            places === undefined ? undefined : t("settings.overview.places", { count: places.length }),
            places === undefined ? undefined : andList(places),
          )
        : null}
    </SettingGroup>
  );
}

import { useT } from "../../lib/i18n.js";
import { PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { BrowserProfile, NoThumbnailHosts, SiteRecipes } from "./BrowserSettings.js";
import {
  FlightSearch,
  SharePrices,
  SkillSuggestions,
  TaskSummaries,
  TasksHomeChoice,
  VideoTools,
  WeatherCredit,
} from "./GeneralToolSettings.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";
import { useWorkspaceSettings } from "./use-workspace-settings.js";

/**
 * Settings → Abilities: what Tavi can do besides talking, each turned on, off or set up here or on a page of its own.
 * A part that an older owner does not answer for, or whose plugin is turned off, is left out.
 */
export function Abilities({ ideas, onOpen }: { /** The owner offers Ideas. */ readonly ideas: boolean; readonly onOpen: OpenSettings }) {
  const t = useT();
  const { section, state, off } = useWorkspaceSettings();
  const effective = section?.answer.effective;
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.abilities.title")} description={t("settings.abilities.description")} />
      <SettingGroup title={t("settings.abilities.pages")}>
        <SettingsLink
          to={["abilities", "web-search"]}
          label={t("settings.search.title")}
          help={t("settings.abilities.search")}
          onOpen={onOpen}
        />
        {off("tavi.browser") ? null : (
          <SettingsLink
            to={["abilities", "browser"]}
            label={t("settings.webBrowser.title")}
            help={t("settings.abilities.browser")}
            onOpen={onOpen}
          />
        )}
        {ideas ? (
          <SettingsLink
            to={["abilities", "ideas"]}
            label={t("ideas.settings.title")}
            help={t("settings.abilities.ideas")}
            onOpen={onOpen}
          />
        ) : null}
      </SettingGroup>
      {state}
      {section === undefined || effective === undefined ? null : (
        <>
          {effective.activitySummaries === undefined ? null : <TaskSummaries {...section} on={effective.activitySummaries} />}
          {effective.skillSuggestions === undefined ? null : <SkillSuggestions {...section} />}
          {effective.tasksHome === undefined ? null : <TasksHomeChoice {...section} />}
          {effective.travelFlightSearch === undefined || off("tavi.flights") ? null : <FlightSearch {...section} />}
          <SharePrices busy={section.busy} run={section.run} />
          {effective.videoEnabled === undefined || off("tavi.video") ? null : <VideoTools {...section} />}
          <WeatherCredit />
        </>
      )}
    </section>
  );
}

/** Settings → Abilities → Web browser: which pages leave no picture, what the browser keeps, and how it does what it did before. */
export function WebBrowserSettings({ household }: { /** Each clears their own browser under Account. */ readonly household: boolean }) {
  const t = useT();
  const { section, state, off } = useWorkspaceSettings();
  const hosts = section?.answer.effective.browserNoThumbnailHosts;
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.webBrowser.title")} description={t("settings.webBrowser.description")} />
      {state}
      {section === undefined ? null : off("tavi.browser") ? (
        <p>{t("settings.webBrowser.off")}</p>
      ) : (
        <>
          {hosts === undefined ? null : <NoThumbnailHosts {...section} hosts={hosts} />}
          {household ? null : <BrowserProfile busy={section.busy} run={section.run} />}
          <SiteRecipes />
        </>
      )}
    </section>
  );
}

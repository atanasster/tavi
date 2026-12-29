import {
  DEFAULT_TASKS_HOME,
  FINNHUB_CREDENTIAL_REF,
  MCP_PLUGIN_PREFIX,
  TasksHomeSchema,
  tasksHomeServer,
  type WorkspaceSettingsAnswer,
} from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow, SwitchRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { ideasSettings } from "../ideas/ideas-api.js";
import { useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import { useKeyStored } from "./KeyRow.js";
import { loadModels } from "./models-api.js";
import { mcpActions } from "./plugins-api.js";
import { searchActions, serviceNames } from "./search-api.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";
import { useSaveSetting, useWorkspaceSettings } from "./use-workspace-settings.js";

/**
 * Settings → Abilities: what Tavi can do besides talking, each set here or on a page of its own, which says on its row
 * how it is now. A part that an older owner does not answer for, or whose plugin is turned off, is left out.
 */
export function Abilities({ ideas, onOpen }: { /** The owner offers Ideas. */ readonly ideas: boolean; readonly onOpen: OpenSettings }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { section, state, off, reload, replace } = useWorkspaceSettings();
  const { stored: pricesKey } = useKeyStored(FINNHUB_CREDENTIAL_REF);
  const search = useLoaded(() => searchActions.list(client, workspaceId)).data;
  const looking = useLoaded(async () => mapOutcome(await ideasSettings(client, workspaceId), ({ settings }) => settings.enabled), [], {
    enabled: ideas,
  }).data;
  const answer = section?.answer;
  const onOff = (on: boolean): string => t(on ? "settings.abilities.on" : "settings.abilities.off");
  const asked = search?.order?.missing === undefined ? search?.order?.asked[0] : undefined;
  const video = answer?.effective.videoEnabled === undefined || off("tavi.video") ? undefined : answer.effective.videoEnabled;
  const { activitySummaries, skillSuggestions, tasksHome } = answer?.effective ?? {};
  const inChats = ideas || [video, activitySummaries, skillSuggestions, tasksHome].some((value) => value !== undefined);
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.abilities.title")} description={t("settings.abilities.description")} />
      {state}
      <SettingGroup title={t("settings.abilities.pages")}>
        <SettingsLink
          to={["abilities", "web-search"]}
          label={t("settings.search.title")}
          help={t("settings.abilities.search")}
          value={
            search?.order === undefined
              ? undefined
              : asked === undefined
                ? t("settings.abilities.notSetUp")
                : (serviceNames(search.providers).get(asked) ?? asked)
          }
          onOpen={onOpen}
        />
        {off("tavi.browser") ? null : (
          <SettingsLink
            to={["abilities", "browser"]}
            label={t("settings.webBrowser.title")}
            help={t("settings.abilities.browser")}
            value={section === undefined ? undefined : onOff(true)}
            onOpen={onOpen}
          />
        )}
        {answer?.effective.travelFlightSearch === undefined || off("tavi.flights") ? null : (
          <SettingsLink
            to={["abilities", "flights"]}
            label={t("settings.tools.flights.title")}
            help={t("settings.abilities.flights")}
            value={onOff(answer.effective.travelFlightSearch)}
            onOpen={onOpen}
          />
        )}
        {pricesKey === undefined ? null : (
          <SettingsLink
            to={["abilities", "prices"]}
            label={t("settings.tools.prices.title")}
            help={t("settings.abilities.prices")}
            value={t(pricesKey ? "settings.abilities.ready" : "settings.abilities.notSetUp")}
            onOpen={onOpen}
          />
        )}
      </SettingGroup>
      {inChats ? (
        <SettingGroup title={t("settings.abilities.chats")}>
          {video === undefined ? null : (
            <SettingsLink
              to={["abilities", "video"]}
              label={t("settings.tools.video.title")}
              help={t("settings.abilities.video")}
              value={onOff(video)}
              onOpen={onOpen}
            />
          )}
          {ideas ? (
            <SettingsLink
              to={["abilities", "ideas"]}
              label={t("ideas.settings.title")}
              help={t("settings.abilities.ideas")}
              value={looking === undefined ? undefined : onOff(looking)}
              onOpen={onOpen}
            />
          ) : null}
          {answer === undefined ? null : <ChatRows answer={answer} save={{ reload, replace }} />}
        </SettingGroup>
      ) : null}
      {answer === undefined ? null : <WeatherCredit />}
    </section>
  );
}

/** What Tavi does in and after a chat, each a setting of the workspace. */
function ChatRows({
  answer,
  save: { reload, replace },
}: {
  readonly answer: WorkspaceSettingsAnswer;
  readonly save: { readonly reload: () => void; readonly replace: (answer: WorkspaceSettingsAnswer) => void };
}) {
  const save = useSaveSetting({ answer, reload, replace });
  return (
    <>
      {answer.effective.activitySummaries === undefined ? null : <SummaryRows answer={answer} save={save} />}
      {answer.effective.skillSuggestions === undefined ? null : <SkillRow answer={answer} save={save} />}
      {answer.effective.tasksHome === undefined ? null : <TasksHomeRow answer={answer} save={save} />}
    </>
  );
}

interface RowProps {
  readonly answer: WorkspaceSettingsAnswer;
  readonly save: ReturnType<typeof useSaveSetting>;
}

/** The model choice meaning the default: the `fast` role when bound, else each task's own model. */
const OWN_MODEL = "";

/** Whether finished tasks get a title and a summary, and which model writes them. */
function SummaryRows({ answer, save }: RowProps) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const models = useLoaded(() => loadModels(client, workspaceId));
  const chosen = answer.settings.activitySummaryModel;
  const saved = chosen === undefined ? OWN_MODEL : `${chosen.connectionId}/${chosen.model}`;
  const summaries = useSetting(answer.effective.activitySummaries !== false, (on) => save("activitySummaries", on ? undefined : "off"));
  const model = useSetting<string>(saved, (next) => save("activitySummaryModel", next === OWN_MODEL ? undefined : next));
  const choices = (models.data?.models ?? []).map((listed) => ({
    value: `${listed.connectionId}/${listed.modelId}`,
    label: `${listed.displayName ?? listed.modelId} (${listed.connectionLabel})`,
  }));
  // The saved one stays there to see even when its connection no longer lists it.
  if (saved !== OWN_MODEL && !choices.some(({ value }) => value === saved)) choices.unshift({ value: saved, label: saved });
  return (
    <>
      <SwitchRow
        label={t("settings.tools.summaries.title")}
        help={t(summaries.value ? "settings.tools.summaries.on" : "settings.tools.summaries.off")}
        setting={summaries}
        details={<CommandDetails of={t("settings.tools.summaries.title")} command="tavi config set activity.summaries off" />}
      />
      <ChoiceRow
        label={t("settings.tools.summaries.model")}
        help={t("settings.tools.summaries.modelHint")}
        setting={model}
        disabled={!summaries.value}
      >
        <option value={OWN_MODEL}>{t("settings.tools.summaries.ownModel")}</option>
        {choices.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </ChoiceRow>
    </>
  );
}

/** Whether Tavi may offer, unasked, to save a procedure that worked as a skill. */
function SkillRow({ answer, save }: RowProps) {
  const t = useT();
  const suggest = useSetting(answer.effective.skillSuggestions !== false, (on) => save("skillSuggestions", on ? undefined : "off"));
  return (
    <SwitchRow
      label={t("settings.tools.skills.title")}
      help={t(suggest.value ? "settings.tools.skills.on" : "settings.tools.skills.off")}
      setting={suggest}
      details={<CommandDetails of={t("settings.tools.skills.title")} command="tavi config set skills.suggestions off" />}
    />
  );
}

/** Where the reader keeps their to-dos: Tavi's own list, or a task app that the workspace allows and has turned on. */
function TasksHomeRow({ answer, save }: RowProps) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const servers = useLoaded(() => mcpActions.list(client, workspaceId));
  const saved = answer.effective.tasksHome ?? DEFAULT_TASKS_HOME;
  const home = useSetting<string>(saved, (next) => save("tasksHome", next === DEFAULT_TASKS_HOME ? undefined : next));
  const homes = (servers.data?.servers.servers ?? [])
    .filter((server) => server.allowed && server.enabled && server.pluginId.startsWith(MCP_PLUGIN_PREFIX))
    .map((server) => ({ value: `mcp:${server.pluginId.slice(MCP_PLUGIN_PREFIX.length)}`, label: server.name }))
    .filter(({ value }) => TasksHomeSchema.safeParse(value).success);
  // The saved one stays there to see even when its app is no longer listed.
  const savedServer = tasksHomeServer(saved);
  if (savedServer !== undefined && !homes.some(({ value }) => value === saved)) homes.unshift({ value: saved, label: savedServer });
  return (
    <ChoiceRow
      label={t("settings.tools.tasksHome.title")}
      help={t("settings.tools.tasksHome.help")}
      setting={home}
      details={<CommandDetails of={t("settings.tools.tasksHome.title")} command="tavi config set tasks.home mcp:<server>" />}
    >
      <option value={DEFAULT_TASKS_HOME}>Tavi</option>
      {homes.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </ChoiceRow>
  );
}

/** Where the weather comes from, which its owners ask to be named for: there is nothing to set. */
function WeatherCredit() {
  const t = useT();
  const link = (name: string, href: string) => (
    <a href={href} target="_blank" rel="noreferrer">
      {name}
    </a>
  );
  return (
    <p className="setting-help">
      {withParts(t("settings.tools.weather.body"), {
        openMeteo: link("Open-Meteo.com", "https://open-meteo.com/"),
        licence: link("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"),
        geoNames: link("GeoNames", "https://www.geonames.org/"),
      })}
    </p>
  );
}

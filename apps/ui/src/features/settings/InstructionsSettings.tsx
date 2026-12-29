import { useCallback, useId, useState } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { formatCount } from "../../lib/format.js";
import { useT } from "../../lib/i18n.js";
import { FieldParts } from "../../ui/Field.js";
import { Failure, LoadError, PageHead, Pending } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { TabList } from "../../ui/Tabs.js";
import { withParts } from "../../ui/with-parts.js";
import { LayerRow } from "../center/LayerRow.js";
import { listAgents, loadPromptPreview, type AgentSummary } from "../center/memory-api.js";
import { useWorkspace } from "../shell/Workspace.js";
import { workspaceWords } from "./common.js";
import { PersonaEditor, usePersonaEditor } from "./PersonaEditor.js";
import { SystemPromptEditor, useSystemPromptEditor } from "./SystemPromptEditor.js";

type Tab = "prompt" | "persona" | "shipped";

/** The preview choice meaning no agent: what a plain task is sent. */
const NO_AGENT = "";

/** No agents listed yet: one list, so what depends on it does not see a new one each render. */
const NO_AGENTS: readonly AgentSummary[] = [];

/**
 * Settings → Instructions: the instructions that every chat of the workspace runs under and each named agent's persona,
 * written here beside the shipped default, and under them the layers that a chat is sent, in the model's order. Every
 * save applies from a chat's next message, not to a turn already running.
 *
 * A draft is not kept when another page of Settings is opened: the browser's own guard covers a reload or a close.
 */
export function InstructionsSettings({
  onOpenRoutine,
}: {
  /** A routine's page, where the instructions pinned to it are edited. */
  readonly onOpenRoutine?: ((routineId: string) => void) | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  // The last agents read stay listed beside a failed reload.
  const listed = useLoaded(() => listAgents(client, workspaceId), [workspaceId]);
  const agents = listed.data?.agents ?? NO_AGENTS;
  /** Moves with each save, so the layers are read again. */
  const [saves, setSaves] = useState(0);
  const saved = useCallback((): void => setSaves((value) => value + 1), []);
  return (
    <section className="settings settings-column">
      <PageHead
        className="settings-head"
        title={t("settings.systemPrompt.title")}
        description={t("settings.systemPrompt.description", { workspace: workspaceWords(workspaceId) })}
      />
      {listed.error === undefined ? null : (
        <LoadError error={t("settings.instructions.agentsFailed", { error: listed.error })} reload={listed.reload} />
      )}
      <InstructionsEditor agents={agents} onOpenRoutine={onOpenRoutine} onSaved={saved} />
      <Sent agents={agents} refresh={saves} />
    </section>
  );
}

/** What a chat's model is sent before the chat itself, for a plain task or a named agent. */
function Sent({ agents, refresh }: { readonly agents: readonly AgentSummary[]; readonly refresh: number }) {
  const t = useT();
  const id = useId();
  const [picked, setPicked] = useState(NO_AGENT);
  // An agent picked and then gone: back to a plain task.
  const agentId = agents.some((agent) => agent.agentId === picked) ? picked : NO_AGENT;
  return (
    <SettingGroup title={t("settings.instructions.sent")} about={t("settings.instructions.sub")}>
      {agents.length === 0 ? null : (
        <div className="instructions-agent">
          <FieldParts id={`${id}-agent`} label={t("settings.instructions.layersFor")} inline>
            <Select value={agentId} onChange={(event) => setPicked(event.target.value)}>
              <option value={NO_AGENT}>{t("settings.instructions.noAgent")}</option>
              {agents.map((agent) => (
                <option key={agent.agentId} value={agent.agentId}>
                  {agent.enabled ? agent.name : t("settings.instructions.agentDisabled", { name: agent.name })}
                </option>
              ))}
            </Select>
          </FieldParts>
        </div>
      )}
      <PromptLayers agentId={agentId === NO_AGENT ? undefined : agentId} refresh={refresh} />
    </SettingGroup>
  );
}

/** The two texts an admin writes, one for every chat and one for each named agent, and the shipped default beside them. */
function InstructionsEditor({
  agents,
  onOpenRoutine,
  onSaved,
}: {
  readonly agents: readonly AgentSummary[];
  readonly onOpenRoutine: ((routineId: string) => void) | undefined;
  /** A text was saved: the layers are previewed again. */
  readonly onSaved: () => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [tab, setTab] = useState<Tab>("prompt");
  const [agentId, setAgentId] = useState<string | undefined>(agents[0]?.agentId);
  const editor = useSystemPromptEditor(client, workspaceId, onSaved);
  const persona = usePersonaEditor(client, workspaceId, agentId, onSaved, agents);
  const ids = useId();

  // The picked agent follows the list: the first one once agents load, another
  // when the picked one is gone. Set while rendering, so no render shows a gone agent.
  const firstAgent = agents[0]?.agentId;
  if (agentId !== firstAgent && !(agentId !== undefined && agents.some((agent) => agent.agentId === agentId))) setAgentId(firstAgent);
  // No agents, no Persona tab to stand on.
  const tabs: readonly { readonly value: Tab; readonly label: string }[] = [
    { value: "prompt", label: t("settings.instructions.tabPrompt") },
    ...(agents.length > 0 ? [{ value: "persona" as const, label: t("settings.instructions.tabPersona") }] : []),
    { value: "shipped", label: t("settings.instructions.tabShipped") },
  ];
  const current = tabs.some((item) => item.value === tab) ? tab : "prompt";

  return (
    <SettingGroup title={t("settings.instructions.write")} about={t("settings.instructions.applies")}>
      <TabList
        label={t("settings.instructions.editTabs")}
        className="instructions-tabs tabs-underline"
        tabClassName="button-bare"
        items={tabs.map((item) => ({ value: item.value, content: item.label }))}
        current={current}
        onPick={setTab}
        tabId={(value) => `${ids}-tab-${value}`}
        panelId={`${ids}-panel`}
      />
      <div className="instructions-panel" role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-tab-${current}`}>
        {current === "prompt" ? (
          editor.saved === undefined ? (
            <Pending
              error={editor.error}
              reload={editor.reload}
              label={t("settings.instructions.loadingPrompt")}
              className="notice"
              status
            />
          ) : (
            <>
              {editor.error === undefined ? null : <LoadError error={editor.error} reload={editor.reloadSaved} />}
              {editor.saved.explicitAdapterShadowing ? <Failure>{t("settings.systemPrompt.shadowed")}</Failure> : null}
              <p className="meta-sm">
                {withParts(t("settings.instructions.status", { revision: String(editor.saved.revision) }), {
                  mode: (
                    <strong>
                      {editor.saved.mode === "default" ? t("settings.instructions.statusDefault") : t("settings.instructions.tabPrompt")}
                    </strong>
                  ),
                })}
              </p>
              <SystemPromptEditor editor={editor} />
            </>
          )
        ) : current === "persona" ? (
          <PersonaEditor persona={persona} agents={agents} agentId={agentId} onPick={setAgentId} onOpenRoutine={onOpenRoutine} />
        ) : editor.saved === undefined ? (
          <Pending error={editor.error} reload={editor.reload} className="notice" status />
        ) : (
          <>
            <p className="meta-sm">
              {withParts(
                t("settings.instructions.shippedStatus", {
                  count: editor.saved.shipped.text.length,
                  version: editor.saved.shipped.templateVersion,
                }),
                { figure: <span className="memory-figure">{formatCount(editor.saved.shipped.text.length)}</span> },
              )}
            </p>
            {/* Rendered as text, never as markup: a prompt is data. */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus to scroll by keyboard */}
            <pre className="instructions-shipped" role="region" aria-label={t("settings.instructions.shippedLabel")} tabIndex={0}>
              {editor.saved.shipped.text}
            </pre>
          </>
        )}
      </div>
    </SettingGroup>
  );
}

/** The layer stack, read again whenever `refresh` or the picked agent moves. */
function PromptLayers({ agentId, refresh }: { readonly agentId: string | undefined; readonly refresh: number }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  // A failed read keeps the layers shown before beside its failure.
  const {
    data: preview,
    error,
    reload,
  } = useLoaded(() => loadPromptPreview(client, workspaceId, agentId), [JSON.stringify([workspaceId, agentId ?? null, refresh])]);
  if (preview === undefined) {
    return error === undefined ? (
      <Pending label={t("settings.instructions.loadingLayers")} className="notice prompt-layers-status" status />
    ) : (
      <div className="prompt-layers-status">
        <LoadError error={error} reload={reload} />
      </div>
    );
  }
  return (
    <>
      {error === undefined ? null : (
        <Failure alert={false} className="prompt-layers-status">
          {error}
        </Failure>
      )}
      <ol className="prompt-layers list-reset" aria-label={t("settings.instructions.layers")}>
        {preview.layers.map((layer, index) => (
          <LayerRow key={`${layer.kind}:${layer.source ?? ""}:${index}`} layer={layer} />
        ))}
      </ol>
    </>
  );
}

import { useState } from "react";

import { BUILTIN_MEMORY_PROVIDER_ID, type MemoryEgressField, type MemoryProviderAnswer } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting, type Setting } from "../../hooks/use-setting.js";
import { currentLocale, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { StatusNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow, SwitchRow } from "../../ui/SettingRow.js";
import { changeMemoryProvider, loadMemoryProvider } from "../center/memory-api.js";
import { useWorkspace } from "../shell/Workspace.js";
import { LoadError } from "./FormParts.js";
import { useAskFirst } from "./use-ask-first.js";
import type { ChangeBeside } from "./use-workspace-settings.js";

type ProviderChange = Parameters<typeof changeMemoryProvider>[2];

/** What each switch lets a provider receive. */
const EGRESS: Readonly<Record<MemoryEgressField, { readonly label: UiKey; readonly help: UiKey }>> = {
  records: { label: "settings.memory.sendKept", help: "settings.memory.sendKeptHint" },
  personal: { label: "settings.memory.personal", help: "settings.memory.sendPersonalHint" },
  conversation: { label: "settings.memory.sendChats", help: "settings.memory.sendChatsHint" },
};

/**
 * Who keeps the workspace's memory, and what a provider that a plugin brought may receive. Choosing one, or letting it
 * receive more, asks first with what its owner says it sends; it receives nothing until then. The built-in keeps
 * memory on this computer, so there is nothing to allow it.
 */
export function MemoryProviderRows({
  revision,
  beside,
}: {
  /** The settings' revision: once it moves, what is said here is read again. */
  readonly revision: number;
  /** Makes a change in its turn among those of the settings, whose revision it moves. */
  readonly beside: ChangeBeside;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, reload, replace } = useLoaded(() => loadMemoryProvider(client, workspaceId), [revision]);
  return (
    <SettingGroup title={t("settings.memory.keeper")}>
      {error === undefined ? null : <LoadError error={error} reload={reload} />}
      {data === undefined ? null : <ProviderRows answer={data} beside={beside} onRefused={reload} onSaved={replace} />}
    </SettingGroup>
  );
}

function ProviderRows({
  answer,
  beside,
  onRefused,
  onSaved,
}: {
  readonly answer: MemoryProviderAnswer;
  readonly beside: ChangeBeside;
  readonly onRefused: () => void;
  readonly onSaved: (answer: MemoryProviderAnswer) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { ask, given, dialog } = useAskFirst<true>();
  /** What the owner added to its last answer: that a provider is not running, say. */
  const [note, setNote] = useState<string>();
  const change = async (wanted: ProviderChange, again: () => void): Promise<Outcome<unknown>> => {
    // The yes is taken as the change is made: one made while it waits for its turn cannot have it.
    const named = JSON.stringify(wanted);
    const accepted = given(named);
    const saved = await beside((current) => changeMemoryProvider(client, workspaceId, wanted, current, accepted));
    if (saved.ok) {
      setNote(saved.value.note);
      onSaved(saved.value);
      return saved;
    }
    if (saved.code !== "APPROVAL_REQUIRED") {
      onRefused();
      return saved;
    }
    // The owner says what it sends in the reader's language beside its message in English.
    const disclosure = saved.details?.["disclosure"];
    return ask({
      change: named,
      title: t("settings.memory.sendAsk"),
      message: currentLocale() !== "en" && typeof disclosure === "string" ? disclosure : saved.message,
      action: t("settings.memory.sendYes"),
      yes: true,
      again,
    });
  };
  const provider: Setting<string> = useSetting<string>(answer.selected, (next) => change({ providerId: next }, () => provider.set(next)));
  const chosen = answer.providers.find(({ id }) => id === answer.selected);
  const external = chosen?.kind === "plugin" || (chosen === undefined && answer.selected !== BUILTIN_MEMORY_PROVIDER_ID);
  return (
    <>
      <ChoiceRow
        label={t("settings.memory.provider")}
        help={external ? (chosen?.disclosure ?? t("settings.memory.providerUnreadable")) : t("settings.memory.builtInHint")}
        setting={provider}
      >
        {chosen === undefined ? (
          <option value={answer.selected}>{t("settings.memory.providerNotRunning", { provider: answer.selected })}</option>
        ) : null}
        {answer.providers.map(({ id, kind, name }) => (
          <option key={id} value={id}>
            {kind === "builtin" ? t("settings.memory.builtIn") : (name ?? id)}
          </option>
        ))}
      </ChoiceRow>
      {external ? (
        <>
          <EgressRow field="records" answer={answer} receives={chosen?.receives} change={change} />
          <EgressRow field="personal" answer={answer} receives={chosen?.receives} change={change} />
          <EgressRow field="conversation" answer={answer} receives={chosen?.receives} change={change} />
        </>
      ) : null}
      {answer.fallback === undefined ? null : (
        <p role="status" className="setting-error">
          {answer.fallback}
        </p>
      )}
      <StatusNote note={note} className="setting-help" />
      {answer.pendingRemovals === 0 ? null : (
        <p className="setting-help">{t("settings.memory.pendingRemovals", { count: answer.pendingRemovals })}</p>
      )}
      {dialog}
    </>
  );
}

/** One thing that the provider may receive: only what it says it takes, and personal memory only beside the rest. */
function EgressRow({
  field,
  answer,
  receives = [],
  change,
}: {
  readonly field: MemoryEgressField;
  readonly answer: MemoryProviderAnswer;
  readonly receives: readonly string[] | undefined;
  readonly change: (wanted: ProviderChange, again: () => void) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const { egress } = answer;
  const sent = field === "personal" ? egress.includePersonal : egress[field];
  const setting: Setting<boolean> = useSetting<boolean>(sent, (on) => change({ field, on }, () => setting.set(on)));
  const needsKept = field === "personal" && !egress.records;
  const taken = receives.includes(field === "conversation" ? "conversation" : "records");
  return (
    <SwitchRow
      label={t(EGRESS[field].label)}
      help={t(needsKept ? "settings.memory.sendPersonalOff" : EGRESS[field].help)}
      setting={setting}
      disabled={needsKept || (!sent && !taken)}
    />
  );
}

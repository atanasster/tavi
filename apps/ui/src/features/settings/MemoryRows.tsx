import { useState } from "react";

import {
  effectiveMemorySettings,
  MEMORY_AUTO_APPROVE_KINDS,
  MEMORY_LIMIT_BOUNDS,
  type MemoryAutoApproveKind,
  type MemoryConfigKey,
  type MemoryLimitName,
  type MemoryReindexAnswer,
  type WorkspaceSettingsAnswer,
} from "@tavi/contracts";

import { useSetting, type Setting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ChoiceRow, SwitchRow, TextRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { reindexMemory, saveMemorySettings } from "../center/memory-api.js";
import { MEMORY_LIMIT_FIELDS } from "../center/memory-model.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath } from "../shell/route.js";
import { useWorkspace } from "../shell/Workspace.js";
import { MemoryProviderRows } from "./MemoryProviderRows.js";
import type { OpenSettings } from "./SettingsLink.js";
import { useAskFirst } from "./use-ask-first.js";
import { useWorkspaceSettings, useWriteSettings, type HeldSettings } from "./use-workspace-settings.js";

/** What a yes to sending memory to an embedding service accepts: the one connection that the question named. */
interface Accepted {
  readonly connectionId: string | undefined;
}

/** What a memory setting's save takes beside the change. */
interface Consent {
  readonly accepted?: Accepted | undefined;
  /** Personal memory sent through the remote connection too, or not; absent, that stays as it is. */
  readonly personal?: boolean;
}

type Memory = NonNullable<WorkspaceSettingsAnswer["effective"]["memory"]>;

const memoryOf = ({ effective, settings }: WorkspaceSettingsAnswer): Memory => effective.memory ?? effectiveMemorySettings(settings.memory);

/**
 * Changes one of the workspace's memory settings, said from how they are as it goes out: another change may be on its
 * way before it. The whole section is written, against its revision.
 */
type SaveMemory = (key: MemoryConfigKey, value: string | ((memory: Memory) => string), consent?: Consent) => Promise<Outcome<unknown>>;

const KIND_LABELS: Readonly<Record<MemoryAutoApproveKind, UiKey>> = {
  preference: "center.memoryModel.group.preference",
  fact: "center.memoryModel.group.fact",
  lesson: "center.memoryModel.group.lesson",
};

/** What Tavi may remember, how it finds it again, and who keeps it: settings of the whole workspace, so an admin's. */
export function MemoryRows({ onOpen }: { readonly onOpen: OpenSettings }) {
  const { section, state, reload, replace } = useWorkspaceSettings();
  return (
    <>
      {state}
      {section === undefined ? null : <Rows answer={section.answer} reload={reload} replace={replace} onOpen={onOpen} />}
    </>
  );
}

function Rows({ onOpen, ...held }: HeldSettings & { readonly onOpen: OpenSettings }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { write, beside } = useWriteSettings(held);
  const save: SaveMemory = (key, value, { accepted, personal } = {}) =>
    write((current) => {
      const next = typeof value === "string" ? value : value(memoryOf(current));
      return saveMemorySettings(client, workspaceId, current, [key, next], accepted?.connectionId, personal);
    });
  const memory = memoryOf(held.answer);
  const enabled = useSetting(memory.enabled, (on) => save("enabled", on ? "on" : "off"));
  const capture = useSetting(memory.capture === "suggest", (on) => save("capture", on ? "suggest" : "off"));
  const sensitive = useSetting<string>(memory.sensitive, (next) => save("sensitive", next));
  const digest = useSetting(memory.digest === "weekly", (on) => save("digest", on ? "weekly" : "off"));
  const tidy = useSetting(memory.consolidation === "weekly", (on) => save("consolidation", on ? "weekly" : "off"));
  return (
    <>
      <SettingGroup title={t("settings.memory.remembering")}>
        <SwitchRow
          label={t("settings.memory.use")}
          help={t(enabled.value ? "settings.memory.useOn" : "settings.memory.useOff")}
          setting={enabled}
        />
        <SwitchRow
          label={t("settings.memory.learn")}
          help={
            capture.value
              ? withParts(t("settings.memory.learnOn"), {
                  link: (
                    <AppLink href={settingsPath("models")} onFollow={() => onOpen("models")}>
                      {t("settings.memory.models")}
                    </AppLink>
                  ),
                })
              : t("settings.memory.learnOff")
          }
          setting={capture}
        />
        <ChoiceRow
          label={t("settings.memory.sensitive")}
          help={t(sensitive.value === "suggest" ? "settings.memory.sensitiveSuggestHint" : "settings.memory.sensitiveSkipHint")}
          setting={sensitive}
        >
          <option value="skip">{t("settings.memory.sensitiveSkip")}</option>
          <option value="suggest">{t("settings.memory.sensitiveSuggest")}</option>
        </ChoiceRow>
      </SettingGroup>
      <SettingGroup title={t("settings.memory.keep")} about={t("settings.memory.keepAbout")}>
        {MEMORY_AUTO_APPROVE_KINDS.map((kind) => (
          <KeepRow key={kind} kind={kind} on={keeps(memory, kind)} save={save} />
        ))}
      </SettingGroup>
      <Finding memory={memory} save={save} />
      <SettingGroup title={t("settings.memory.tidying")}>
        <SwitchRow
          label={t("settings.memory.digest")}
          help={t(digest.value ? "settings.memory.digestOn" : "settings.memory.digestOff")}
          setting={digest}
        />
        <SwitchRow
          label={t("settings.memory.tidy")}
          help={t(tidy.value ? "settings.memory.tidyOn" : "settings.memory.tidyOff")}
          setting={tidy}
        />
      </SettingGroup>
      <SettingGroup title={t("settings.memory.limits")}>
        {MEMORY_LIMIT_FIELDS.map((field) => (
          <LimitRow key={field.name} {...field} value={memory.limits[field.name]} save={save} />
        ))}
      </SettingGroup>
      <MemoryProviderRows revision={held.answer.revision} beside={beside} />
    </>
  );
}

const keeps = ({ autoApprove }: Memory, kind: MemoryAutoApproveKind): boolean => autoApprove?.includes(kind) === true;

/** One kind of memory kept without asking: only what the reader wrote, and still shown with Undo. */
function KeepRow({ kind, on, save }: { readonly kind: MemoryAutoApproveKind; readonly on: boolean; readonly save: SaveMemory }) {
  const t = useT();
  const setting = useSetting(on, (next) =>
    save(
      "auto-approve",
      (memory) => MEMORY_AUTO_APPROVE_KINDS.filter((each) => (each === kind ? next : keeps(memory, each))).join(",") || "none",
    ),
  );
  return <SwitchRow label={t(KIND_LABELS[kind])} {...(setting.value ? { help: t("settings.memory.keepSeen") } : {})} setting={setting} />;
}

/** A number that bounds memory, within the owner's own bounds, which are said under it. */
function LimitRow({
  name,
  label,
  hint,
  value,
  save,
}: {
  readonly name: MemoryLimitName;
  readonly label: string;
  readonly hint: string;
  readonly value: number;
  readonly save: SaveMemory;
}) {
  const t = useT();
  const { min, max, default: byDefault } = MEMORY_LIMIT_BOUNDS[name];
  const setting = useSetting(String(value), async (next) =>
    /^\d+$/u.test(next) && Number(next) >= min && Number(next) <= max
      ? await save(`limits.${name}`, next)
      : { ok: false, message: t("settings.memory.limitOutside", { min, max }) },
  );
  const help = `${hint} ${t("settings.memory.limitRange", { min, max, byDefault })}`;
  return <TextRow label={label} help={help} setting={setting} inputMode="numeric" />;
}

/** How memory is searched: by its words, or by its meaning too, through a model that may be a service elsewhere. */
function Finding({ memory, save }: { readonly memory: Memory; readonly save: SaveMemory }) {
  const t = useT();
  const { ask, given, dialog } = useAskFirst<Accepted>();
  /** Saves; the owner may first want a yes to what is sent, and to which connection. One bound since asks anew. */
  const sending = async (
    change: () => Promise<Outcome<unknown>>,
    question: { readonly change: string; readonly title: string; readonly action: string; readonly again: () => void },
  ): Promise<Outcome<unknown>> => {
    const saved = await change();
    if (saved.ok || saved.code !== "APPROVAL_REQUIRED") return saved;
    const connection = saved.details?.["connectionId"];
    return ask({
      ...question,
      message: saved.message,
      yes: { connectionId: typeof connection === "string" && connection !== "" ? connection : undefined },
    });
  };
  const retrieval: Setting<string> = useSetting<string>(memory.retrieval, (next) => {
    const named = `retrieval ${next}`;
    const accepted = given(named);
    return sending(() => save("retrieval", next, { accepted }), {
      change: named,
      title: t("settings.memory.meaningAsk"),
      action: t("settings.memory.turnOn"),
      again: () => retrieval.set(next),
    });
  });
  const connection = memory.retrievalConnection;
  const personal: Setting<boolean> = useSetting<boolean>(connection !== undefined && memory.retrievalPersonal === connection, (on) => {
    const named = `personal ${String(on)}`;
    const accepted = given(named);
    return sending(() => save("retrieval", "hybrid", { accepted, personal: on }), {
      change: named,
      title: t("settings.memory.personalAsk"),
      action: t("settings.memory.turnOn"),
      again: () => personal.set(on),
    });
  });
  // As the owner has it, not as it was just picked: what follows from it is not there until it is saved.
  const byMeaning = memory.retrieval === "hybrid";
  return (
    <>
      <SettingGroup title={t("settings.memory.finding")}>
        <ChoiceRow
          label={t("settings.memory.search")}
          help={t(byMeaning ? "settings.memory.meaningHint" : "settings.memory.wordsHint")}
          setting={retrieval}
        >
          <option value="lexical">{t("settings.memory.words")}</option>
          <option value="hybrid">{t("settings.memory.meaning")}</option>
        </ChoiceRow>
        {byMeaning ? <IndexRow /> : null}
        {/* A local model embeds personal memory anyway: only what leaves this computer is asked for. */}
        {byMeaning && connection !== undefined ? (
          <SwitchRow
            label={t("settings.memory.personal")}
            help={t(personal.value ? "settings.memory.personalOn" : "settings.memory.personalOff", { connection })}
            setting={personal}
          />
        ) : null}
      </SettingGroup>
      {dialog}
    </>
  );
}

/** Memories made ready to be found by meaning: that happens in the background, and this does it now and says how far it got. */
function IndexRow() {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [error, setError] = useState<string>();
  const index = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const outcome = await reindexMemory(client, workspaceId);
    setBusy(false);
    setSaid(outcome.ok ? indexed(outcome.value, t) : undefined);
    if (!outcome.ok) setError(outcome.message);
  };
  return (
    <ActionRow
      label={t("settings.memory.index")}
      help={<span role="status">{busy ? t("settings.memory.indexing") : (said ?? t("settings.memory.indexHint"))}</span>}
      deeds={[{ label: t("settings.memory.indexNow"), onPress: () => void index() }]}
      busy={busy}
      error={error}
    />
  );
}

/** How far an indexing got. No model set is said in the page's language; the owner's other reasons as it says them. */
function indexed(answer: MemoryReindexAnswer, t: ReturnType<typeof useT>): string {
  if (answer.blocked !== undefined)
    return answer.model === null ? t("settings.memory.indexNoModel") : t("settings.memory.indexBlocked", { reason: answer.blocked });
  const counts = t("settings.memory.indexCounts", { indexed: answer.indexed, missing: answer.missing, failed: answer.failedTotal });
  if (answer.backingOff) return `${counts} ${t("settings.memory.indexBackingOff")}`;
  return answer.limited ? `${counts} ${t("settings.memory.indexLimited")}` : counts;
}

import { useEffect, useId, useRef, useState } from "react";

import { useUnsavedGuard } from "../../hooks/page.js";
import { copyDraft } from "../../lib/clipboard.js";
import { translateNow, useT } from "../../lib/i18n.js";
import type { SettingsClient } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { FieldParts } from "../../ui/Field.js";
import { Failure, InlineConfirm, Notice, Pending, StatusNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { withParts } from "../../ui/with-parts.js";
import { loadPersona, savePersona, type AgentSummary, type Persona } from "../center/memory-api.js";
import { AppLink } from "../shell/AppLink.js";
import { routinePath } from "../shell/route.js";
import { SETTINGS_BOUNDS } from "./common.js";
import { ConflictNotice } from "./SystemPromptEditor.js";
import { systemPromptLengthProblem } from "./system-prompt-api.js";

/** A routine's page inside Schedule, as a link. */
function RoutineLink({
  routineId,
  name,
  onOpen,
}: {
  readonly routineId: string;
  readonly name: string;
  readonly onOpen: ((routineId: string) => void) | undefined;
}) {
  return (
    <AppLink href={routinePath(routineId)} onFollow={onOpen === undefined ? undefined : () => onOpen(routineId)}>
      {name}
    </AppLink>
  );
}

/** "Morning news and Evening digest": routines named in a sentence. */
function routineNames(pins: readonly { readonly name: string }[]): string {
  const names = pins.map((pin) => pin.name);
  return names.length <= 1
    ? (names[0] ?? "")
    : translateNow("settings.instructions.namesAnd", { names: names.slice(0, -1).join(", "), last: names.at(-1) ?? "" });
}

/** Why a persona draft cannot be saved, or `undefined` when it can. */
function personaProblem(text: string): string | undefined {
  if (text.trim().length === 0) return translateNow("settings.instructions.personaEmpty");
  return systemPromptLengthProblem(text);
}

/** The persona editor's state, held by the page so a tab switch keeps the draft. */
export interface PersonaEditorState {
  readonly saved: Persona | undefined;
  readonly draft: string;
  readonly dirty: boolean;
  readonly loadError: string | undefined;
  readonly saving: boolean;
  readonly note: string | undefined;
  readonly conflict: string | undefined;
  readonly failure: string | undefined;
  readonly setDraft: (text: string) => void;
  readonly discard: () => void;
  readonly reloadSaved: () => void;
  readonly submit: () => Promise<void>;
  readonly copyDraft: () => void;
}

/**
 * An agent's persona: read whole with `agents show`, saved with `agents
 * update` asserting the `updatedAt` it was read at. A definition changed
 * meanwhile is a conflict with the same Reload saved / Copy draft as the
 * system prompt, and the draft is kept until one is chosen.
 */
export function usePersonaEditor(
  client: SettingsClient,
  workspaceId: string,
  agentId: string | undefined,
  onSaved: () => void,
  agents: readonly AgentSummary[],
): PersonaEditorState {
  const [saved, setSaved] = useState<Persona>();
  const [draft, setDraftText] = useState("");
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string>();
  const [conflict, setConflict] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  /** The read whose answer counts; an older one's (another agent's) is dropped. */
  const generation = useRef(0);

  useEffect(() => {
    if (agentId === undefined) return;
    const current = ++generation.current;
    // Another agent's notices describe a persona no longer shown.
    setSaved(undefined);
    setLoadError(undefined);
    setConflict(undefined);
    setFailure(undefined);
    setNote(undefined);
    void loadPersona(client, workspaceId, agentId).then((outcome) => {
      if (current !== generation.current) return;
      if (!outcome.ok) {
        setLoadError(outcome.message);
        return;
      }
      setSaved(outcome.value);
      setDraftText(outcome.value.systemPrompt);
    });
  }, [client, workspaceId, agentId, attempt]);

  const dirty = saved !== undefined && draft !== saved.systemPrompt;

  useUnsavedGuard(dirty);

  const submit = async (): Promise<void> => {
    if (saved === undefined || agentId === undefined || !dirty || personaProblem(draft) !== undefined || saving || conflict !== undefined)
      return;
    const current = generation.current;
    setSaving(true);
    setNote(undefined);
    setFailure(undefined);
    const outcome = await savePersona(client, workspaceId, agentId, draft, saved.updatedAt);
    setSaving(false);
    // Another agent was picked meanwhile: this answer describes a persona no longer shown.
    if (current !== generation.current) return;
    if (outcome.ok) {
      setSaved(outcome.value);
      setDraftText(outcome.value.systemPrompt);
      const pins = agents.find((agent) => agent.agentId === agentId)?.pinnedBy ?? [];
      setNote(
        pins.length === 0
          ? translateNow("settings.instructions.saved", { name: outcome.value.name })
          : translateNow("settings.instructions.savedPinned", {
              count: pins.length,
              name: outcome.value.name,
              routines: routineNames(pins),
            }),
      );
      onSaved();
      return;
    }
    if (outcome.code === "CONFLICT") setConflict(outcome.message);
    else if (outcome.code !== undefined && outcome.code !== "INTERNAL")
      setFailure(translateNow("settings.instructions.refused", { reason: outcome.message }));
    else setFailure(translateNow("settings.instructions.mayHaveApplied", { reason: outcome.message }));
  };

  return {
    saved,
    draft,
    dirty,
    loadError,
    saving,
    note,
    conflict,
    failure,
    setDraft: (text) => {
      setDraftText(text);
      setNote(undefined);
    },
    discard: () => {
      if (saved !== undefined) setDraftText(saved.systemPrompt);
    },
    reloadSaved: () => setAttempt((value) => value + 1),
    submit,
    copyDraft: () => {
      void copyDraft(draft).then(setNote);
    },
  };
}

/**
 * The Persona tab: the agent picker and the persona's form. Picking another
 * agent with unsaved changes asks first, in place: Discard, or Keep editing.
 */
export function PersonaEditor({
  persona,
  agents,
  agentId,
  onPick,
  onOpenRoutine,
}: {
  readonly persona: PersonaEditorState;
  readonly agents: readonly AgentSummary[];
  readonly agentId: string | undefined;
  readonly onPick: (agentId: string) => void;
  readonly onOpenRoutine?: ((routineId: string) => void) | undefined;
}) {
  const t = useT();
  const { saved, draft, dirty, loadError, saving, note, conflict, failure } = persona;
  /** An agent picked while the draft was dirty, waiting for Discard or Keep editing. */
  const [pending, setPending] = useState<string>();
  const ids = useId();
  const problem = personaProblem(draft);
  const canSave = saved !== undefined && dirty && problem === undefined && !saving && conflict === undefined;
  const picked = agents.find((agent) => agent.agentId === agentId);
  const pendingName = agents.find((agent) => agent.agentId === pending)?.name ?? pending;

  return (
    <div className="instructions-form">
      <FieldParts id={`${ids}-agent`} label={t("settings.instructions.agent")}>
        <Select
          value={agentId ?? ""}
          disabled={saving || pending !== undefined}
          onChange={(event) => {
            if (dirty) setPending(event.target.value);
            else onPick(event.target.value);
          }}
        >
          {agents.map((agent) => (
            <option key={agent.agentId} value={agent.agentId}>
              {agent.enabled ? agent.name : t("settings.instructions.agentDisabled", { name: agent.name })}
            </option>
          ))}
        </Select>
      </FieldParts>
      {pending === undefined ? null : (
        <InlineConfirm
          focusCancel
          label={t("settings.instructions.unsaved")}
          message={
            saved === undefined
              ? t("settings.instructions.unsavedThis", { other: pendingName ?? "" })
              : t("settings.instructions.unsavedNamed", { name: saved.name, other: pendingName ?? "" })
          }
          confirmLabel={t("settings.instructions.discard")}
          cancelLabel={t("settings.instructions.keepEditing")}
          onConfirm={() => {
            setPending(undefined);
            onPick(pending);
          }}
          onCancel={() => setPending(undefined)}
        />
      )}
      {picked !== undefined && !picked.enabled ? <Notice>{t("settings.instructions.agentOff")}</Notice> : null}
      {(picked?.pinnedBy ?? []).map((pin) => (
        <Notice key={pin.routineId}>
          {withParts(t("settings.instructions.pinned"), {
            routine: <RoutineLink routineId={pin.routineId} name={pin.name} onOpen={onOpenRoutine} />,
          })}
        </Notice>
      ))}
      {loadError !== undefined || saved === undefined ? (
        <Pending
          error={loadError}
          reload={persona.reloadSaved}
          label={t("settings.instructions.loadingPersona")}
          className="notice"
          status
        />
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void persona.submit();
          }}
        >
          <label htmlFor={`${ids}-text`}>{t("settings.instructions.tabPersona")}</label>
          <textarea
            id={`${ids}-text`}
            aria-label={t("settings.instructions.personaOf", { name: saved.name })}
            aria-describedby={`${ids}-count ${ids}-problem`}
            rows={10}
            maxLength={SETTINGS_BOUNDS.systemPrompt}
            disabled={saving}
            value={draft}
            onChange={(event) => persona.setDraft(event.target.value)}
          />
          <p id={`${ids}-count`} className="editor-count">
            {t("settings.instructions.count", { count: draft.length, max: SETTINGS_BOUNDS.systemPrompt })}
          </p>
          <Failure alert={false} id={`${ids}-problem`}>
            {problem ?? ""}
          </Failure>
          <div className="actions">
            <Button variant="primary" type="submit" disabled={!canSave}>
              {saving ? t("ui.parts.saving") : t("settings.instructions.savePersona")}
            </Button>
            {dirty ? (
              <Button disabled={saving} onClick={persona.discard}>
                {t("settings.instructions.discardChanges")}
              </Button>
            ) : null}
          </div>
        </form>
      )}
      <StatusNote note={note} className="" />
      {conflict === undefined ? null : (
        <ConflictNotice message={conflict} what="persona" disabled={saving} onReload={persona.reloadSaved} onCopy={persona.copyDraft} />
      )}
      {failure === undefined ? null : (
        <Failure as="div">
          <p>{failure}</p>
        </Failure>
      )}
    </div>
  );
}

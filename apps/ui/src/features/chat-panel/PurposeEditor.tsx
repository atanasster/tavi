import { actorWords, CHAT_INSTRUCTIONS_MAX, type PlacePurposeRevision } from "@tavi/contracts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { copyDraft } from "../../lib/clipboard.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { instantLabel, todayIn } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Failure, Pending, StatusNote } from "../../ui/Parts.js";
import { ConflictNotice } from "../settings/SystemPromptEditor.js";
import { useTimeZone } from "../shell/Workspace.js";
import { PurposeCount, PurposeExamples, type PurposeExampleKeys } from "./Purpose.js";

/** What is in force of a purpose, as it was last saved. */
interface PurposeNow {
  /** 0 when nobody ever said. */
  readonly revision: number;
  readonly current: { readonly text: string } | null;
}

/** Where a purpose is kept. */
export interface PurposeSource<Now extends PurposeNow> {
  readonly read: () => Promise<Outcome<Now>>;
  /** Saves a new revision against `now`, the one that was read; an empty `text` clears it. */
  readonly save: (text: string, now: Now) => Promise<Outcome<Now>>;
  /** What it was before, newest first. */
  readonly earlier: () => Promise<Outcome<readonly PlacePurposeRevision[]>>;
}

/** The purpose of a chat or a device: read, changed under a compare-and-set, cleared, and an earlier one put back. */
export function PurposeEditor<Now extends PurposeNow>({
  version,
  source,
  label,
  placeholder,
  examples,
  reads,
  advice,
  instead,
  onSaved,
}: {
  /** It is read again when this changes. */
  readonly version: string;
  readonly source: PurposeSource<Now>;
  readonly label: string;
  readonly placeholder: string;
  readonly examples: PurposeExampleKeys;
  /** When Tavi reads it, and who else gets answers shaped by it. */
  readonly reads: (now: Now) => string;
  /** What to know of a text such as the one in the field. */
  readonly advice?: ((text: string) => string | undefined) | undefined;
  /** What stands in the place of the editor where there is nothing to edit. */
  readonly instead?: ((now: Now) => ReactNode) | undefined;
  readonly onSaved?: (() => void) | undefined;
}) {
  const t = useT();
  const { data, error, reload, replace } = useLoaded(source.read, [version]);
  const [draft, setDraft] = useState<string>();
  /**
   * When to seed the draft from a load: `null` the first load; an answer, the
   * next load that is not it (a Reload saved: the answer held when it was
   * asked is stale); `undefined` never — a refresh must not erase what the
   * reader is writing.
   */
  const [adoptAfter, setAdoptAfter] = useState<object | null | undefined>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<string>();
  const [refusal, setRefusal] = useState<string>();
  const [savedNote, setSavedNote] = useState(false);
  /** What a Copy draft said: the draft is on the clipboard, or how to copy it by hand. */
  const [copied, setCopied] = useState<string>();
  const [history, setHistory] = useState(0);
  const id = useId();
  const saved = data?.current?.text ?? "";
  /** The saved text the editor last showed, so a change made elsewhere reaches an editor the reader has not touched. */
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (data === undefined) return;
    const now = data.current?.text ?? "";
    if (adoptAfter !== undefined && data !== adoptAfter) {
      setDraft(now);
      setAdoptAfter(undefined);
    } else if (shown.current !== undefined && shown.current !== now && draft === shown.current) {
      setDraft(now);
    }
    shown.current = now;
  }, [data, adoptAfter, draft]);

  if (data === undefined) return <Pending error={error} />;
  const other = instead?.(data);
  if (other !== undefined) return other;
  const text = draft ?? saved;
  const dirty = text !== saved;
  const over = text.length > CHAT_INSTRUCTIONS_MAX;
  const save = async (next: string): Promise<void> => {
    setSaving(true);
    setConflict(undefined);
    setRefusal(undefined);
    setCopied(undefined);
    const outcome = await source.save(next.trim() === "" ? "" : next, data);
    setSaving(false);
    if (outcome.ok) {
      // The acknowledgement is the saved state: the draft becomes it now, and
      // the read that follows confirms it, or says what became of it since.
      replace(outcome.value);
      setDraft(outcome.value.current?.text ?? "");
      setSavedNote(true);
      setHistory((value) => value + 1);
      reload();
      onSaved?.();
    } else if (outcome.code === "CONFLICT") setConflict(t("chatPanel.instructions.conflict"));
    else setRefusal(outcome.message);
  };
  const advised = advice?.(text);
  return (
    <section className="chat-panel-editor" aria-label={label}>
      <h5>
        <label htmlFor={id}>{label}</label>{" "}
        {data.revision === 0 ? null : <span className="muted">{t("chatPanel.instructions.revision", { revision: data.revision })}</span>}
      </h5>
      <textarea
        id={id}
        rows={8}
        value={text}
        placeholder={placeholder}
        onChange={(event) => {
          setDraft(event.target.value);
          setSavedNote(false);
        }}
        aria-invalid={over}
      />
      {text === "" ? (
        <PurposeExamples
          examples={examples}
          onUse={(example) => {
            setDraft(example);
            setSavedNote(false);
          }}
        />
      ) : null}
      <p className="chat-panel-note meta-sm">{reads(data)}</p>
      {advised === undefined ? null : <p className="chat-panel-note meta-sm">{advised}</p>}
      <p className="chat-panel-note meta-sm">
        {dirty || savedNote ? <span className="chat-panel-mark">{t("chatPanel.instructions.appliesNext")}</span> : null}{" "}
        <PurposeCount text={text} />
      </p>
      <StatusNote note={copied} className="" />
      {conflict === undefined ? null : (
        <ConflictNotice
          message={conflict}
          what="instructions"
          disabled={saving}
          onReload={() => {
            setConflict(undefined);
            setCopied(undefined);
            setAdoptAfter(data);
            reload();
          }}
          onCopy={() => void copyDraft(text).then(setCopied)}
        />
      )}
      <Failure message={refusal} />
      <div className="actions">
        <Button variant="primary" size="sm" disabled={!dirty || saving || over} onClick={() => void save(text)}>
          {saving ? t("ui.parts.saving") : t("chatPanel.instructions.save")}
        </Button>
        {/* Discard is offered for an edit, Clear for saved instructions: each only when it would do something. */}
        {dirty ? (
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(saved)}>
            {t("chatPanel.instructions.discard")}
          </Button>
        ) : null}
        {saved === "" ? null : (
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => {
              setDraft("");
              void save("");
            }}
          >
            {t("chatPanel.instructions.clear")}
          </Button>
        )}
      </div>
      {data.revision === 0 ? null : (
        <History
          key={history}
          earlier={source.earlier}
          onUse={(revision) => {
            setDraft(revision.text);
            setSavedNote(false);
          }}
        />
      )}
    </section>
  );
}

interface Earlier {
  readonly earlier: () => Promise<Outcome<readonly PlacePurposeRevision[]>>;
  readonly onUse: (revision: PlacePurposeRevision) => void;
}

/** Earlier revisions, read when opened; any can be taken back into the draft (undo). */
function History({ earlier, onUse }: Earlier) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <details className="chat-panel-inherited" onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary className="disclosure">{t("chatPanel.instructions.history")}</summary>
      {open ? <HistoryList earlier={earlier} onUse={onUse} /> : null}
    </details>
  );
}

function HistoryList({ earlier, onUse }: Earlier) {
  const t = useT();
  const { data, error } = useLoaded(earlier);
  const timeZone = useTimeZone();
  if (data === undefined) return <Pending error={error} />;
  const today = todayIn(timeZone);
  return (
    <ol className="chat-panel-records">
      {data.map((revision) => (
        <li key={revision.revision}>
          <span className="chat-panel-item-title truncate">
            {revision.text === "" ? t("chatPanel.instructions.cleared") : revision.text}
          </span>
          <span className="chat-panel-item-detail meta-sm">
            {t("chatPanel.instructions.revisionLine", {
              revision: revision.revision,
              author: actorWords(revision.author),
              when: instantLabel(revision.recordedAt, timeZone, today),
            })}{" "}
            <Button variant="ghost" size="sm" onClick={() => onUse(revision)}>
              {t("chatPanel.instructions.useThis")}
            </Button>
          </span>
        </li>
      ))}
    </ol>
  );
}

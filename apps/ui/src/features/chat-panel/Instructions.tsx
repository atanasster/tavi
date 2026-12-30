import type { ChatContextAnswer } from "@tavi/contracts";
import { useState } from "react";

import { loadPromptPreview } from "../center/memory-api.js";
import { LayerRow } from "../center/LayerRow.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { Pending } from "../../ui/Parts.js";
import type { Session } from "../shell/shell.js";
import { loadChatContext, loadChatHistory, loadChatPreview, saveChatInstructions } from "./api.js";
import { useWorkspace } from "../shell/Workspace.js";
import { Button } from "../../ui/Button.js";
import { PURPOSE_EXAMPLES, PurposeField } from "./Purpose.js";
import { PurposeEditor } from "./PurposeEditor.js";

/**
 * Purpose, in the chat panel's Setup: the chat's own
 * instructions, the top layer of its prompt, edited here; the layers it
 * inherits, edited where they live. On an owner without `chat-context` the
 * section is the read-only view of the inherited layers, and in a chat
 * somebody else shared (`whose`) the purpose is theirs to change.
 *
 * Before the chat's first message the instructions are a draft the page
 * holds and sends with that message; after, each save is a revision
 * under a compare-and-set that applies from the chat's next turn.
 */
export function Instructions({
  session,
  editable,
  whose,
  shared = false,
  draft,
  onDraft,
  onSettings,
  onOpenTask,
  onSaved,
  version = "",
}: {
  readonly session?: Session | undefined;
  /** Whether the owner offers `chat-context`. */
  readonly editable: boolean;
  /** Whose the chat is, by name, when it is somebody else's. */
  readonly whose?: string | undefined;
  /** Whether others are in the chat too. */
  readonly shared?: boolean;
  /** A new chat's instructions, held by the page until its first message carries them. */
  readonly draft?: string | undefined;
  readonly onDraft?: ((text: string) => void) | undefined;
  /** Settings → Instructions; absent for a person who may not open it. */
  readonly onSettings?: (() => void) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  /** Told after a save the owner acknowledged, so what shows the chat's instructions elsewhere reads them again. */
  readonly onSaved?: (() => void) | undefined;
  /** What changes when the chat's instructions may have changed elsewhere: they are read again then. */
  readonly version?: string | undefined;
}) {
  const t = useT();
  const taskId = session?.taskId;
  /** Moves on each save, so the preview below is read again with the new instructions. */
  const [saved, setSaved] = useState(0);
  return (
    <>
      {!editable ? null : taskId === undefined ? (
        onDraft === undefined ? null : (
          <DraftInstructions draft={draft ?? ""} onDraft={onDraft} />
        )
      ) : whose !== undefined ? (
        <TheirInstructions key={taskId} taskId={taskId} whose={whose} version={version} />
      ) : (
        <ChatInstructions
          key={taskId}
          version={version}
          taskId={taskId}
          shared={shared}
          onOpenTask={onOpenTask}
          onSaved={() => {
            setSaved((value) => value + 1);
            onSaved?.();
          }}
        />
      )}
      {/* What stands beneath the purpose of somebody else's chat is their Tavi's to read. */}
      {whose !== undefined ? null : <Inherited version={`${version}|${saved}`} taskId={editable ? taskId : undefined} />}
      <p className="chat-panel-links">
        {onSettings === undefined ? null : (
          <Button variant="ghost" size="sm" onClick={onSettings}>
            {t("chatPanel.instructions.settingsLink")}
          </Button>
        )}
      </p>
    </>
  );
}

/** A new chat's purpose, held by the page until its first message carries it. */
const DraftInstructions = ({ draft, onDraft }: { readonly draft: string; readonly onDraft: (text: string) => void }) => (
  <section className="chat-panel-editor" aria-label={translateNow("chatPanel.instructions.label")}>
    <PurposeField text={draft} onText={onDraft} />
  </section>
);

/** The purpose of a chat somebody else shared: read here, and theirs alone to change. */
function TheirInstructions({ taskId, whose, version }: { readonly taskId: string; readonly whose: string; readonly version: string }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error } = useLoaded(() => loadChatContext(client, workspaceId, taskId), [version]);
  if (data === undefined) return <Pending error={error} />;
  const text = data.current?.text ?? "";
  return (
    <section className="chat-panel-editor" aria-label={t("chatPanel.instructions.label")}>
      <h5>{t("chatPanel.instructions.heading")}</h5>
      <p className={text === "" ? "muted" : "purpose-text"}>{text === "" ? t("chatPanel.instructions.noneYet") : text}</p>
      <p className="chat-panel-note meta-sm">{t("chatPanel.instructions.notYours", { name: whose })}</p>
    </section>
  );
}

/** The purpose of a chat of the reader's, or of the place it goes on in, which its next chats have too. */
function ChatInstructions({
  version,
  taskId,
  shared,
  onOpenTask,
  onSaved,
}: {
  readonly version: string;
  readonly taskId: string;
  readonly shared: boolean;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onSaved?: (() => void) | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  return (
    <PurposeEditor<ChatContextAnswer>
      version={version}
      source={{
        read: () => loadChatContext(client, workspaceId, taskId),
        save: (text, { revision }) => saveChatInstructions(client, workspaceId, taskId, text, revision),
        earlier: async () => {
          const history = await loadChatHistory(client, workspaceId, taskId);
          return history.ok ? { ok: true, value: history.value.revisions } : history;
        },
      }}
      label={t("chatPanel.instructions.heading")}
      placeholder={t("chatPanel.instructions.placeholder")}
      examples={PURPOSE_EXAMPLES}
      reads={({ place }) =>
        [
          t("chatPanel.instructions.reads"),
          ...(place === undefined ? [] : [t("chatPanel.instructions.keptWithPlace")]),
          ...(shared ? [t("chatPanel.instructions.readsShared")] : []),
        ].join(" ")
      }
      instead={({ delegatedFrom }) =>
        delegatedFrom === undefined ? undefined : (
          <section className="chat-panel-editor" aria-label={t("chatPanel.instructions.label")}>
            <h5>{t("chatPanel.instructions.heading")}</h5>
            <p className="chat-panel-note meta-sm">{t("chatPanel.instructions.agentTask")}</p>
            {onOpenTask === undefined ? null : (
              <Button variant="ghost" size="sm" onClick={() => onOpenTask(delegatedFrom)}>
                {t("chatPanel.instructions.openParent")}
              </Button>
            )}
          </section>
        )
      }
      onSaved={onSaved}
    />
  );
}

/**
 * The layers the chat inherits, folded away: with a chat, the layers its next
 * turn would be given (its own base, then its instructions); without one, what
 * a new chat is given now.
 */
export function Inherited({
  version,
  taskId,
}: {
  /** Read again when it changes: after each save. */ readonly version: string;
  readonly taskId: string | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error } = useLoaded(
    () => (taskId === undefined ? loadPromptPreview(client, workspaceId) : loadChatPreview(client, workspaceId, taskId)),
    [version],
  );
  return (
    <details className="chat-panel-inherited" open={taskId === undefined}>
      <summary className="disclosure">
        {t(taskId === undefined ? "chatPanel.instructions.newChatLayers" : "chatPanel.instructions.nextTurnPrompt")}
      </summary>
      <p className="chat-panel-note meta-sm">
        {t(taskId === undefined ? "chatPanel.instructions.newChatNote" : "chatPanel.instructions.nextTurnNote")}
      </p>
      {data === undefined ? (
        <Pending error={error} />
      ) : (
        <>
          <ol className="prompt-layers list-reset" aria-label={t("chatPanel.instructions.layers")}>
            {data.layers.map((layer, index) => (
              <LayerRow key={`${layer.kind}:${layer.source ?? ""}:${index}`} layer={layer} />
            ))}
          </ol>
          {data.budget === undefined ? null : <Budget fixed={data.budget.fixedTokens} max={data.budget.maxTokens} />}
        </>
      )}
    </details>
  );
}

/** Past this share of the budget, the fixed prompt leaves little room for memory, skills and the runtime facts. */
const BUDGET_WARN_SHARE = 0.6;

/**
 * The fixed prompt's size against the context budget each call is checked
 * against: past it a call is refused, and near it memory and skills are
 * squeezed out first.
 */
function Budget({ fixed, max }: { readonly fixed: number; readonly max: number }) {
  const t = useT();
  const over = fixed > max;
  const near = !over && fixed > max * BUDGET_WARN_SHARE;
  return (
    <p className={over || near ? "chat-panel-budget meta-sm warn" : "chat-panel-budget meta-sm"} role={over || near ? "alert" : undefined}>
      {t("chatPanel.instructions.budget", { fixed, max })}
      {over ? ` ${t("chatPanel.instructions.overBudget")}` : near ? ` ${t("chatPanel.instructions.nearBudget")}` : null}
    </p>
  );
}

import { useState } from "react";
import { AGENT_TREE_LIMIT, type AgentTreeNode, type TaskNeedKind } from "@tavi/contracts";
import { errorMessage, nowTimestamp } from "@tavi/contracts/util";

import { useNow } from "../../hooks/use-poll.js";
import { listed, statusLabel } from "../../lib/format.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { refusal } from "../../lib/ipc.js";
import { AGENT_TREE_MAX_INDENT_EM } from "../../lib/layout.js";
import { formatElapsed } from "../../lib/time.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { Failure } from "../../ui/Parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import { workerEnded } from "./use-agent-tree.js";
import { FinalText, workerLabel } from "./WorkerView.js";

/** A turn with more cards than this shows its ended ones in brief: one line each, the answer a press away. */
const BRIEF_FROM = 4;

/** What a task waits on a person for, as a worker's card names it. */
const NEED_LABELS: Readonly<Record<TaskNeedKind, UiKey>> = {
  approval: "workers.need.approval",
  review: "workers.need.review",
  question: "workers.need.question",
  handoff: "workers.need.handoff",
  connect: "workers.need.connect",
};

/**
 * The agents a turn handed work to, under that turn: each one's name, how it
 * stands and for how long, what it is doing now, and — once it ended — its
 * answer. **Stop** ends one still going; **See what it did** opens its
 * view-only transcript beside the chat. An agent that one of these started is
 * set in under it; two of the same agent are told apart by number; and a turn
 * that handed work to many shows the ended ones in one line each. Workers are seen, not chatted with: what one asks is a card
 * of the chat's own.
 */
export function WorkerCards({
  nodes,
  baseDepth,
  opened,
  onOpenWorker,
  onChanged,
  truncated = false,
}: {
  readonly nodes: readonly AgentTreeNode[];
  /** The chat's own depth in the tree: an agent it started is set in by none. */
  readonly baseDepth: number;
  /** The worker whose transcript is open. */
  readonly opened?: string | undefined;
  readonly onOpenWorker: (node: AgentTreeNode) => void;
  /** A worker was stopped: the tree is read again. */
  readonly onChanged: () => void;
  /** The owner listed only the first agents of a longer tree: said under these. */
  readonly truncated?: boolean;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const going = nodes.some((node) => !workerEnded(node.status));
  // A worker still going counts up; ended ones stand still, so no clock runs for them.
  useNow(1_000, going);
  if (nodes.length === 0) return null;
  const brief = nodes.length > BRIEF_FROM;
  // Two workers of one agent carry the same label: each gets its number, so a card and its buttons name one worker.
  const labels = nodes.map((node) => workerLabel(node));
  const nameOf = (index: number): string => {
    const label = labels[index] ?? "";
    if (labels.indexOf(label) === labels.lastIndexOf(label)) return label;
    return t("workers.cards.numbered", { label, number: labels.slice(0, index + 1).filter((one) => one === label).length });
  };
  const stop = async (taskId: string): Promise<void> => {
    if (busy !== undefined) return;
    setBusy(taskId);
    setError(undefined);
    try {
      const answer = await client.request("cancel", { taskId, reason: translateNow("workers.cards.stopReason") });
      if (!answer.ok) throw new Error(refusal(answer, t("workers.cards.stopRefused")));
      onChanged();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="worker-cards" aria-label={t("workers.cards.label")}>
      <Failure message={error} />
      <ul className="list-reset">
        {nodes.map((node, index) => {
          const label = nameOf(index);
          const ended = workerEnded(node.status);
          const elapsed = formatElapsed(Math.max(0, Date.parse(ended ? node.updatedAt : nowTimestamp()) - Date.parse(node.createdAt)));
          return (
            <li
              key={node.taskId}
              className={ended ? "worker-card" : "worker-card worker-card-going"}
              data-worker={node.taskId}
              title={node.taskId}
              // The header's count sends focus here.
              tabIndex={-1}
              style={{ marginInlineStart: `${Math.min(AGENT_TREE_MAX_INDENT_EM, Math.max(0, node.depth - baseDepth - 1))}em` }}
            >
              <div className="worker-card-line">
                <span className="worker-card-name truncate">{label}</span>
                <span className="badge badge-plain">{statusLabel(node.status)}</span>
                <span className="meta-base">{elapsed}</span>
                {node.needs?.length ? (
                  <strong className="meta-base">
                    {t("workers.cards.needs", { needs: listed(node.needs.map((need) => t(NEED_LABELS[need]))) })}
                  </strong>
                ) : null}
                <span className="worker-card-actions">
                  <Button variant="ghost" size="sm" aria-pressed={opened === node.taskId} onClick={() => onOpenWorker(node)}>
                    {t("workers.cards.open")}
                    <span className="visually-hidden"> ({label})</span>
                  </Button>
                  {ended ? null : (
                    <Button variant="ghost" size="sm" disabled={busy !== undefined} onClick={() => void stop(node.taskId)}>
                      {t("workers.cards.stop")}
                      <span className="visually-hidden"> ({label})</span>
                    </Button>
                  )}
                </span>
              </div>
              {node.activity !== undefined && !ended ? (
                <p className="worker-card-activity meta-base truncate">
                  {node.activity.kind === "tool" ? t("workers.cards.using", { tool: node.activity.text }) : node.activity.text}
                </p>
              ) : null}
              {node.finalText !== undefined && ended && !brief ? (
                <FinalText key={`${node.taskId}:${node.updatedAt}`} text={node.finalText} label={label} />
              ) : null}
            </li>
          );
        })}
      </ul>
      {truncated ? <p className="meta-base">{t("workers.cards.truncated", { tasks: AGENT_TREE_LIMIT })}</p> : null}
    </section>
  );
}

import type { ConversationFold, InvocationContext, WorkflowMessage } from "@tavi/contracts";
import { isUntrusted } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { buildEpochRolloverFold, epochRolloverOf, isSummaryMessage, planEpochRollover } from "./epoch.js";
import type { CompiledWorkflowGraph } from "./graph.js";
import { pendingInterruptOf } from "./interrupts.js";
import type { WorkflowScope } from "./scope.js";

/**
 * A fold prepared while its chat was idle: good only while the conversation still ends at `afterId`. Its memory
 * flush is not run yet — it would claim the epoch's once-only flush mark for a fold that may be dropped — but
 * when the fold is applied (`flush`), behind the turn, at background priority.
 */
export interface PreparedFold {
  readonly afterId: string;
  readonly fold: ConversationFold;
  /** The folded epoch's memory flush, started once the fold is applied; it settles on its own, never failing. */
  readonly flush: () => Promise<void>;
  /** Erases the fold's archive, when the fold is dropped: no summary will ever point at it. Never failing. */
  readonly discard: () => void;
}

/**
 * A stand-in for the next person message, so the plan folds the whole conversation, its last exchange
 * included, as a fresh context at the next admission would. Never stored: the fold removes only real ids.
 */
const NEXT_TURN: WorkflowMessage = { id: "idle-fold-next-turn", role: "user", text: "" };

/**
 * A chat's fold, prepared off the turn (`voice.sessionIdleMs`): its archive and summary are made while the chat
 * is idle, and nothing is written to the thread. The next admission takes it (`takePrepared`) and applies it with
 * no model call to wait for; the epoch's memory flush then runs behind the turn, at background priority
 * (`idle-fold`). An admission that comes while it is being prepared cancels it, and that turn keeps the
 * unfolded history. None is prepared while a turn runs.
 */
export function createIdleFolds(scope: WorkflowScope & { readonly compiled: CompiledWorkflowGraph }) {
  const {
    authorizeModelsOffTurn,
    compiled,
    conversationTainted,
    epochSummaryUntrusted,
    flushBeforeRollover,
    inheritedLabelOf,
    labelledFold,
    newId,
    now,
    options,
    previousLabelState,
    spanLabel,
    targetWaiting,
    turnBaseline,
    turnBaselines,
  } = scope;
  const preparing = new Map<string, AbortController>();
  const prepared = new Map<string, PreparedFold>();
  /** Erases a dropped fold's archive, behind whatever comes next. */
  const discardOf = (fold: ConversationFold, taskId: string) => () => {
    const artifactId = epochRolloverOf(fold)?.artifactId;
    const erase = options.artifacts?.eraseArtifacts;
    if (artifactId === undefined || erase === undefined) return;
    void (async () => await erase([artifactId]))().catch((error: unknown) => {
      options.onDiagnostic?.("an idle fold's dropped archive could not be erased", { taskId, error: errorMessage(error) });
    });
  };

  /** Prepares `threadId`'s fold; true when one is ready for its next admission. */
  const prepareIdleFold = async (input: { readonly threadId: string; readonly signal: AbortSignal }): Promise<boolean> => {
    const { threadId } = input;
    // A turn runs (its admission has begun): its checkpoint is mid-turn, and the turn would drop the fold anyway.
    if (turnBaselines.has(threadId)) return false;
    preparing.get(threadId)?.abort();
    const own = new AbortController();
    preparing.set(threadId, own);
    prepared.get(threadId)?.discard();
    prepared.delete(threadId);
    const signal = AbortSignal.any([input.signal, own.signal]);
    try {
      const state = await compiled.getState({ configurable: { thread_id: threadId } });
      if (pendingInterruptOf(state) !== undefined) return false;
      const values = state.values as { readonly conversation?: readonly WorkflowMessage[]; readonly invocation?: InvocationContext };
      const conversation = values.conversation ?? [];
      const invocation = values.invocation;
      const last = conversation.at(-1);
      if (invocation === undefined || last === undefined) return false;
      const plan = planEpochRollover([...conversation, NEXT_TURN], { triggerAt: 0, keepRecent: 0 });
      if (plan === undefined) return false;
      // Folding only earlier summaries frees nothing.
      const byId = new Map(conversation.map((message) => [message.id, message]));
      if (plan.removeIds.every((id) => isSummaryMessage(byId.get(id)))) return false;
      // The chat's own target, else the first of its chain not cooling down, as the admission's flush picks it.
      const scopeOf = { workspaceId: invocation.workspaceId, principalId: invocation.principalId };
      const saved = await options.taskRouting?.effectiveTarget?.(scopeOf, invocation.runId).catch(() => undefined);
      const chain = saved === undefined ? await turnBaseline(threadId, invocation) : [saved];
      let target = chain[0];
      for (const candidate of chain) {
        if (!(await targetWaiting(candidate))) {
          target = candidate;
          break;
        }
      }
      if (target === undefined) return false;
      const labels = previousLabelState(values, conversation);
      const tainted = isUntrusted(inheritedLabelOf(invocation)) || conversationTainted(labels);
      const flushTarget = target;
      const flush = () =>
        flushBeforeRollover(
          authorizeModelsOffTurn(invocation),
          flushTarget,
          invocation,
          conversation,
          plan.removeIds,
          tainted,
          undefined,
          undefined,
          "idle-fold",
        ).catch((error: unknown) => {
          options.onDiagnostic?.("an idle fold's memory flush failed", { taskId: invocation.runId, error: errorMessage(error) });
        });
      if (signal.aborted) return false;
      const untrusted = await epochSummaryUntrusted(invocation.runId);
      const fold = labelledFold(
        await buildEpochRolloverFold(options.artifacts, invocation, conversation, plan.removeIds, newId, now, [], {
          untrusted,
          label: spanLabel(conversation, plan.removeIds, labels),
        }),
        conversation,
        labels,
      );
      if (fold === undefined) return false;
      const discard = discardOf(fold, invocation.runId);
      if (signal.aborted || turnBaselines.has(threadId)) {
        discard();
        return false;
      }
      prepared.set(threadId, { afterId: last.id, fold, flush, discard });
      return true;
    } finally {
      if (preparing.get(threadId) === own) preparing.delete(threadId);
    }
  };

  /**
   * What an admission of `threadId` takes: the fold prepared for it, once, and any still being prepared is
   * cancelled — the admission keeps the history as it is.
   */
  const takePrepared = (threadId: string): PreparedFold | undefined => {
    preparing.get(threadId)?.abort();
    preparing.delete(threadId);
    const fold = prepared.get(threadId);
    prepared.delete(threadId);
    return fold;
  };

  return { prepareIdleFold, takePrepared };
}

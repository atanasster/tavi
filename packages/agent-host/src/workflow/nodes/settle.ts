import { isTrustedPublic, parseAgentState } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { assertLeaseCurrent, threadIdOf } from "../run-config.js";
import type { WorkflowScope } from "../scope.js";
import type { WorkflowNode } from "../state.js";

/**
 * The settle node: a turn whose first call was all that was asked (`FirstCall.settles`) ends with fixed words about what
 * that call returned, and no model is asked. One that was refused, denied or failed, or that nobody has words for, is
 * the model's to answer, with the result before it.
 */
export function createSettleNode(scope: WorkflowScope): WorkflowNode {
  const { contextLabelOf, newId, observers, options } = scope;
  return async (state, config) => {
    const current = parseAgentState(state);
    await assertLeaseCurrent(options, config);
    const { settling, conversation } = current;
    const admission = observers.get(threadIdOf(config));
    const result = conversation.findLast(({ role, toolCallId }) => role === "tool" && toolCallId === settling?.callId);
    let text: string | undefined;
    if (settling !== null && result !== undefined && result.isError !== true && admission?.signal?.aborted !== true) {
      try {
        text = await options.settledWords?.({ as: settling.as, lang: settling.lang, output: result.output });
      } catch (error) {
        options.onDiagnostic?.("a call that answers its turn could not be put in words; the model is asked", {
          taskId: current.runId,
          reason: errorMessage(error),
        });
      }
    }
    if (text === undefined || text === "") return { settling: null };
    const attemptId = newId("attempt");
    // Shown, said and saved as a model's words are.
    admission?.onModelEvent?.({ type: "text.delta", attemptId, blockId: newId("block"), text });
    const label = contextLabelOf(current);
    return {
      settling: null,
      conversation: [{ id: `assistant-${attemptId}`, role: "assistant" as const, text, ...(isTrustedPublic(label) ? {} : { label }) }],
      // A round of approvals is known by its step: the next turn's is another.
      steps: 1,
      phase: "completed" as const,
      finalText: text,
    };
  };
}

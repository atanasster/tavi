import { FIRST_CALL_TOOLS, parseAgentState, TRUSTED_PUBLIC } from "@tavi/contracts";
import type { WorkflowScope } from "../scope.js";
import type { WorkflowNode } from "../state.js";

/**
 * The first node: the calls a new admission asked to run before its first model step (`AdmitInput.firstCalls`),
 * made an ordinary round — an assistant message that names them, pending calls and their gate verdicts — so they
 * pass the approve, tools and review nodes as a model's call would: the same permission check, hooks, labels,
 * history and image window. Only `FIRST_CALL_TOOLS`, and only those the turn is offered now (a voice core that
 * leaves `camera.look` out runs none); the rest are dropped, and with none left the model is asked as before.
 * Takes no model step: the turn's step guard counts from the model node, which finds the turn's person message new.
 */
export function createFirstNode(scope: WorkflowScope): WorkflowNode {
  const { gateVerdictsOf, hiddenByRule, newId, stepFactsOf, toolContextOf } = scope;
  return async (state, config) => {
    const current = parseAgentState(state);
    const asked = current.firstCalls.filter((call) => (FIRST_CALL_TOOLS as readonly string[]).includes(call.tool));
    if (asked.length === 0) return { firstCalls: [] };
    const facts = stepFactsOf(current.invocation, current.runId);
    const [offered, hidden] = await Promise.all([facts.offered(), hiddenByRule(current.invocation, current.runId, facts)]);
    const offeredIds = new Set(offered.map((tool) => tool.id));
    const made = asked
      .filter((call) => offeredIds.has(call.tool) && !hidden(call.tool))
      .map(({ tool, input, settles }) => ({ settles, call: { id: newId("first"), name: tool, input } }));
    const calls = made.map(({ call }) => call);
    const [only, ...more] = made;
    if (only === undefined) return { firstCalls: [] };
    const attemptId = newId("first-attempt");
    // Read from the person's sentence alone: nothing the chat has read since, a notice that came with it among them, had a say.
    const own = made.every(({ settles }) => settles !== undefined) ? TRUSTED_PUBLIC : undefined;
    return {
      firstCalls: [],
      settling: only.settles === undefined || more.length > 0 ? null : { callId: only.call.id, ...only.settles },
      // A provider rejects a tool result whose call no assistant message introduced: the calls live on one, with
      // no words, as a model's would.
      conversation: [{ id: `assistant-${attemptId}`, role: "assistant" as const, text: "", toolCalls: calls }],
      pendingToolCalls: calls,
      pendingToolAttemptId: attemptId,
      toolDisclosureRequired: false,
      gateVerdicts: await gateVerdictsOf(
        current,
        calls,
        undefined,
        toolContextOf(current.invocation, config),
        "",
        undefined,
        facts.origin,
        own,
      ),
      phase: "running" as const,
    };
  };
}

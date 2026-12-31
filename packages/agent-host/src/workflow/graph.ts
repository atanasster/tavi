import type { RunnableConfig } from "@langchain/core/runnables";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { END, START, StateGraph } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import { AgentStateDataSchema, type CheckpointDescriptor } from "@tavi/contracts";
import { CallSchema } from "./dispatch.js";
import { GraphState, type WorkflowNode } from "./state.js";
import { disableRemoteTracing } from "./tracing.js";
import { AGENTS_WAIT_TOOL_ID, ASK_USER_TOOL_ID } from "./waits.js";

/** Minimal structural view of a compiled graph; avoids naming LangGraph's internals. */
interface InvokableGraph {
  invoke(input: unknown, config: RunnableConfig): Promise<unknown>;
}

export async function invokeGraph(graph: InvokableGraph, input: unknown, config: RunnableConfig): Promise<unknown> {
  // Read by LangChain on every run, so cleared before each: a switch set since the last run turns nothing on.
  disableRemoteTracing();
  // Each admitted task owns an independent checkpoint namespace. A worker
  // admitted from a tool must not inherit LangGraph's ambient parent-node
  // configuration, which treats its approval interrupt as a subgraph interrupt.
  return AsyncLocalStorageProviderSingleton.runWithConfig({}, () => graph.invoke(input, config), true);
}

/** The saver's most recent checkpoint for a thread, if any. */
export async function latestCheckpointOf(saver: BaseCheckpointSaver, threadId: string): Promise<CheckpointDescriptor | undefined> {
  return (await listCheckpoints(saver, threadId, 1))[0];
}

export async function listCheckpoints(
  saver: BaseCheckpointSaver,
  threadId: string,
  limit: number,
): Promise<readonly CheckpointDescriptor[]> {
  const rows: CheckpointDescriptor[] = [];
  for await (const row of saver.list({ configurable: { thread_id: threadId } }, { limit })) {
    rows.push({
      threadId,
      checkpointId: String(row.config.configurable?.["checkpoint_id"]),
      checkpointNamespace: String(row.config.configurable?.["checkpoint_ns"] ?? ""),
      parentCheckpointId: row.parentConfig?.configurable?.["checkpoint_id"] ?? null,
      // LangGraph stamps the checkpoint itself; its metadata carries no time.
      createdAt: row.checkpoint.ts,
    });
  }
  return rows;
}

/** The task graph: first, model, approve, tools, review, settle and finalize, and the edges between them. */
export function buildWorkflowGraph(
  nodes: {
    readonly firstNode: WorkflowNode;
    readonly modelNode: WorkflowNode;
    readonly approveNode: WorkflowNode;
    readonly toolsNode: WorkflowNode;
    readonly reviewNode: WorkflowNode;
    readonly settleNode: WorkflowNode;
    readonly finalizeNode: WorkflowNode;
  },
  saver: BaseCheckpointSaver,
) {
  const { firstNode, modelNode, approveNode, toolsNode, reviewNode, settleNode, finalizeNode } = nodes;
  const pendingOf = (state: unknown): number => {
    const parsed = AgentStateDataSchema.safeParse(state);
    return parsed.success ? parsed.data.pendingToolCalls.length : 0;
  };
  const graphBuilder = new StateGraph(GraphState)
    .addNode("first", firstNode)
    .addNode("model", modelNode)
    .addNode("approve", approveNode)
    .addNode("tools", toolsNode)
    .addNode("review", reviewNode)
    .addNode("settle", settleNode)
    .addNode("finalize", finalizeNode)
    // A new admission with calls to run before its first model step (`firstCalls`) starts at `first`; any other
    // starts at the model, as before.
    .addConditionalEdges(START, (state) => {
      const parsed = AgentStateDataSchema.safeParse(state);
      return parsed.success && parsed.data.firstCalls.length > 0 ? "first" : "model";
    })
    // The calls the turn is offered go through the round a model's would; none left, the model is asked.
    .addConditionalEdges("first", (state) => (pendingOf(state) > 0 ? "approve" : "model"))
    .addConditionalEdges("model", (state) => {
      const parsed = AgentStateDataSchema.safeParse(state);
      const pending = parsed.success ? parsed.data.pendingToolCalls.length : 0;
      const phase = parsed.success ? parsed.data.phase : "failed";
      if (phase === "failed") return "finalize";
      if (pending === 0) return "finalize";
      // A generation mixing `agents.wait` with another call must never
      // reach `approveNode`: if the other call also needs approval,
      // routing through `approve` first would ask an operator to
      // authorize an effect that `toolsNode`'s sole-pending-call guard
      // then unconditionally discards — a real approval wasted on a call
      // that was never going to run. Routing straight to `tools` instead
      // lets that same guard produce the corrective retry before any
      // approval is ever requested (the guard alone, without this
      // routing change, would only protect the read-only-tool case).
      if (parsed.success && pending > 1) {
        const names = parsed.data.pendingToolCalls.map((raw) => CallSchema.parse(raw).name);
        if (names.some((name) => name === AGENTS_WAIT_TOOL_ID || name === ASK_USER_TOOL_ID)) return "tools";
      }
      return "approve";
    })
    .addEdge("approve", "tools")
    .addEdge("tools", "review")
    // A first call that answers the turn by itself (`settles`) ends it, unless it did not run: then the model is asked.
    .addConditionalEdges("review", (state) => {
      const parsed = AgentStateDataSchema.safeParse(state);
      return parsed.success && parsed.data.settling !== null ? "settle" : "model";
    })
    .addConditionalEdges("settle", (state) => {
      const parsed = AgentStateDataSchema.safeParse(state);
      return parsed.success && parsed.data.phase !== "running" ? "finalize" : "model";
    })
    .addEdge("finalize", END);

  // The compiled graph type is an implementation detail of this factory.
  const compiled = graphBuilder.compile({ checkpointer: saver });
  return compiled;
}

export type CompiledWorkflowGraph = ReturnType<typeof buildWorkflowGraph>;
/** A thread's checkpointed state as `getState` answers it. */
export type WorkflowThreadState = Awaited<ReturnType<CompiledWorkflowGraph["getState"]>>;

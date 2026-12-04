import type { InvocationContext } from "@tavi/contracts";
import {
  createInMemoryApprovalRepository,
  createInMemoryCancellationRepository,
  createInMemoryEffectRepository,
  createInMemoryExecutionRepository,
  createInMemoryReceiptRepository,
  createInMemorySaver,
  createInMemoryTaskRepository,
} from "@tavi/test-support/fakes";
import { createWorkflowAdapter } from "@tavi/agent-host/workflow";

type AdapterOptions = Parameters<typeof createWorkflowAdapter>[0];

/**
 * A workflow adapter on in-memory repositories, a fixture connection and model, a fixed clock, and no rules or grants:
 * a test names its model, tools and ids, and whatever else it changes.
 */
export function inMemoryWorkflowAdapter(
  context: InvocationContext,
  options: Pick<AdapterOptions, "models" | "tools" | "newId"> & Partial<AdapterOptions>,
): ReturnType<typeof createWorkflowAdapter> {
  return createWorkflowAdapter({
    checkpointSaver: createInMemorySaver().saver,
    tasks: createInMemoryTaskRepository(),
    executions: createInMemoryExecutionRepository(),
    effects: createInMemoryEffectRepository(),
    receipts: createInMemoryReceiptRepository(),
    approvals: createInMemoryApprovalRepository(),
    cancellations: createInMemoryCancellationRepository(),
    ownerSession: "test-session",
    connectionId: "fixture",
    model: "fixture-model",
    systemPrompt: "test system prompt",
    access: { resolveWorkspace: () => ({ principalId: context.principalId }), missingPermissions: () => [] },
    toolPolicy: { rules: async () => [], sessionGrants: async () => [] },
    now: () => "2026-01-01T00:00:00.000Z",
    ...options,
  } as AdapterOptions);
}

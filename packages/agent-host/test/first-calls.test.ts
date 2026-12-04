import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ATTENDED_TASK_POLICY,
  TaviError,
  type DeclaredToolDefinition,
  type FirstCall,
  type InvocationContext,
  type ModelOutcome,
  type ModelPort,
  type ModelRequest,
  type ToolRegistryPort,
} from "@tavi/contracts";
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

/**
 * `firstCalls`: tools a turn runs before its first model step, through the round a model's call takes, so the
 * first model call already sees what they returned.
 */

const context: InvocationContext = { workspaceId: "ws1", principalId: "p1", runId: "root", caller: "test" };
const schema = z.strictObject({});
const look: DeclaredToolDefinition = {
  id: "camera.look",
  sink: "none",
  version: "1",
  description: "Look",
  effect: "read-only",
  requiredPermissions: [],
};
const other: DeclaredToolDefinition = { ...look, id: "fixture.read", description: "Read" };

interface Run {
  readonly requests: ModelRequest[];
  readonly handled: string[];
  readonly status: string;
  readonly finalText: string | undefined;
}

/**
 * One turn on an adapter whose model calls `camera.look` once when it sees no result of it, then answers; the
 * requests it was sent and the tools that ran. `offered`: the tools the turn is offered (default both).
 */
async function turn(options: {
  readonly firstCalls?: readonly FirstCall[];
  readonly offered?: readonly DeclaredToolDefinition[];
  readonly fails?: boolean;
  readonly maxSteps?: number;
  /** No words of the person's, only what a channel quoted (a photo sent with no caption). */
  readonly inboundOnly?: boolean;
}): Promise<Run> {
  const requests: ModelRequest[] = [];
  const handled: string[] = [];
  const definitions = [look, other];
  const registry: ToolRegistryPort = {
    register: () => {
      throw new Error("not used");
    },
    get: (id) => {
      const definition = definitions.find((each) => each.id === id);
      return definition === undefined
        ? undefined
        : {
            ...definition,
            inputSchema: schema,
            inputJsonSchema: z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>,
            modelName: id.replace(".", "_"),
            handler: async () => {
              handled.push(id);
              if (options.fails === true) throw new TaviError("UNAVAILABLE", "the camera did not answer within 5000 ms");
              return { note: "a picture" };
            },
          };
    },
    list: () => definitions,
    listOffered: async () => options.offered ?? definitions,
    inputSchemaOf: (id) => (definitions.some((each) => each.id === id) ? schema : undefined),
    inputJsonSchemaOf: () => z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>,
    modelNameOf: (id) => id.replace(".", "_"),
    resolveModelName: (name) => definitions.find((each) => each.id.replace(".", "_") === name)?.id,
  };
  const model: ModelPort = {
    async stream(request: ModelRequest): Promise<ModelOutcome> {
      requests.push(structuredClone(request));
      const looked = request.messages.some((message) => message.role === "tool");
      return looked
        ? { status: "completed", attemptId: request.attemptId, text: "A mug.", toolCalls: [], usage: {} }
        : {
            status: "completed",
            attemptId: request.attemptId,
            text: "",
            toolCalls: [{ id: "first-1", name: "camera.look", input: {} }],
            usage: {},
          };
    },
  };
  let counter = 0;
  const adapter = createWorkflowAdapter({
    checkpointSaver: createInMemorySaver().saver,
    models: model,
    tools: registry,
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
    // The same ids on every adapter, so two runs' requests compare byte for byte.
    newId: (prefix) => (prefix === "first" ? "first-1" : `${prefix}-${String((counter += 1))}`),
    now: () => "2026-01-01T00:00:00.000Z",
    ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
  } as Parameters<typeof createWorkflowAdapter>[0]);
  const result = await adapter.admit({
    context,
    operationKey: "op-1",
    kind: "start",
    ...(options.inboundOnly === true
      ? {
          inbound: [
            {
              text: "[Attachment dot.png]",
              heading: "Attachments",
              label: { integrity: "untrusted", sources: ["attachment"], principals: [], confidentiality: "public", refs: [] },
            },
          ],
        }
      : { prompt: "what do you see?" }),
    origin: "cli",
    executionPolicy: ATTENDED_TASK_POLICY,
    ...(options.firstCalls === undefined ? {} : { firstCalls: options.firstCalls }),
  });
  const outcome = result.outcome as { status: string; finalText?: string };
  return { requests, handled, status: outcome.status, finalText: outcome.finalText };
}

/**
 * A request's conversation as the wire carries it: no message ids (they are the checkpoint's, never sent), and
 * without the step's own facts, the newest message, which says which step it is.
 */
const conversationOf = (request: ModelRequest | undefined) => request?.messages.slice(0, -1).map(({ id: _id, ...message }) => message);

describe("firstCalls", () => {
  it("runs the look before the first model step, so the turn makes one model call", async () => {
    const run = await turn({ firstCalls: [{ tool: "camera.look", input: {} }] });
    expect(run.status).toBe("completed");
    expect(run.finalText).toBe("A mug.");
    expect(run.handled).toEqual(["camera.look"]);
    expect(run.requests).toHaveLength(1);
  });

  it("sends the model what today's second call of a two-call look is sent", async () => {
    const two = await turn({});
    const one = await turn({ firstCalls: [{ tool: "camera.look", input: {} }] });
    expect(two.requests).toHaveLength(2);
    // The messages — the person's words, the call and its result — are the same, so a cached prefix still hits;
    // only the step's facts after them differ, and truthfully: it is the turn's first model step.
    expect(conversationOf(one.requests[0])).toEqual(conversationOf(two.requests[1]));
    expect(one.requests[0]?.messages.at(-1)?.text).toContain("model step 1 of");
    expect(one.requests[0]?.tools).toEqual(two.requests[1]?.tools);
  });

  it("is not a model step: a turn allowed one model step still answers", async () => {
    const run = await turn({ firstCalls: [{ tool: "camera.look", input: {} }], maxSteps: 1 });
    expect(run.status).toBe("completed");
    expect(run.requests).toHaveLength(1);
  });

  it("runs for a message with no words of the person's, only a channel's quoted photo", async () => {
    const run = await turn({ firstCalls: [{ tool: "camera.look", input: {} }], inboundOnly: true });
    expect(run.handled).toEqual(["camera.look"]);
    expect(run.requests).toHaveLength(1);
  });

  it("runs nothing the turn is not offered, and the model is asked as before", async () => {
    const run = await turn({ firstCalls: [{ tool: "camera.look", input: {} }], offered: [other] });
    expect(run.requests[0]?.messages.some((message) => message.role === "tool")).toBe(false);
  });

  it("refuses a first call outside its list at admission: nothing runs and no model is asked", async () => {
    // A caller that slips another tool past the type, one the turn is offered.
    const run = await turn({ firstCalls: [{ tool: "fixture.read", input: {} } as unknown as FirstCall] });
    expect(run).toMatchObject({ status: "failed", handled: [], requests: [] });
  });

  it("shows a failed look to the model as the failed result it would have been, and the turn goes on", async () => {
    const run = await turn({ firstCalls: [{ tool: "camera.look", input: {} }], fails: true });
    expect(run.status).toBe("completed");
    expect(run.requests).toHaveLength(1);
    const result = run.requests[0]?.messages.find((message) => message.role === "tool");
    expect(JSON.stringify(result)).toContain("the camera did not answer");
  });
});

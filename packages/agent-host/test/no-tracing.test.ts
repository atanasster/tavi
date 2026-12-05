import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { ATTENDED_TASK_POLICY, type InvocationContext, type ModelOutcome, type ModelPort, type ModelRequest } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inMemoryWorkflowAdapter } from "./support/in-memory-adapter.js";

/**
 * Tavi never sends a run's traces anywhere: LangChain's tracing switches in the environment, with a key and an
 * endpoint, turn nothing on. The endpoint is a local stub that records any request it is sent.
 */

const SWITCHES = ["LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING_V2", "LANGSMITH_TRACING", "LANGCHAIN_TRACING"];
const SET = [
  ...SWITCHES,
  "LANGSMITH_API_KEY",
  "LANGCHAIN_API_KEY",
  "LANGSMITH_ENDPOINT",
  "LANGCHAIN_ENDPOINT",
  "LANGCHAIN_CALLBACKS_BACKGROUND",
];
const context: InvocationContext = { workspaceId: "ws1", principalId: "p1", runId: "root", caller: "test" };

let stub: Server;
const received: string[] = [];
const saved = new Map<string, string | undefined>();

beforeEach(async () => {
  received.length = 0;
  stub = createServer((request: IncomingMessage, response) => {
    received.push(`${request.method ?? ""} ${request.url ?? ""}`);
    response.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((listening) => stub.listen(0, "127.0.0.1", listening));
  const endpoint = `http://127.0.0.1:${String((stub.address() as AddressInfo).port)}`;
  for (const name of SET) saved.set(name, process.env[name]);
  for (const name of SWITCHES) process.env[name] = "true";
  for (const name of ["LANGSMITH_API_KEY", "LANGCHAIN_API_KEY"]) process.env[name] = "lsv2_test_key";
  for (const name of ["LANGSMITH_ENDPOINT", "LANGCHAIN_ENDPOINT"]) process.env[name] = endpoint;
  // A tracer's upload then ends before the run does, so any request is in by the time `admit` answers.
  process.env["LANGCHAIN_CALLBACKS_BACKGROUND"] = "false";
});

afterEach(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await new Promise<void>((closed) => stub.close(() => closed()));
});

describe("tracing", () => {
  it("sends nothing to a tracing endpoint, whatever the environment switches on", async () => {
    const model: ModelPort = {
      async stream(request: ModelRequest): Promise<ModelOutcome> {
        return { status: "completed", attemptId: request.attemptId, text: "Hello.", toolCalls: [], usage: {} };
      },
    };
    let counter = 0;
    const adapter = inMemoryWorkflowAdapter(context, {
      models: model,
      tools: {
        register: () => {
          throw new Error("not used");
        },
        get: () => undefined,
        list: () => [],
        listOffered: async () => [],
        inputSchemaOf: () => undefined,
        inputJsonSchemaOf: () => undefined,
        modelNameOf: (id) => id,
        resolveModelName: () => undefined,
      },
      newId: (prefix) => `${prefix}-${String((counter += 1))}`,
    });
    const result = await adapter.admit({
      context,
      operationKey: "op-1",
      kind: "start",
      prompt: "hello",
      origin: "cli",
      executionPolicy: ATTENDED_TASK_POLICY,
    });
    expect((result.outcome as { status: string }).status).toBe("completed");
    expect(received).toEqual([]);
    for (const name of SWITCHES) expect(process.env[name], name).toBeUndefined();
  });
});

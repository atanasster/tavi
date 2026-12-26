import { describe, expect, it } from "vitest";
import { z } from "zod";

import { type DeclaredToolDefinition, type InvocationContext, TaviError, type ToolHandler, type ToolRegistryPort } from "@tavi/contracts";
import { createInMemoryEffectRepository } from "@tavi/test-support/fakes";
import { dispatchTool } from "@tavi/agent-host/workflow";

const context: InvocationContext = { workspaceId: "ws1", principalId: "p1", runId: "root", caller: "test" };
const access = { resolveWorkspace: () => ({ principalId: context.principalId }), missingPermissions: () => [] };
const tool: DeclaredToolDefinition = {
  id: "devices.call",
  sink: "message",
  version: "1",
  description: "Do",
  effect: "read-only",
  requiredPermissions: [],
};

function dispatcher(handler: ToolHandler) {
  const effects = createInMemoryEffectRepository();
  const schema = z.looseObject({});
  const registry = {
    get: (id: string) =>
      id === tool.id ? { ...tool, inputSchema: schema, inputJsonSchema: {}, modelName: "devices_call", handler } : undefined,
    inputSchemaOf: () => schema,
    list: () => [tool],
  } as unknown as ToolRegistryPort;
  const run = async (recorded: true | undefined, text = "Dinner") =>
    await dispatchTool(
      registry,
      access,
      effects,
      { id: "c1", name: tool.id, input: { text } },
      context,
      { taskId: "task-1", admissionId: "admission-1", steps: 1, redact: false, recorded },
      undefined,
      undefined,
    );
  return { effects, run };
}

describe("a call that a person let before", () => {
  it("is done once, however often its turn is taken up again", async () => {
    const told: unknown[] = [];
    const { effects, run } = dispatcher(async ({ effectKey, recorded }) => {
      told.push([typeof effectKey, recorded]);
      return { outcome: "done" };
    });
    expect((await run(true)).output).toEqual({ outcome: "done" });
    expect((await run(true)).output).toEqual({ replayed: true, state: "accepted", receipt: { outcome: "done" } });
    expect(told).toEqual([["string", true]]);
    expect((await effects.listForTask("task-1")).map(({ state }) => state)).toEqual(["accepted"]);
  });

  it("is not done again when nobody can say what came of it", async () => {
    let began = 0;
    const { run } = dispatcher(async () => {
      began += 1;
      // The owner stopped here: nothing was written after.
      return await new Promise<never>(() => {});
    });
    void run(true);
    while (began === 0) await new Promise((resolve) => setImmediate(resolve));
    expect(await run(true)).toMatchObject({ isError: true, output: { error: "EFFECT_UNCERTAIN", state: "pending" } });
    expect(began).toBe(1);
  });

  it("is another call when it says another thing, though the model gave both one id", async () => {
    const said: unknown[] = [];
    const { effects, run } = dispatcher(async ({ input }) => {
      said.push(input);
      return { outcome: "done" };
    });
    for (const text of ["Dinner", "Lunch", "Dinner"]) await run(true, text);
    expect(said).toEqual([{ text: "Dinner" }, { text: "Lunch" }]);
    expect(await effects.listForTask("task-1")).toHaveLength(2);
  });

  it("says again why it was refused", async () => {
    const { run } = dispatcher(async () => {
      throw new TaviError("NOT_AUTHORIZED", "this chat may not use hall any more", { details: { refused: true } });
    });
    await run(true);
    expect((await run(true)).output).toMatchObject({ replayed: true, state: "rejected", detail: "this chat may not use hall any more" });
  });

  it("is no matter of the ledger's where it only reads", async () => {
    const { effects, run } = dispatcher(async () => ({ seen: 1 }));
    await run(undefined);
    expect((await run(undefined)).output).toEqual({ seen: 1 });
    expect(await effects.listForTask("task-1")).toEqual([]);
  });
});

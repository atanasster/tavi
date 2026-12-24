import { TaviError, type ModelOutcome, type ModelPort, type ModelRequest, type WorkflowResumeDecision } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { REAL_DEVICE_TIME } from "../../../src/features/device/device-time.js";
import { homeIdleFold } from "../../../src/features/device/idle-fold.js";
import { composeTaviRuntime } from "../../../src/runtime/composition.js";
import type { TaviRuntime } from "../../../src/runtime/types.js";
import { homeIdleFoldDependencies } from "../../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../../support/serve-fixture.js";

/** Home's idle fold as a device's owner runs it: its composed workflow over its own checkpoint store, a clock moved on by hand. */

const MINUTE = 60_000;
/** `voice.sessionIdleMs` unless set. */
const IDLE = 10 * MINUTE;
const context = { workspaceId: "default", principalId: "operator", caller: "test" };

const directories = temporaryDirectories({ prefix: "tavi-idle-fold-" });
const open: TaviRuntime[] = [];
afterEach(async () => {
  for (const runtime of open.splice(0)) await runtime.close();
  directories.cleanup();
});

/** An owner on a device, whose model answers "lamp" with a call that asks, "wait" once `release` is called or it is stopped. */
async function device() {
  const requests: ModelRequest[] = [];
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model: ModelPort = {
    async stream(request, options): Promise<ModelOutcome> {
      requests.push(request);
      const said = JSON.stringify(request.messages.findLast((message) => message.role === "user"));
      const answer = { attemptId: request.attemptId, text: "All is well.", toolCalls: [], usage: {} };
      if (said.includes("wait")) {
        const stopped = new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve(), { once: true }));
        await Promise.race([released, stopped]);
        if (options.signal.aborted)
          return { ...answer, status: "aborted", error: { code: "aborted", message: "Generation was aborted", retryable: false } };
      }
      const asked = request.messages.at(-1)?.role !== "tool" && said.includes("lamp");
      if (!asked) return { ...answer, status: "completed" };
      return {
        ...answer,
        status: "completed",
        toolCalls: [{ id: `call-${String(requests.length)}`, name: "house.lamp", input: { room: "hall" } }],
      };
    },
  };
  const runtime = await composeTaviRuntime(
    fixtureRuntimeOptions(directories.create(), { deviceProfile: true, approvalRequiredFor: ["mutating"] }),
    { modelOverride: model },
  );
  open.push(runtime);
  runtime.tools.register({
    id: "house.lamp",
    version: "1.0.0",
    description: "Switch the lamp",
    effect: "mutating",
    sink: "none",
    requiredPermissions: ["tools.invoke"],
    inputSchema: z.object({ room: z.string() }),
    handler: async () => ({ done: true }),
  });
  const { workspaceSettings } = runtime.store.asPort().repositories;
  await workspaceSettings.set({
    workspaceId: context.workspaceId,
    settings: { voiceCore: ["house.lamp"] },
    expectedRevision: (await workspaceSettings.get(context.workspaceId)).revision,
    actor: "operator",
    now: new Date().toISOString(),
  });
  const { workflow } = runtime;
  if (workflow?.openHome === undefined) throw new TaviError("INTERNAL", "the owner has no Home");
  const home = await workflow.openHome(context);
  let turns = 0;
  const admit = async (rest: { readonly prompt: string } | { readonly resume: WorkflowResumeDecision }) =>
    (
      await workflow.admit({
        context: { ...context, runId: home },
        taskId: home,
        operationKey: `turn-${String(++turns)}`,
        kind: "prompt" in rest ? "reply" : "approval",
        ...rest,
      })
    ).outcome;

  const deps = homeIdleFoldDependencies(runtime, context.workspaceId);
  if (deps === undefined) throw new TaviError("INTERNAL", "the owner folds nothing while idle");
  // Checkpoints are stamped with the real time: moved on by hand to be quiet, and back before Home is written again.
  const clock = { movedMs: 0 };
  /** What each fold asked for came to. */
  const folds: boolean[] = [];
  const look = homeIdleFold(
    {
      ...deps,
      prepare: async (input) => {
        const ready = await deps.prepare(input);
        folds.push(ready);
        return ready;
      },
      now: () => deps.now() + clock.movedMs,
      time: { ...REAL_DEVICE_TIME, monotonicMs: () => performance.now() + clock.movedMs },
      onDiagnostic: (message, fields) => {
        throw new Error(`${message}: ${JSON.stringify(fields)}`);
      },
    },
    new AbortController().signal,
  );
  return {
    clock,
    folds,
    look,
    release,
    requests,
    say: async (prompt: string) => await admit({ prompt }),
    decide: async (approved: boolean) => await admit({ resume: { approved } }),
    running: () => runtime.abortRegistry.has(home),
    stop: () => runtime.abortRegistry.abort(home, { bargeIn: true }),
  };
}

describe("Home's idle fold on a device's owner", () => {
  it("folds Home once in each quiet spell, and the next turn starts short", async () => {
    const { clock, folds, look, requests, say } = await device();
    // No turn yet: nothing to fold.
    clock.movedMs += IDLE;
    await look();
    clock.movedMs = 0;
    expect((await say("Tell me about lighthouses")).status).toBe("completed");
    await look();
    clock.movedMs += IDLE - MINUTE;
    await look();
    expect(folds).toEqual([]);
    clock.movedMs += MINUTE;
    await look();
    expect(folds).toEqual([true]);
    clock.movedMs += 6 * IDLE;
    await look();
    expect(folds).toEqual([true]);

    clock.movedMs = 0;
    await say("Something new");
    const users = (requests.at(-1)?.messages ?? []).filter((message) => message.role === "user");
    expect(users.map((message) => message.text)).toEqual(["Something new"]);
    expect(JSON.stringify(users)).toContain("[compaction:epoch]");
    // Written again: another spell, another fold.
    await look();
    clock.movedMs += IDLE;
    await look();
    await look();
    expect(folds).toEqual([true, true]);
  });

  it("folds nothing while a turn waits for an approval, and once it is decided and Home quiet again", async () => {
    const { clock, decide, folds, look, say } = await device();
    expect((await say("Switch the lamp on")).status).toBe("waiting");
    await look();
    clock.movedMs += IDLE;
    await look();
    clock.movedMs += IDLE;
    await look();
    // Asked for once, and refused: the turn is not over.
    expect(folds).toEqual([false]);
    clock.movedMs = 0;
    expect((await decide(true)).status).toBe("completed");
    folds.length = 0;
    await look();
    expect(folds).toEqual([]);
    clock.movedMs += IDLE;
    await look();
    expect(folds).toEqual([true]);
  });

  it("folds nothing while a turn runs, however long, and counts the quiet from its end", async () => {
    const { clock, folds, look, running, say, stop } = await device();
    await say("Tell me about lighthouses");
    const turn = say("Now wait for me");
    await waitFor(running);
    await look();
    clock.movedMs += 2 * IDLE;
    await look();
    expect(folds).toEqual([]);
    // Cut off, it writes nothing as it ends, and its last write is from when it began: the quiet begins now all the same.
    stop();
    await turn;
    await look();
    expect(folds).toEqual([]);
    clock.movedMs += IDLE;
    await look();
    expect(folds).toEqual([true]);
  });
});

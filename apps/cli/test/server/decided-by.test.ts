import { approvalRowId, pendingRoundOf, type ModelOutcome, type ModelPort } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureSandbox } from "@tavi/test-support/sandbox";
import { afterEach, describe, expect, it } from "vitest";

import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { householdOf, SAM, withSam } from "../support/household.js";

const directories = temporaryDirectories({ prefix: "tavi-decided-by-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** Asks once for `tool` in each chat, then answers. */
const askingFor = (tool: string): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    const asked = request.messages.some((message) => (message.toolResults?.length ?? 0) > 0);
    return {
      status: "completed",
      attemptId: request.attemptId,
      text: asked ? "done" : "",
      toolCalls: asked ? [] : [{ id: "call-a", name: tool, input: {} }],
      ...(asked ? {} : { finishReason: "tool-calls" as const }),
      usage: {},
    };
  },
});

async function household(tool: string) {
  const home = await householdOf(directories.create(), running, {
    prepare: withSam,
    runtime: { defaultConnectionId: "fixture-conn", approvalRequiredFor: ["mutating"], devFixtureTools: true, scheduleSweepEnabled: false },
    overrides: {
      modelOverride: askingFor(tool),
      sandboxOverride: createFixtureSandbox({ mode: "echo" }),
      browserOverride: createFixtureBrowser(),
    },
  });
  const { runtime } = home.owner.handle;
  const { repositories } = runtime.store.asPort();
  /** A chat of `principalId`'s, waiting for a person. */
  const waiting = async (operationKey: string, principalId = "operator"): Promise<string> => {
    const context = { workspaceId: "default", principalId, runId: "pending-admission", caller: "test" };
    const started = await runtime.workflow?.admit({ context, operationKey, kind: "start", prompt: "go" });
    expect(started?.outcome.status).toBe("waiting");
    return started?.taskId ?? "";
  };
  return { ...home, sam: (await home.join("Sam")).caller, repositories, waiting };
}

/** What a page might say, to pass for somebody else or for nobody. */
const SAID = "auto:operator";

describe("who decided", () => {
  it("is the person on the page for an approval, whatever the page says, and whoever the terminal names", async () => {
    const { terminal, bridge, sam, repositories, waiting } = await household("browser.create_session");
    const round = (taskId: string, decidedBy: string) => ({
      taskId,
      workspaceId: "default",
      expectedSteps: 1,
      verdict: "approve",
      decidedBy,
    });
    // Written by the turn the decision resumes, just after the answer.
    const decider = async (taskId: string) => {
      const approval = async () => await repositories.approvals.get(approvalRowId(taskId, "call-a", 1));
      await waitFor(async () => (await approval())?.state === "granted");
      return (await approval())?.decidedBy;
    };
    const [linked, signedIn, listed, atTerminal] = [
      await waiting("a"),
      await waiting("b", SAM),
      await waiting("c", SAM),
      await waiting("d"),
    ];
    expect(await bridge.ask("approve", round(linked, SAID))).toMatchObject({ ok: true });
    expect(await bridge.ask("approve", round(signedIn, SAID), sam)).toMatchObject({ ok: true });
    expect(await bridge.ask("approvals", { action: "approve", taskId: listed, scope: "once", decidedBy: SAID }, sam)).toMatchObject({
      ok: true,
    });
    expect(await terminal.ask("approve", round(atTerminal, "alice"))).toMatchObject({ ok: true });
    expect([await decider(linked), await decider(signedIn), await decider(listed), await decider(atTerminal)]).toEqual([
      "operator",
      SAM,
      SAM,
      "alice",
    ]);
  });

  it("is the person on the page for a review, a cancellation and a recovery too", async () => {
    const { terminal, bridge, sam, repositories, waiting } = await household("fixture.capture");
    const reviewed = async (key: string, ask: (payload: unknown) => ReturnType<typeof bridge.ask>, reviewedBy: string, whose?: string) => {
      const taskId = await waiting(key, whose);
      const round = pendingRoundOf(await repositories.tasks.listAdmissions(taskId));
      const decisions = (round?.kind === "review" ? round.artifactIds : []).map((artifactId) => ({ artifactId, approved: true }));
      const answer = await ask({ taskId, workspaceId: "default", decisions, reviewedBy });
      expect(answer).toMatchObject({ ok: true });
      return (answer.result as { records: { reviewedBy?: string }[] }).records[0]?.reviewedBy;
    };
    expect(await reviewed("a", async (payload) => await bridge.ask("review", payload), SAID)).toBe("operator");
    expect(await reviewed("b", async (payload) => await bridge.ask("review", payload, sam), SAID, SAM)).toBe(SAM);
    expect(await reviewed("c", async (payload) => await terminal.ask("review", payload), "alice")).toBe("alice");

    const cancelled = async (key: string, ask: (payload: unknown) => ReturnType<typeof bridge.ask>, operator: string, whose?: string) => {
      const taskId = await waiting(key, whose);
      expect(await ask({ taskId, reason: "done with it", operator })).toMatchObject({ ok: true });
      return (await repositories.cancellations.get(taskId))?.requestedBy;
    };
    expect(await cancelled("d", async (payload) => await bridge.ask("cancel", payload), SAID)).toBe("operator");
    expect(await cancelled("e", async (payload) => await bridge.ask("cancel", payload, sam), SAID, SAM)).toBe(SAM);
    expect(await cancelled("f", async (payload) => await terminal.ask("cancel", payload), "alice")).toBe("alice");

    const recovered = async (key: string, ask: (payload: unknown) => ReturnType<typeof bridge.ask>, operator: string, whose?: string) => {
      const taskId = await waiting(key, whose);
      const admissionId = (await repositories.tasks.listAdmissions(taskId))[0]?.admissionId ?? "";
      const { generation } = await repositories.executions.acquire({
        taskId,
        ownerSession: "session-that-died",
        admissionId,
        leaseMs: 1_000,
        now: { fixed: "2026-01-01T00:00:00.000Z" },
      });
      const answer = await ask({ taskId, generation, reason: "it is gone", operator });
      expect(answer, answer.error?.message).toMatchObject({ ok: true });
      return (answer.result as { terminatedBy: string }).terminatedBy;
    };
    expect(await recovered("g", async (payload) => await bridge.ask("recover", payload), SAID)).toBe("operator");
    expect(await recovered("h", async (payload) => await bridge.ask("recover", payload, sam), SAID, SAM)).toBe(SAM);
    expect(await recovered("i", async (payload) => await terminal.ask("recover", payload), "alice")).toBe("alice");
  });
});

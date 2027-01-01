import { ATTENDED_TASK_POLICY, type IpcCaller, type ModelOutcome, type ModelPort } from "@tavi/contracts";
import { createFixtureSandbox } from "@tavi/test-support/sandbox";
import { expect } from "vitest";

import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { householdOf, SAM, withSam } from "./household.js";

/** The tools a turn's own words ask for before what its chat was begun with. */
const ASKED_NOW = [
  ["question", "operator.ask_user", { question: "Rome or Paris?" }],
  ["delegate", "agents.spawn", { agentDefinitionId: "worker", input: "browse for it", operationKey: "worker-1", background: true }],
] as const;

/** Asks for the tool its chat's prompt names, once, and says what came of it. Each call waits while `gate` is closed. */
const asksForItsPrompt = (told: string[], gate: { open: Promise<unknown> }): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    told.push(JSON.stringify(request));
    await gate.open;
    const said = JSON.stringify(request.messages);
    const { attemptId } = request;
    const asked = request.messages.findLastIndex((message) => message.role === "user" && message.id.startsWith("input-"));
    const result = request.messages.slice(asked + 1).findLast((message) => message.role === "tool");
    if (result !== undefined)
      return { status: "completed", attemptId, text: JSON.stringify(result), toolCalls: [], finishReason: "stop", usage: {} };
    const now = ASKED_NOW.find(([word]) => request.messages[asked]?.text.includes(word));
    if (now !== undefined)
      return {
        status: "completed",
        attemptId,
        text: "",
        toolCalls: [{ id: "call-a", name: now[1], input: now[2] }],
        finishReason: "tool-calls",
        usage: {},
      };
    const tool = said.includes("capture") ? "fixture.capture" : said.includes("countertop") ? "display.show" : "browser.create_session";
    return {
      status: "completed",
      attemptId,
      text: "",
      toolCalls: [{ id: "call-a", name: tool, input: {} }],
      finishReason: "tool-calls",
      usage: {},
    };
  },
});

/** The requests whose chat is all they name. */
const namesNoWorkspace = (command: string, payload: Record<string, unknown>): boolean =>
  ["abort", "cancel", "subscribe", "unsubscribe", "people", "hub", "hardware", "things", "catalogue"].includes(command) ||
  (command === "browser-live" && payload["action"] !== "watch") ||
  (command === "tasks" && payload["action"] === undefined);

/** A word in everything each person's chats and records say, and in nothing else's. */
export const WORDS = { operator: "quillfeather", [SAM]: "marzipan" } as const;

/** Two people's chats, each waiting for an approval, one for a review, with a browser session open in each. */
export async function twoPeople(
  directory: string,
  running: (() => unknown)[],
  runtimeOptions: { readonly fsRoots?: readonly string[] } = {},
) {
  const told: string[] = [];
  const gate: { open: Promise<unknown> } = { open: Promise.resolve() };
  const household = await householdOf(directory, running, {
    prepare: withSam,
    runtime: {
      defaultConnectionId: "fixture-conn",
      approvalRequiredFor: ["mutating"],
      devFixtureTools: true,
      scheduleSweepEnabled: false,
      // The video tools are offered where FFmpeg is found: a file every host has stands in for it, and none of these tests runs it.
      video: { ffmpeg: process.execPath, ffprobe: process.execPath },
      ...runtimeOptions,
    },
    overrides: {
      modelOverride: asksForItsPrompt(told, gate),
      sandboxOverride: createFixtureSandbox({ mode: "echo" }),
      browserOverride: createFixtureBrowser(),
    },
  });
  const { bridge, terminal } = household;
  const [admin, member] = [await household.signIn("Laptop"), await household.join("Sam")];
  const { runtime } = household.owner.handle;
  const { repositories } = runtime.store.asPort();
  const said = async (principalId: string, prompt: string) => {
    const context = { workspaceId: "default", principalId, runId: "pending-admission", caller: "test" };
    const started = await runtime.workflow?.admit({
      context,
      operationKey: `${principalId}-${prompt}`,
      kind: "start",
      prompt,
      origin: "web",
      executionPolicy: ATTENDED_TASK_POLICY,
    });
    // As a run records it: a page replies into its chat by this name.
    if (started !== undefined)
      await repositories.messagingConversations.record({
        connectionId: runtime.localMessaging.connectionFor("default") ?? "",
        externalConversationId: `${principalId}-${prompt}`,
        taskId: started.taskId,
        createdAt: new Date().toISOString(),
      });
    return { taskId: started?.taskId ?? "", outcome: started?.outcome };
  };
  const chat = async (principalId: string, prompt: string): Promise<string> => {
    const { taskId, outcome } = await said(principalId, prompt);
    expect(outcome?.status).toBe("waiting");
    return taskId;
  };
  const seeded = async (principalId: keyof typeof WORDS) => {
    const approving = await chat(principalId, `browse ${WORDS[principalId]}`);
    const reviewing = await chat(principalId, `capture ${WORDS[principalId]}`);
    // Opened as the chat's own call opens one, so it is known whose it is.
    const { sessionId } = (await runtime.tools.get("browser.create_session")?.handler({
      input: {},
      context: { workspaceId: "default", principalId, runId: approving, caller: "test" },
      signal: new AbortController().signal,
    })) as { readonly sessionId: string };
    await repositories.browserHistory.open({
      sessionId,
      workspaceId: "default",
      taskId: approving,
      openedAt: "2026-05-01T10:00:00.000Z",
    });
    const conversationId = `conversation-${principalId}`;
    await repositories.messagingConversations.record({
      connectionId: runtime.localMessaging.connectionFor("default") ?? "",
      externalConversationId: conversationId,
      taskId: approving,
      createdAt: "2026-05-01T10:00:00.000Z",
    });
    const noticeId = `notice-${principalId}`;
    await repositories.transcripts.postNotice({
      noticeId,
      taskId: approving,
      kind: "run-result",
      sourceKey: noticeId,
      sourceTaskId: reviewing,
      title: "Done",
      summary: "Completed",
      createdAt: "2026-05-01T10:00:00.000Z",
    });
    const grantId = `grant-${principalId}`;
    await repositories.toolPolicy.addSessionGrant({
      grantId,
      taskId: approving,
      workspaceId: "default",
      toolId: "browser.create_session",
      approvalId: `approval-${principalId}`,
      createdBy: principalId,
      createdAt: new Date().toISOString(),
    });
    const ruleId = `rule-${principalId}`;
    await repositories.toolPolicy.putRule({
      ruleId,
      workspaceId: "default",
      principalId,
      toolPattern: "sandbox.run",
      argMatcher: "ls",
      decision: "allow",
      source: "operator",
      createdBy: principalId,
      createdVia: "bridge",
      createdAt: "2026-05-01T10:00:00.000Z",
      fromApproval: true,
    });
    const waitId = `wait-${principalId}`;
    await repositories.agentWaits.prepare({
      waitId,
      taskId: reviewing,
      deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
      connect: { appName: "Mail", accountId: "mail", reason: "expired", health: "needs-sign-in" },
    });
    await repositories.agentWaits.activate(waitId);
    const { rows } = await runtime.store.listArtifacts({ workspaceId: "default", taskId: reviewing, limit: 10 });
    return { approving, reviewing, sessionId, conversationId, noticeId, grantId, ruleId, waitId, artifactId: rows[0]?.artifactId ?? "" };
  };
  const theirs = await seeded("operator");
  const mine = await seeded(SAM);
  const asking = (caller?: IpcCaller, from = bridge) => ({
    ask: async (command: string, payload: Record<string, unknown>) =>
      await from.ask(command, namesNoWorkspace(command, payload) ? payload : { workspaceId: "default", ...payload }, caller),
  });
  return {
    runtime,
    repositories,
    /** Every request a model was sent, as text, oldest first. */
    told,
    /** Holds every call to a model from now on, until what it answers is called. */
    holdModel: (): (() => void) => {
      let release = (): void => undefined;
      gate.open = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    /** Says something in a new chat of a person's, and how its turn ended. */
    said,
    theirs,
    mine,
    admin: asking(admin.caller),
    sam: asking(member.caller),
    link: asking(),
    host: asking(undefined, terminal),
  };
}

export type Chats = Awaited<ReturnType<typeof twoPeople>>["theirs"];

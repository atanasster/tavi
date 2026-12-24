import type { IpcCaller, ModelOutcome, ModelPort } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { createFixtureSandbox } from "@tavi/test-support/sandbox";
import { afterEach, describe, expect, it } from "vitest";

import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { householdOf, SAM, withSam } from "../support/household.js";

const directories = temporaryDirectories({ prefix: "tavi-chat-access-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** Asks for the tool its chat's prompt names, once. */
const asksForItsPrompt: ModelPort = {
  stream: async (request): Promise<ModelOutcome> => {
    const said = JSON.stringify(request.messages);
    const tool = said.includes("capture") ? "fixture.capture" : "browser.create_session";
    return {
      status: "completed",
      attemptId: request.attemptId,
      text: "",
      toolCalls: [{ id: "call-a", name: tool, input: {} }],
      finishReason: "tool-calls",
      usage: {},
    };
  },
};

/** The requests whose chat is all they name. */
const namesNoWorkspace = (command: string, payload: Record<string, unknown>): boolean =>
  ["abort", "cancel", "subscribe"].includes(command) || (command === "tasks" && payload["action"] === undefined);

/** Two people's chats, each waiting for an approval, one for a review, with a browser session open in each. */
async function home() {
  const household = await householdOf(directories.create(), running, {
    prepare: withSam,
    runtime: { defaultConnectionId: "fixture-conn", approvalRequiredFor: ["mutating"], devFixtureTools: true, scheduleSweepEnabled: false },
    overrides: {
      modelOverride: asksForItsPrompt,
      sandboxOverride: createFixtureSandbox({ mode: "echo" }),
      browserOverride: createFixtureBrowser(),
    },
  });
  const { bridge, terminal } = household;
  const [admin, member] = [await household.signIn("Laptop"), await household.join("Sam")];
  const { runtime } = household.owner.handle;
  const { repositories } = runtime.store.asPort();
  const chat = async (principalId: string, prompt: string): Promise<string> => {
    const context = { workspaceId: "default", principalId, runId: "pending-admission", caller: "test" };
    const started = await runtime.workflow?.admit({ context, operationKey: `${principalId}-${prompt}`, kind: "start", prompt });
    expect(started?.outcome.status).toBe("waiting");
    return started?.taskId ?? "";
  };
  const seeded = async (principalId: string) => {
    const approving = await chat(principalId, "browse");
    const reviewing = await chat(principalId, "capture");
    const sessionId = `session-${principalId}`;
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
    const waitId = `wait-${principalId}`;
    await repositories.agentWaits.prepare({
      waitId,
      taskId: reviewing,
      deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
      connect: { appName: "Mail", accountId: "mail", reason: "expired", health: "needs-sign-in" },
    });
    await repositories.agentWaits.activate(waitId);
    const { rows } = await runtime.store.listArtifacts({ workspaceId: "default", taskId: reviewing, limit: 10 });
    return { approving, reviewing, sessionId, conversationId, noticeId, grantId, waitId, artifactId: rows[0]?.artifactId ?? "" };
  };
  const theirs = await seeded("operator");
  const mine = await seeded(SAM);
  const asking = (caller?: IpcCaller, from = bridge) => ({
    ask: async (command: string, payload: Record<string, unknown>) =>
      await from.ask(command, namesNoWorkspace(command, payload) ? payload : { workspaceId: "default", ...payload }, caller),
  });
  return {
    repositories,
    theirs,
    mine,
    admin: asking(admin.caller),
    sam: asking(member.caller),
    link: asking(),
    host: asking(undefined, terminal),
  };
}

type Chats = Awaited<ReturnType<typeof home>>["theirs"];

/** A request for each thing of somebody's chats that a page can name. */
const naming = (chats: Chats): readonly (readonly [string, Record<string, unknown>])[] => {
  const { approving, reviewing, sessionId, conversationId, noticeId, artifactId, grantId, waitId } = chats;
  const each = (command: string, actions: readonly string[], more: Record<string, unknown> = {}) =>
    actions.map((action) => [command, { action, taskId: approving, ...more }] as const);
  const run = { approval: "client", prompt: "hi", principal: "operator" };
  return [
    ["tasks", { taskId: approving }],
    ...each("tasks", ["prompts", "transcript", "notices", "label", "stop-handoff"]),
    ["tasks", { action: "list", parentChatId: approving }],
    ["run", { ...run, operationKey: "side", parentChatId: approving }],
    ["run", { ...run, operationKey: "file", attachments: [artifactId] }],
    ["reply", { taskId: approving, text: "hi", clientMessageId: "reply-1" }],
    ["reply", { conversationId, text: "hi", clientMessageId: "reply-2" }],
    ["subscribe", { taskId: approving }],
    ["abort", { taskId: approving }],
    ["cancel", { taskId: approving, reason: "no", operator: "x" }],
    ["approve", { taskId: approving, expectedSteps: 1, verdict: "approve" }],
    ["approvals", { action: "approve", taskId: approving, scope: "once" }],
    ["approvals", { action: "reject", approvalId: `${approving}:1:call-a` }],
    ...each("approvals", ["list", "show", "history", "needs"]),
    ["approvals", { action: "needs", rootTaskId: approving }],
    ...each("approvals", ["answer"], { answer: "yes" }),
    ["review", { taskId: reviewing, decisions: [{ artifactId, approved: true }] }],
    ["artifacts", { taskId: reviewing }],
    ["artifacts", { artifactIds: [artifactId] }],
    ["artifacts", { action: "read", artifactId }],
    ...each("chat-context", ["get", "history", "export", "compact"]),
    ...each("chat-context", ["set"], { text: "Mine now", expectedRevision: 0 }),
    ...each("chat-context", ["reset"], { expectedRevision: 0 }),
    ...each("chat-context", ["rename"], { title: "Mine now" }),
    ...each("chat-context", ["forget"], { epoch: 1 }),
    ...each("chat-context", ["rewind"], { seq: 1, prompt: "browse" }),
    ...each("chat-context", ["memory"], { mode: "off" }),
    ...each("folder", ["show", "files", "reset"]),
    ...each("browser", ["list"]),
    ["browser", { action: "visits", sessionId }],
    ["browser", { action: "close", sessionId }],
    ...each("browser-live", ["watch"]),
    ...each("plugin-commands", ["run"], { name: "heartbeat", args: "" }),
    ...each("permissions", ["grants"]),
    ["permissions", { action: "revoke", grantId }],
    ["apps", { action: "decline-connect", waitId }],
    ...each("agents", ["list", "tree"]),
    ...each("models", ["chat"]),
    ...each("system-prompt", ["preview"]),
    ["memory", { action: "list", usedInTaskId: approving }],
    ["memory", { action: "list", usedInTurn: { taskId: approving, seq: 1 } }],
    ["memory", { action: "list", scopes: [`chat:${approving}`] }],
    ["memory", { action: "why", taskId: approving }],
    ["memory", { action: "remember", kind: "fact", scope: `chat:${approving}`, body: "Planted" }],
    ["memory", { action: "remember", kind: "fact", scope: "personal", originTaskId: approving, body: "Planted" }],
    ["memory", { action: "move", recordId: "none", to: `chat:${approving}` }],
    ["memory", { action: "card", noticeId }],
    ["memory", { action: "card-all", noticeId, decision: "keep" }],
    ["reminders", { action: "list", originTaskId: approving }],
  ];
};

/** `value` with everything it names of `chats` named as something that does not exist. */
const absentIn = (value: unknown, chats: Chats): unknown =>
  JSON.parse(Object.entries(chats).reduce((text, [what, id]) => text.replaceAll(id, `none-${what}`), JSON.stringify(value)));

describe("a chat, and what is in it", () => {
  it("is not found by another person, on every command that can name one", async () => {
    const { theirs, mine, admin, sam } = await home();
    const answered: string[] = [];
    for (const [asker, chats] of [
      [sam, theirs],
      [admin, mine],
    ] as const)
      for (const [command, payload] of naming(chats)) {
        const answer = await asker.ask(command, payload);
        if (answer.ok || answer.error?.code !== "NOT_FOUND")
          answered.push(`${command} ${JSON.stringify(payload)}: ${JSON.stringify(answer).slice(0, 300)}`);
      }
    expect(answered).toEqual([]);
  });

  it("is there for its own person, on the host's page and to a terminal", async () => {
    const { theirs, mine, sam, link, host } = await home();
    for (const [asker, { approving, reviewing, sessionId, artifactId }] of [
      [sam, mine],
      [link, theirs],
    ] as const)
      for (const [command, payload] of [
        ["tasks", { taskId: approving }],
        ["tasks", { action: "transcript", taskId: approving }],
        ["approvals", { action: "show", taskId: approving }],
        ["artifacts", { taskId: reviewing, artifactIds: [artifactId] }],
        ["chat-context", { action: "get", taskId: approving }],
        ["folder", { action: "show", taskId: approving }],
        ["browser", { action: "visits", sessionId }],
        ["subscribe", { taskId: approving }],
      ] as const)
        expect(await asker.ask(command, payload), command).toMatchObject({ ok: true });
    expect(await host.ask("tasks", { taskId: mine.approving })).toMatchObject({ ok: true });
    // Every workspace's newest chats at once are for the host alone.
    expect(await sam.ask("tasks", {})).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await host.ask("tasks", {})).toMatchObject({ ok: true });
  });

  it("answers for a chat that is somebody else's as for one that is not there at all", async () => {
    const { theirs, sam } = await home();
    for (const [command, payload] of naming(theirs)) {
      const [taken, missing] = [
        await sam.ask(command, payload),
        await sam.ask(command, absentIn(payload, theirs) as Record<string, unknown>),
      ];
      expect(absentIn(taken.error, theirs), JSON.stringify(payload)).toEqual(missing.error);
    }
  });

  it("is listed for its own person alone, and for the host's terminal beside everybody's", async () => {
    const { theirs, mine, admin, sam, link, host } = await home();
    const listing: readonly (readonly [string, Record<string, unknown>])[] = [
      ["tasks", { action: "list" }],
      ["tasks", { action: "list", principalId: "operator" }],
      ["tasks", { action: "list", needs: ["approval", "review"] }],
      ["approvals", { action: "list" }],
      ["approvals", { action: "needs" }],
      ["approvals", { action: "history" }],
      ["artifacts", { includeDecided: true }],
      ["browser", { action: "list" }],
      ["permissions", { action: "grants" }],
    ];
    const ids = (chats: Chats) => Object.values(chats);
    const holds = (answer: unknown, chats: Chats) => ids(chats).some((id) => JSON.stringify(answer).includes(id));
    for (const [command, payload] of listing) {
      const said = `${command} ${JSON.stringify(payload)}`;
      const [ofSam, ofAdmin, ofLink, ofHost] = [
        await sam.ask(command, payload),
        await admin.ask(command, payload),
        await link.ask(command, payload),
        await host.ask(command, payload),
      ];
      for (const answer of [ofSam, ofAdmin, ofLink, ofHost]) expect(answer, said).toMatchObject({ ok: true });
      expect(holds(ofSam, theirs), said).toBe(false);
      expect(holds(ofAdmin, mine), said).toBe(false);
      expect(holds(ofLink, mine), said).toBe(false);
      // Nothing is decided yet, so the history is empty for everyone.
      if (payload["action"] === "history") continue;
      expect(holds(ofSam, mine), said).toBe(true);
      expect(holds(ofAdmin, theirs), said).toBe(true);
      expect(holds(ofHost, theirs), said).toBe(true);
      if (!("principalId" in payload)) expect(holds(ofHost, mine), said).toBe(true);
    }
  });

  it("says of a notice what it says of one that is not there, in a chat of one's own", async () => {
    const { theirs, mine, sam } = await home();
    const from = (fromNoticeId: string) =>
      sam.ask("run", {
        approval: "client",
        prompt: "hi",
        principal: "operator",
        operationKey: "n",
        parentChatId: mine.approving,
        fromNoticeId,
      });
    expect(await from(theirs.noticeId)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: expect.stringContaining("Notice") },
    });
    expect(await from("none")).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: expect.stringContaining("Notice") } });
  });

  it("gives the ideas made from the main admin's chats to nobody else", async () => {
    const { admin, sam, host } = await home();
    expect(await sam.ask("ideas", { action: "list" })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await admin.ask("ideas", { action: "list" })).toMatchObject({ ok: true });
    expect(await host.ask("ideas", { action: "list" })).toMatchObject({ ok: true });
  });

  it("closes only its own person's idle browser sessions", async () => {
    const { repositories, theirs, mine, sam } = await home();
    for (const { sessionId } of [theirs, mine])
      await repositories.browserHistory.setInactive({ sessionId, since: "2026-05-01T11:00:00.000Z" });
    expect(await sam.ask("browser", { action: "close", inactive: true })).toMatchObject({ ok: true, result: { closed: [mine.sessionId] } });
  });
});

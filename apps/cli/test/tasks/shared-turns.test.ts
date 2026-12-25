import { isChatMember, type ReplyResult } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SAM } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";
import { twoPeople } from "../support/two-people.js";

/** Turns in a chat several people at home are in: whose they are, who decides, and what they are told. */

const directories = temporaryDirectories({ prefix: "tavi-shared-turns-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** The main admin remembers this for themselves. */
const SECRET = "The browse password of the garage is 4711";

type Household = Awaited<ReturnType<typeof twoPeople>>;
type Asker = Household["sam"];

let messages = 0;

/** A chat of the main admin's, begun with their own memory in it, and shared with Sam. */
async function shared() {
  const household = await twoPeople(directories.create(), running);
  const { admin, repositories, theirs, told } = household;
  const chat = theirs.approving;
  const statusOf = async () => (await repositories.tasks.get(chat))?.status;
  const until = async (status: string) => await waitFor(async () => (await statusOf()) === status);
  await admin.ask("memory", { action: "remember", kind: "fact", scope: "personal", body: SECRET });
  await admin.ask("approve", { taskId: chat, expectedSteps: 1, verdict: "approve" });
  await until("completed");
  const send = async (asker: Asker, text: string, more: Record<string, unknown> = {}) =>
    await asker.ask("reply", { taskId: chat, text, clientMessageId: `message-${String((messages += 1))}`, ...more });
  const say = async (asker: Asker, text: string, more?: Record<string, unknown>) => {
    const answer = await send(asker, text, more);
    expect(answer).toMatchObject({ ok: true });
    return answer.result as ReplyResult;
  };
  const askers = async () => (await repositories.tasks.listAdmissions(chat)).map((turn) => turn.askedBy);
  /** The workers set to work in the chat, oldest first. */
  const workers = async () => (await repositories.agentDelegations.listChildren("default", chat, 10)).map((one) => one.workerTaskId);
  const round = async () => (await repositories.approvals.listForTask(chat)).findLast((approval) => approval.state === "pending")?.steps;
  expect(await admin.ask("tasks", { action: "share", taskId: chat, with: [SAM] })).toMatchObject({ ok: true });
  told.length = 0;
  return { ...household, chat, until, send, say, round, askers, workers };
}

const refusal = async (asked: ReturnType<Asker["ask"]>) => (await asked).error?.i18n?.key;

describe("a turn in a shared chat", () => {
  it("is of whoever sent it: they decide what it waits for, and nobody else does, the chat's own person included", async () => {
    const { admin, sam, chat, until, say, round, repositories, runtime, told } = await shared();
    await say(sam, "browse together");
    await until("waiting");
    const steps = await round();
    expect((await repositories.tasks.listAdmissions(chat)).at(-1)?.askedBy).toBe(SAM);
    expect((await repositories.tasks.get(chat))?.turnPrincipalId).toBe(SAM);
    const inbox = async (asker: Asker) => JSON.stringify((await asker.ask("approvals", { action: "needs" })).result);
    expect(await inbox(sam)).toContain(chat);
    expect(await inbox(admin)).not.toContain(chat);
    for (const verdict of ["approve", "reject"])
      expect(await refusal(admin.ask("approve", { taskId: chat, expectedSteps: steps, verdict }))).toBe("error.task.onlyWhoAsked");
    // The admin's signed-in page was closed as the chat was shared, and Sam's is nobody's.
    const open = async () =>
      (await repositories.browserHistory.sessions({ workspaceId: "default", taskIds: [chat], open: true, limit: 10 })).length;
    expect(await open()).toBe(0);
    const profiles = vi.spyOn(runtime.browser, "createSession");
    expect(await sam.ask("approve", { taskId: chat, expectedSteps: steps, verdict: "approve" })).toMatchObject({ ok: true });
    await until("completed");
    expect(profiles.mock.calls.map(([asked]) => [asked.principalId, asked.profile])).toEqual([[SAM, "ephemeral"]]);
    expect((await repositories.approvals.listForTask(chat)).at(-1)?.decidedBy).toBe(SAM);
    // Told who is there and who writes, and nothing of what the admin's own turns knew.
    const said = told.join("\n");
    expect(said).toContain("Sam: browse together");
    expect(said).toContain("This chat is shared");
    expect(said).not.toContain("4711");
    expect(said).not.toContain("[notices]");
    // What the admin allowed in this chat answers for the admin's turns, and did not for Sam's.
    await say(admin, "browse again");
    await waitFor(() => told.join("\n").includes("Admin: browse again"));
    await until("completed");
    // A review is whoever's turn it is as well.
    await say(admin, "capture it");
    await until("waiting");
    const { rows } = await runtime.store.listArtifacts({ workspaceId: "default", taskId: chat, limit: 10 });
    const decisions = rows.map(({ artifactId }) => ({ artifactId, approved: true }));
    expect(decisions).not.toEqual([]);
    expect(await refusal(sam.ask("review", { taskId: chat, decisions }))).toBe("error.task.onlyWhoAsked");
    expect(told.join("\n")).not.toContain("4711");
  });

  it("is told what its person remembers again once it is theirs alone", async () => {
    const { admin, chat, say, told } = await shared();
    await admin.ask("tasks", { action: "unshare", taskId: chat });
    await say(admin, "What is the browse password of the garage?");
    await waitFor(() => told.join("\n").includes("4711"));
  });

  it("is never steered, nor held up, by what somebody else writes: that is a turn of their own once it is over", async () => {
    const { admin, sam, chat, until, say, send, round, repositories, told, holdModel, askers } = await shared();
    const page = Buffer.from("%PDF-1.4\n%%EOF\n");
    const uploaded = await admin.ask("artifacts", {
      action: "upload",
      uploadId: "upload-1",
      name: "plan.pdf",
      size: page.length,
      offset: 0,
      data: page.toString("base64"),
    });
    const { attachment } = uploaded.result as { readonly attachment: { readonly artifactId: string } };
    const release = holdModel();
    await say(sam, "browse together");
    await waitFor(() => told.length === 1);
    const own = await say(sam, "somewhere warm", { intent: "steer" });
    expect(own).toMatchObject({ steered: true, duplicate: false });
    expect(own).not.toHaveProperty("held");
    const behind = { clientMessageId: "behind-sams-turn" };
    expect(await say(admin, "browse for me too", behind)).toMatchObject({ steered: true, duplicate: false, held: true });
    // Asked again, it still is in line: no turn took it.
    expect(await say(admin, "browse for me too", behind)).toMatchObject({ steered: true, duplicate: true, held: true });
    const files = await send(admin, "read this", { attachments: [attachment.artifactId] });
    expect(files.error?.i18n?.key).toBe("error.task.anothersTurn");
    release();
    await until("waiting");
    // Nor does a word of theirs go over what it waits for.
    expect(await say(admin, "and quickly")).toMatchObject({ steered: true, held: true });
    expect((await repositories.transcripts.openSteers(chat)).map((steer) => steer.askedBy)).toEqual([SAM, undefined, undefined]);
    expect((await askers()).at(-1)).toBe(SAM);
    await sam.ask("approve", { taskId: chat, expectedSteps: await round(), verdict: "approve" });
    await waitFor(async () => (await askers()).filter((asker) => asker === "operator").length === 4);
    await waitFor(() => told.some((request) => request.includes("Admin: and quickly")));
    const samsLast = told.findLast((request) => !request.includes("browse for me too"));
    expect(samsLast).toContain("Sam: somewhere warm");
    expect(await repositories.transcripts.openSteers(chat)).toEqual([]);
  });

  it("keeps its question for whoever sent it", async () => {
    const { admin, sam, chat, until, say, repositories, askers } = await shared();
    await say(sam, "a question for me");
    await until("waiting");
    const wait = await repositories.agentWaits.getActiveByTask(chat);
    await say(admin, "Paris");
    expect((await repositories.agentWaits.get(wait?.waitId ?? ""))?.state).toBe("active");
    expect((await askers()).at(-1)).toBe(SAM);
    await say(sam, "Rome");
    await waitFor(async () => (await askers()).at(-1) === "operator");
    expect((await repositories.agentWaits.get(wait?.waitId ?? ""))?.settledOutcome).toMatchObject({ replyText: "Rome" });
  });

  it("refuses a turn admitted before it asked, rather than let that one go over its question", async () => {
    const { chat, until, say, sam, runtime, holdModel, told, repositories } = await shared();
    const release = holdModel();
    await say(sam, "a question for me");
    await waitFor(() => told.length === 1);
    const context = { workspaceId: "default", principalId: "operator", runId: chat, caller: "test" };
    const queued = runtime.workflow?.admit({ context, operationKey: "at-once", kind: "reply", taskId: chat, prompt: "browse" });
    const refused = expect(queued).rejects.toMatchObject({ code: "CONFLICT", i18n: { key: "error.task.anothersTurn" } });
    release();
    await refused;
    await until("waiting");
    expect((await repositories.agentWaits.getActiveByTask(chat))?.state).toBe("active");
  });

  it("sets a worker to work that is signed in as nobody from its first turn", async () => {
    const { sam, chat, until, say, round, runtime, workers, repositories } = await shared();
    const profiles = vi.spyOn(runtime.browser, "createSession");
    await say(sam, "delegate it");
    await until("waiting");
    await sam.ask("approve", { taskId: chat, expectedSteps: await round(), verdict: "approve" });
    await waitFor(async () => (await workers()).length === 1);
    const [worker = ""] = await workers();
    await waitFor(async () => (await repositories.tasks.get(worker))?.status === "waiting");
    const steps = (await repositories.approvals.listForTask(worker)).at(-1)?.steps;
    expect(await sam.ask("approve", { taskId: worker, expectedSteps: steps, verdict: "approve" })).toMatchObject({ ok: true });
    await waitFor(() => profiles.mock.calls.length > 0);
    expect(profiles.mock.calls.map(([asked]) => [asked.principalId, asked.profile])).toEqual([[SAM, "ephemeral"]]);
  });

  it("shows nothing its person kept before the chat was shared, and asks a server's prompt as nobody", async () => {
    const { sam, chat, say, repositories, runtime } = await shared();
    const add = async (word: string, createdAt: string) =>
      await repositories.findings.add({ taskId: chat, workspaceId: "default", kind: "note", records: [{ word }], createdAt });
    await add("before", "2026-01-01T00:00:00.000Z");
    await add("since", new Date(Date.now() + 1_000).toISOString());
    const list = async () =>
      JSON.stringify(
        await runtime.tools.get("findings.list")?.handler({
          input: {},
          context: { workspaceId: "default", principalId: SAM, runId: chat, caller: "test" },
          signal: new AbortController().signal,
        }),
      );
    expect(await list()).toContain("since");
    expect(await list()).not.toContain("before");
    const prompts = vi.spyOn(runtime.mcp.bridge, "promptFor").mockResolvedValue(undefined);
    await say(sam, "/mcp-mail-today browse");
    await waitFor(() => prompts.mock.calls.length > 0);
    expect(prompts.mock.calls[0]?.[1]).toMatchObject({ principalId: SAM, memoryReach: "chat-only" });
  });

  it("is over, and so is all of theirs still to come, once whoever sent it is out of the chat or the home", async () => {
    for (const out of ["leaves", "is taken out"] as const) {
      const { admin, sam, chat, say, runtime, repositories, told, holdModel, askers, workers, round, until } = await shared();
      await say(sam, "delegate it");
      await until("waiting");
      const release = holdModel();
      await sam.ask("approve", { taskId: chat, expectedSteps: await round(), verdict: "approve" });
      await waitFor(async () => (await workers()).length === 1);
      const [worker = ""] = await workers();
      await waitFor(() => runtime.abortRegistry.has(worker) && runtime.abortRegistry.has(chat));
      await waitFor(() => told.length >= 3);
      await say(sam, "and this", { intent: "steer" });
      await say(admin, "browse for me");
      const queued = runtime.workflow?.admit({
        context: { workspaceId: "default", principalId: SAM, runId: chat, caller: "test" },
        operationKey: "queued",
        kind: "reply",
        taskId: chat,
        prompt: "browse once more",
      });
      const refused = expect(queued).rejects.toMatchObject({ code: "CONFLICT" });
      await waitFor(async () => (await askers()).length === 5);
      const answer =
        out === "leaves"
          ? await sam.ask("tasks", { action: "leave", taskId: chat })
          : await admin.ask("people", { action: "remove", personId: SAM, password: PASSWORD });
      expect(answer).toMatchObject({ ok: true });
      release();
      await refused;
      await waitFor(async () => (await repositories.tasks.latestSettledAdmission(worker))?.result?.status === "stopped");
      // What the admin wrote meanwhile is the chat's next turn, and nothing of Sam's is.
      await waitFor(async () => (await askers()).at(-1) === "operator" && (await askers()).length === 6);
      await waitFor(() => told.join("\n").includes("browse for me"));
      expect(told.join("\n")).not.toContain("and this");
      expect(isChatMember((await repositories.tasks.get(chat)) ?? {}, SAM)).toBe(false);
      for (const stop of running.splice(0).reverse()) await stop();
    }
  });

  it("stops when whoever sent it leaves while it waits", async () => {
    const { admin, sam, chat, until, say, round } = await shared();
    await say(sam, "browse together");
    await until("waiting");
    expect(await sam.ask("tasks", { action: "leave", taskId: chat })).toMatchObject({ ok: true });
    await until("stopped");
    expect(await round()).toBeUndefined();
    // And the chat goes on.
    await say(admin, "browse again");
    await until("completed");
  });
});

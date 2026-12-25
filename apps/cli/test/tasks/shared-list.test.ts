import { TASK_NEEDS, type ReplyResult, type TaskListResult } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { SAM } from "../support/household.js";
import { twoPeople } from "../support/two-people.js";

/** The chats list, as each of the people in a shared chat reads it from their own browser. */

const directories = temporaryDirectories({ prefix: "tavi-shared-list-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

type Asker = Awaited<ReturnType<typeof twoPeople>>["sam"];

/** The main admin's chat, shared with Sam once its turn was over. */
async function shared() {
  const household = await twoPeople(directories.create(), running);
  const { admin, repositories, theirs } = household;
  const chat = theirs.approving;
  const until = async (status: string) => await waitFor(async () => (await repositories.tasks.get(chat))?.status === status);
  await admin.ask("approve", { taskId: chat, expectedSteps: 1, verdict: "approve" });
  await until("completed");
  const rows = async (asker: Asker, filters: Record<string, unknown> = {}) =>
    ((await asker.ask("tasks", { action: "list", ...filters })).result as TaskListResult).rows;
  const row = async (asker: Asker) => (await rows(asker)).find((one) => one.taskId === chat);
  const say = async (asker: Asker, where: Record<string, unknown>, text: string) => {
    const answer = await asker.ask("reply", { ...where, text, clientMessageId: `message-${text}` });
    expect(answer).toMatchObject({ ok: true });
    return answer.result as ReplyResult;
  };
  return { ...household, chat, until, rows, row, say };
}

describe("a shared chat in the list", () => {
  it("is in both their lists once shared, and in its person's alone after", async () => {
    const { admin, sam, chat, row } = await shared();
    expect(await row(sam)).toBeUndefined();
    await admin.ask("tasks", { action: "share", taskId: chat, with: [SAM] });
    for (const asker of [admin, sam]) expect(await row(asker)).toMatchObject({ principalId: "operator", members: [SAM], needs: [] });
    await sam.ask("tasks", { action: "leave", taskId: chat });
    expect(await row(sam)).toBeUndefined();
    expect((await row(admin))?.members ?? []).toEqual([]);
  });

  it("needs whoever's turn waits, and tells the other whom it waits for", async () => {
    const { admin, sam, chat, until, rows, row, say, repositories } = await shared();
    await admin.ask("tasks", { action: "share", taskId: chat, with: [SAM] });
    const { conversationId } = await say(sam, { taskId: chat }, "browse together");
    await until("waiting");
    const mine = await row(sam);
    expect(mine?.needs).toEqual(["approval"]);
    expect(mine?.waitsFor).toBeUndefined();
    const theirs = await row(admin);
    expect(theirs?.needs).toEqual([]);
    expect(theirs?.waitsFor).toBe(SAM);
    const needing = async (asker: Asker) => (await rows(asker, { needs: [...TASK_NEEDS] })).some((one) => one.taskId === chat);
    expect([await needing(sam), await needing(admin)]).toEqual([true, false]);
    // The page answers in the conversation its first message was given.
    const steps = (await repositories.approvals.listForTask(chat)).findLast((approval) => approval.state === "pending")?.steps;
    expect(await sam.ask("approve", { taskId: chat, expectedSteps: steps, verdict: "approve" })).toMatchObject({ ok: true });
    await until("completed");
    await say(sam, { conversationId }, "a question for me");
    await until("waiting");
    expect((await row(sam))?.needs).toEqual(["question"]);
    expect((await row(admin))?.waitsFor).toBe(SAM);
  });

  it("needs whoever set a worker to work, when the worker waits", async () => {
    const { admin, sam, chat, row, say } = await shared();
    await admin.ask("tasks", { action: "share", taskId: chat, with: [SAM] });
    await say(sam, { taskId: chat }, "delegate it");
    await waitFor(async () => ((await row(sam))?.needs.length ?? 0) > 0);
    expect((await row(admin))?.needs).toEqual([]);
    expect((await row(admin))?.waitsFor).toBe(SAM);
  });
});

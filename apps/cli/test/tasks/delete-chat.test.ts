import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { MemoryItem } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deleteChatCommand, type ChatDeleteDependencies } from "../../src/features/tasks/delete-owner.js";
import { SAM } from "../support/household.js";
import { twoPeople } from "../support/two-people.js";

/** A chat deleted for good, through the owner that serves it. */

const directories = temporaryDirectories({ prefix: "tavi-delete-chat-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

type Household = Awaited<ReturnType<typeof twoPeople>>;
type Asker = Household["sam"];

async function household(fsRoots: readonly string[] = []) {
  const directory = directories.create();
  const home = await twoPeople(directory, running, { fsRoots });
  const { repositories, runtime } = home;
  const folderOf = (taskId: string): string => runtime.chatFolders.managedPath("default", taskId);
  /** Lets a chat's first turn go on to its end. */
  const settle = async (asker: Asker, taskId: string): Promise<void> => {
    await asker.ask("approve", { taskId, expectedSteps: 1, verdict: "approve" });
    await waitFor(async () => (await repositories.tasks.get(taskId))?.status === "completed");
  };
  const remember = async (asker: Asker, body: string, more: Record<string, unknown> = {}): Promise<string> => {
    const answer = await asker.ask("memory", { action: "remember", kind: "fact", scope: "personal", body, ...more });
    expect(answer).toMatchObject({ ok: true });
    return (answer.result as MemoryItem).recordId;
  };
  return {
    ...home,
    directory,
    folderOf,
    settle,
    remember,
    remove: async (asker: Asker, taskId: string, more: Record<string, unknown> = {}) =>
      await asker.ask("tasks", { action: "delete", taskId, ...more }),
    there: async (taskId: string) => (await repositories.tasks.get(taskId)) !== undefined,
  };
}

const refusal = async (asked: ReturnType<Asker["ask"]>) => (await asked).error?.i18n?.key;

describe("deleting a chat", () => {
  it("erases it with its folder, its trash, its browser pages and everybody's marks, and nothing of another", async () => {
    const { admin, sam, runtime, repositories, theirs, mine, folderOf, remove, there, directory } = await household();
    const { approving, reviewing, artifactId } = theirs;
    const trashed = join(directory, "chats", ".trash");
    for (const folder of [folderOf(approving), folderOf(reviewing), join(trashed, `${approving}-20260501T100000Z`)]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "notes.txt"), "quillfeather");
    }
    const preferences = {
      pins: [approving, reviewing],
      archived: [approving],
      seen: { [approving]: "2026-05-01T10:00:00.000Z", [reviewing]: "2026-05-01T10:00:00.000Z" },
    };
    for (const asker of [admin, sam]) expect(await asker.ask("ui-preferences", { action: "set", preferences })).toMatchObject({ ok: true });

    expect(await remove(admin, approving)).toEqual(expect.objectContaining({ ok: true, result: { taskId: approving, memories: 0 } }));
    expect(await there(approving)).toBe(false);
    expect(await repositories.browserHistory.sessions({ workspaceId: "default", taskIds: [approving], limit: 10 })).toEqual([]);
    expect(existsSync(folderOf(approving))).toBe(false);
    expect(readFileSync(join(folderOf(reviewing), "notes.txt"), "utf8")).toBe("quillfeather");
    const left = { pins: [reviewing], archived: [], seen: { [reviewing]: "2026-05-01T10:00:00.000Z" } };
    for (const asker of [admin, sam]) {
      expect((await asker.ask("ui-preferences", { action: "get" })).result).toEqual({ preferences: left });
      // Nor does a page that still has them put them back.
      expect((await asker.ask("ui-preferences", { action: "set", preferences })).result).toEqual({ preferences: left });
    }
    // The other chat, its files, and Sam's are as they were.
    expect(await runtime.store.getArtifact(artifactId)).toBeDefined();
    for (const taskId of [reviewing, mine.approving, mine.reviewing]) expect(await there(taskId)).toBe(true);
    expect(await refusal(remove(admin, approving))).toBe("error.task.notFound");
  });

  it("leaves a folder of the computer it worked in as it was", async () => {
    const work = directories.create();
    writeFileSync(join(work, "report.txt"), "mine");
    const { admin, runtime, theirs, remove, there } = await household([work]);
    const scope = { workspaceId: "default", principalId: "operator" };
    await runtime.chatFolders.set(scope, theirs.approving, { kind: "primary", path: work }, { frontEnd: "local" });
    expect(await remove(admin, theirs.approving)).toMatchObject({ ok: true });
    expect(await there(theirs.approving)).toBe(false);
    expect(readFileSync(join(work, "report.txt"), "utf8")).toBe("mine");
  });

  it("holds its reminders to the model of a local chat, and leaves its conversation free for a new one", async () => {
    const { admin, runtime, repositories, theirs, remove } = await household();
    const { approving } = theirs;
    const at = "2026-05-01T10:00:00.000Z";
    const { connectionId, externalConversationId } = (await repositories.messagingConversations.getByTask(approving)) ?? {};
    if (connectionId === undefined || externalConversationId === undefined) throw new Error("the chat has no conversation");
    await repositories.reminders.create({
      reminderId: "rem-pills",
      workspaceId: "default",
      principalId: "operator",
      text: "Pills",
      when: { kind: "once", at: "2027-05-01T08:00:00.000Z" },
      timezone: "UTC",
      deliverTo: { kind: "app" },
      createdBy: "agent",
      originTaskId: approving,
      operationKey: "pills",
      now: at,
    });
    const model = { connectionId: "ollama", model: "small" };
    vi.spyOn(runtime.localChats, "isLocal").mockResolvedValue(true);
    vi.spyOn(runtime.localChats, "localTargetOf").mockResolvedValue(model);
    expect(await remove(admin, approving)).toMatchObject({ ok: true });
    expect(await repositories.messagingConversations.get(connectionId, externalConversationId)).toBeUndefined();
    expect((await repositories.reminders.get("rem-pills"))?.originKept).toEqual({ localModel: model });
    const { result } = await admin.ask("reminders", { action: "get", reminderId: "rem-pills" });
    expect(result).toMatchObject({ reminder: { text: "Pills" } });
    expect(JSON.stringify(result)).not.toContain("ollama");
  });

  it("leaves none of its words anywhere in the data directory", async () => {
    const { admin, said, folderOf, remove, directory } = await household();
    const word = "saffronquartz";
    const { taskId } = await said("operator", `browse ${word}`);
    mkdirSync(folderOf(taskId), { recursive: true });
    writeFileSync(join(folderOf(taskId), "notes.txt"), word);
    const holds = () =>
      readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((path) => readFileSync(path, "latin1").includes(word));
    expect(holds()).not.toEqual([]);
    expect(await remove(admin, taskId)).toMatchObject({ ok: true });
    // The database lets go of what its log still held a moment later.
    await waitFor(() => holds().length === 0);
  });

  it("stops a turn that is running first", async () => {
    const { admin, runtime, theirs, holdModel, remove, there, told } = await household();
    const { approving, reviewing } = theirs;
    const release = holdModel();
    const before = told.length;
    await admin.ask("approve", { taskId: approving, expectedSteps: 1, verdict: "approve" });
    await waitFor(() => told.length > before);
    expect(await runtime.store.chatGoesOn(approving)).toBe(true);
    const deleting = remove(admin, approving);
    await waitFor(() => runtime.abortRegistry.signalFor(approving)?.aborted !== false);
    release();
    expect(await deleting).toMatchObject({ ok: true });
    expect(await there(approving)).toBe(false);
    expect(await there(reviewing)).toBe(true);
  });

  it("forgets what it taught, or keeps it when asked to, and always its own notes", async () => {
    const { admin, repositories, theirs, remember, remove } = await household();
    const statusOf = async (recordId: string) => (await repositories.memory.getRecord(recordId))?.status;
    const taught = await remember(admin, "The gate opens at nine", { originTaskId: theirs.approving });
    const note = await remember(admin, "Only for here", { scope: `chat:${theirs.approving}` });
    const elsewhere = await remember(admin, "The dog is called Rex");
    expect((await remove(admin, theirs.approving)).result).toEqual({ taskId: theirs.approving, memories: 1 });
    expect(await Promise.all([taught, note, elsewhere].map(statusOf))).toEqual(["deleted", "deleted", "approved"]);

    const kept = await remember(admin, "The bins go out on Monday", { originTaskId: theirs.reviewing });
    const gone = await remember(admin, "Only for there", { scope: `chat:${theirs.reviewing}` });
    expect((await remove(admin, theirs.reviewing, { keepMemory: true })).result).toEqual({
      taskId: theirs.reviewing,
      memories: 0,
      memoriesKept: 1,
    });
    expect(await Promise.all([kept, gone].map(statusOf))).toEqual(["approved", "deleted"]);
  });

  it("forgets the notes others left in it as well, and leaves another person what it taught them", async () => {
    const { sam, host, repositories, mine, folderOf, remember, remove, there } = await household();
    const statusOf = async (recordId: string) => (await repositories.memory.getRecord(recordId))?.status;
    // Written at the terminal, so the host's own, in Sam's chat.
    const note = await remember(host, "Ring twice", { scope: `chat:${mine.approving}` });
    expect((await repositories.memory.getRecord(note))?.scope).toMatchObject({ principalId: "operator" });
    mkdirSync(folderOf(mine.approving), { recursive: true });
    expect(await remove(sam, mine.approving)).toMatchObject({ ok: true });
    expect([await statusOf(note), await there(mine.approving), existsSync(folderOf(mine.approving))]).toEqual(["deleted", false, false]);

    const taught = await remember(sam, "Likes the window seat", { originTaskId: mine.reviewing });
    expect(await remove(host, mine.reviewing)).toMatchObject({ ok: true, result: { memories: 0, memoriesKept: 1 } });
    expect(await statusOf(taught)).toBe("approved");
  });

  it("refuses Home, and an agent's task, which stops and goes with its chat", async () => {
    const { admin, repositories, runtime, theirs, settle, holdModel, remove, there } = await household();
    const home = (await runtime.workflow?.openHome?.({ workspaceId: "default", principalId: "operator" })) ?? "";
    expect(await refusal(remove(admin, home))).toBe("error.task.homeNeverDeleted");
    expect(await there(home)).toBe(true);

    const chat = theirs.approving;
    await settle(admin, chat);
    expect(await admin.ask("reply", { taskId: chat, text: "delegate it", clientMessageId: "message-1" })).toMatchObject({ ok: true });
    await waitFor(async () => (await repositories.tasks.get(chat))?.status === "waiting");
    const round = (await repositories.approvals.listForTask(chat)).findLast(({ state }) => state === "pending")?.steps;
    const release = holdModel();
    expect(await admin.ask("approve", { taskId: chat, expectedSteps: round, verdict: "approve" })).toMatchObject({ ok: true });
    const workers = async () => await repositories.agentDelegations.listChildren("default", chat, 10);
    await waitFor(async () => (await workers()).length === 1);
    const worker = (await workers())[0]?.workerTaskId ?? "";
    await waitFor(() => runtime.abortRegistry.has(worker));
    expect(await refusal(remove(admin, worker))).toBe("error.task.workerNotDeleted");
    const deleting = remove(admin, chat);
    await waitFor(() => runtime.abortRegistry.signalFor(worker)?.aborted !== false);
    release();
    expect(await deleting).toMatchObject({ ok: true });
    expect([await there(chat), await there(worker), await there(home)]).toEqual([false, false, true]);
  });

  it("lets only its own person delete a shared chat, the host's terminal included, and closes it for the others", async () => {
    const { admin, sam, host, runtime, theirs, mine, settle, remove, there } = await household();
    await Promise.all([settle(admin, theirs.approving), settle(sam, mine.approving)]);
    expect(await admin.ask("tasks", { action: "share", taskId: theirs.approving, with: [SAM] })).toMatchObject({ ok: true });
    const followers = () => runtime.runEventBus.stats().subscriptions;
    const before = followers();
    expect(await sam.ask("subscribe", { taskId: theirs.approving })).toMatchObject({ ok: true });
    expect(followers()).toBeGreaterThan(before);
    expect(await refusal(remove(sam, theirs.approving))).toBe("error.task.onlyItsPerson");
    expect(await refusal(remove(sam, theirs.reviewing))).toBe("error.task.notFound");
    expect(await sam.ask("tasks", { action: "share", taskId: mine.approving, with: ["operator"] })).toMatchObject({ ok: true });
    expect(await refusal(remove(host, mine.approving))).toBe("error.task.onlyItsPerson");
    expect(await remove(admin, theirs.approving)).toMatchObject({ ok: true });
    expect(await there(theirs.approving)).toBe(false);
    expect(followers()).toBe(before);
    expect(await refusal(sam.ask("tasks", { action: "transcript", taskId: theirs.approving }))).toBe("error.task.notFound");
  });

  it("erases nothing while something of it will not stop, and does what is left when asked again", async () => {
    const done: string[] = [];
    let going = true;
    let failing = true;
    let outcome = "busy";
    let reads = 0;
    const task = { taskId: "chat", workspaceId: "default", principalId: "operator", status: "running", origin: "web" };
    const deps = {
      viewer: { principalOf: () => "operator", ownOnly: false },
      repositories: {
        tasks: { get: async () => task },
        agentDelegations: { getByWorkerTaskId: async () => undefined },
        transcripts: { forget: async (taskId: string) => (done.push(`forget ${taskId}`), { forgotten: 0, redacted: 0 }) },
      },
      store: {
        // The worker is set to work as the chat's turn ends: the first read has not heard of it.
        chatBelongings: async () => ({ taskIds: (reads += 1) === 1 ? ["chat"] : ["chat", "worker"], notes: [], taught: [] }),
        chatGoesOn: async () => going,
        deleteChat: async () => (done.push("rows"), { outcome, files: 0, sideChats: [] }),
      },
      memory: { forget: async () => ({}) },
      dropRetainedEvents: () => undefined,
      stop: async (taskId: string) => void done.push(`stop ${taskId}`),
      localModelOf: async () => undefined,
      closePages: async () => void done.push("pages"),
      deleteFiles: () => {
        done.push("files");
        if (failing) throw new Error("held open");
      },
      onDeleted: async () => void done.push("told"),
      author: "operator:cli",
      now: () => "2026-05-01T10:00:00.000Z",
      stopMaxMs: 60,
    } as unknown as ChatDeleteDependencies;
    const remove = async () => await deleteChatCommand(deps, { action: "delete", taskId: "chat" }, "default");
    expect(await remove()).toMatchObject({ ok: false, error: { i18n: { key: "error.task.stillStopping" } } });
    expect(done.splice(0)).toEqual(["stop chat", "stop worker"]);
    going = false;
    reads = 0;
    // The rows stay for as long as anything of it does, so that it can still be asked for.
    await expect(remove()).rejects.toThrow("held open");
    const cut = done.splice(0);
    expect(cut.slice(0, 3)).toEqual(["stop chat", "stop worker", "pages"]);
    expect(cut).not.toContain("rows");
    failing = false;
    // Something on its way in began after all: what went is gone, and nobody is told that nothing did.
    expect(await remove()).toMatchObject({ ok: false, error: { i18n: { key: "error.task.partlyDeleted" } } });
    expect(done.splice(0)).not.toContain("told");
    outcome = "deleted";
    expect(await remove()).toMatchObject({ ok: true });
    expect(done).toEqual(["stop chat", "stop worker", "pages", "forget chat", "forget worker", "files", "rows", "told"]);
  });
});

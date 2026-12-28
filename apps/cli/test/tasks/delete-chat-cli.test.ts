import { nowTimestamp } from "@tavi/contracts/util";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UsageError, parseArgs } from "../../src/cli/parse.js";
import { taskDeleteCli } from "../../src/features/tasks/delete-client.js";
import { EXIT, main } from "../../src/main.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { fixturePromptPolicy } from "../support/prompt-policy.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/** `tavi tasks delete`: a chat erased for good from the terminal, through a running owner. */

const directories = temporaryDirectories();
const handles: ServeHandle[] = [];
afterEach(async () => {
  while (handles.length > 0) await handles.pop()?.shutdown("test cleanup");
  directories.cleanup();
});

/** An owner with two chats, `t1` and `t2`, and a Home. */
async function owner(first = "Plan the trip") {
  const directory = directories.create("tavi-task-delete-");
  const handle = await serve(
    fixtureServeOptions(directory),
    { dataDirectory: directory, drainDeadlineMs: 5_000 },
    { stdout: () => {}, stderr: () => {}, isTty: false },
  );
  handles.push(handle);
  const { runtime } = handle;
  const { tasks } = runtime.store.asPort().repositories;
  for (const [taskId, prompt, chatKind] of [
    ["t1", first],
    ["t2", "Book the plumber"],
    ["home", "Good morning", "home"],
  ] as const)
    await tasks.admit({
      prompt: fixturePromptPolicy,
      workspaceId: "default",
      principalId: "operator",
      operationKey: `op-${taskId}`,
      kind: "start",
      intent: { prompt },
      checkpointNamespace: "",
      newTaskId: taskId,
      newAdmissionId: `adm-${taskId}`,
      newThreadId: `thread-${taskId}`,
      now: nowTimestamp(),
      ...(chatKind === undefined ? {} : { chatKind }),
    });
  /** What the chat taught, remembered for every chat. */
  const teaches = async (originTaskId: string) =>
    await runtime.memory.remember({
      actor: { principalId: "operator", workspaceId: "default", caller: "test", authority: "operator" },
      kind: "fact",
      scope: { kind: "personal", principalId: "operator" },
      body: `Learned in ${originTaskId}`,
      originTaskId,
    });
  return { directory, teaches, there: async (taskId: string) => (await tasks.get(taskId)) !== undefined };
}

const run = async (directory: string, ...argv: string[]) => {
  const captured = capture();
  const code = await main(["tasks", "delete", ...argv, "--data-dir", directory], { io: captured.io });
  return { code, out: captured.out(), err: captured.err() };
};

describe("tavi tasks delete", () => {
  it("takes one chat, and says so otherwise", () => {
    expect(parseArgs(["tasks", "delete", "t1"])).toMatchObject({
      command: "tasks",
      taskDelete: { taskId: "t1", workspaceId: "default", keepMemory: false, yes: false },
    });
    expect(parseArgs(["tasks", "delete", "t1", "--keep-memory", "--yes", "--workspace", "work"])).toMatchObject({
      taskDelete: { taskId: "t1", workspaceId: "work", keepMemory: true, yes: true },
    });
    expect(() => parseArgs(["tasks", "delete"])).toThrow(/needs a task id/);
    expect(() => parseArgs(["tasks", "delete", "t1", "t2"])).toThrow(UsageError);
    expect(() => parseArgs(["tasks", "delete", "t1", "--with-memory"])).toThrow(/Unexpected option --with-memory/);
  });

  it("asks by the chat's name, and deletes nothing without a yes", async () => {
    const { directory, there } = await owner();
    const asked: string[] = [];
    const answering = async (yes: boolean, keepMemory = false) => {
      const captured = capture();
      const code = await taskDeleteCli(
        captured.io,
        directory,
        { taskId: "t1", workspaceId: "default", keepMemory, yes: false },
        undefined,
        async (question) => {
          asked.push(question);
          return yes;
        },
      );
      return { code, out: captured.out() };
    };
    expect(await answering(false)).toEqual({ code: EXIT.ok, out: "Nothing was deleted.\n" });
    expect(asked[0]).toContain("Delete “Plan the trip” for good");
    expect(asked[0]).toContain("what it taught? This can't be undone.");
    expect(await there("t1")).toBe(true);
    expect(await answering(true, true)).toEqual({ code: EXIT.ok, out: "Deleted “Plan the trip”.\n" });
    expect(asked[1]).toContain("What it taught stays.");
    expect([await there("t1"), await there("t2")]).toEqual([false, true]);
  });

  it("goes ahead with --yes, which it needs without a terminal, and says what became of its memory", async () => {
    const { directory, teaches, there } = await owner();
    await teaches("t1");
    await teaches("t2");
    const unasked = await run(directory, "t1");
    expect(unasked).toMatchObject({ code: EXIT.usage, err: expect.stringContaining("pass --yes") });
    expect(await there("t1")).toBe(true);
    expect(await run(directory, "t1", "--yes")).toMatchObject({
      code: EXIT.ok,
      out: "Deleted “Plan the trip”.\nForgot 1 memory it taught.\n",
    });
    const kept = await run(directory, "t2", "--yes", "--keep-memory", "--format", "json");
    expect(JSON.parse(kept.out)).toEqual({ taskId: "t2", memories: 0, memoriesKept: 1 });
    const again = await run(directory, "t1", "--yes");
    expect(again.code).toBe(EXIT.unavailable);
    expect(again.err).toBe("Task t1 does not exist\n");
  });

  /** What is asked about `taskId`, answered no. */
  const askedAbout = async (directory: string, taskId: string) => {
    const captured = capture();
    const confirm = vi.fn(async (_question: string) => false);
    const code = await taskDeleteCli(
      captured.io,
      directory,
      { taskId, workspaceId: "default", keepMemory: false, yes: false },
      undefined,
      confirm,
    );
    return { code, err: captured.err(), questions: confirm.mock.calls.map(([question]) => question) };
  };

  it("asks nothing about a chat that is not there", async () => {
    const { directory } = await owner();
    expect(await askedAbout(directory, "nope")).toEqual({ code: EXIT.unavailable, err: "Task nope does not exist\n", questions: [] });
  });

  it("names the chat on one line with nothing that moves the terminal, by its id when it has no name", async () => {
    const named = await owner("\u001b[31mBook\u0007 the plumber");
    const [question] = (await askedAbout(named.directory, "t1")).questions;
    expect(question).toContain("“[31mBook the plumber”");
    expect(question).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    const blank = await owner(" ");
    expect((await askedAbout(blank.directory, "t1")).questions[0]).toContain("Delete “t1” for good");
  });

  it("asks in the workspace's language", async () => {
    const { directory } = await owner();
    expect(await main(["config", "set", "workspace.locale", "bg", "--data-dir", directory], { io: capture().io })).toBe(EXIT.ok);
    const [question] = (await askedAbout(directory, "t1")).questions;
    expect(question).toMatch(/^Да изтрия ли „Plan the trip“ завинаги.* \[д\/Н\] $/);
  });

  it("says that a shared chat goes for everyone, and names a memory provider that still holds what it taught", async () => {
    const row = { taskId: "t1", workspaceId: "default", status: "completed", origin: "web", title: "Trip", members: ["p-sam"] };
    const at = "2026-10-19T08:31:13.144Z";
    const rows = [{ ...row, createdAt: at, updatedAt: at, needs: [], counts: { admissions: 1, tools: null } }];
    const client = {
      request: async (command: string, { action }: { action: string }) => {
        if (command !== "tasks") return { ok: false, error: { code: "INVALID_INPUT", message: "not in this test" } };
        if (action === "list") return { ok: true, result: { action, rows, truncated: false } };
        return { ok: true, result: { taskId: "t1", memories: 1, memoryWaitsFor: ["mem0"] } };
      },
      close: () => undefined,
    };
    vi.resetModules();
    vi.doMock("../../src/cli/owner-connection.js", () => ({ connectOwnerOrReport: async () => client }));
    try {
      const { taskDeleteCli: deletes } = await import("../../src/features/tasks/delete-client.js");
      const captured = capture();
      const confirm = vi.fn(async (_question: string) => true);
      const options = { taskId: "t1", workspaceId: "default", keepMemory: false, yes: false };
      expect(await deletes(captured.io, "unused", options, undefined, confirm)).toBe(EXIT.ok);
      expect(confirm.mock.calls[0]?.[0]).toContain("Everyone it is shared with loses it too.");
      expect(captured.out()).toContain("Deleted “Trip”.\nForgot 1 memory it taught.\n");
      expect(captured.out()).toContain("mem0");
    } finally {
      vi.doUnmock("../../src/cli/owner-connection.js");
      vi.resetModules();
    }
  });

  it("says why the owner refuses", async () => {
    const { directory, there } = await owner();
    const refused = await run(directory, "home", "--yes");
    expect(refused).toMatchObject({ code: EXIT.usage, out: "", err: expect.stringContaining("Home is never deleted") });
    expect(await there("home")).toBe(true);
  });

  it("needs a running owner", async () => {
    const answer = await run(directories.create("tavi-task-delete-none-"), "t1", "--yes");
    expect(answer).toMatchObject({ code: EXIT.unavailable, err: expect.stringContaining("needs a running owner") });
  });
});

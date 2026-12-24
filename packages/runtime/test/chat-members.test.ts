import { EVERYONE_AT_HOME, isChatMember, type AdmissionKind } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

/** Who a chat is shared with, whose each of its turns is, and whose list holds it. */

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const at = (minute: number): string => `2026-05-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

function fixture() {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { repositories } = store.asPort();
  const { tasks } = repositories;
  let next = 0;
  const admit = (principalId: string, kind: AdmissionKind, to: { readonly taskId?: string; readonly newTaskId?: string }) => {
    next += 1;
    const id = String(next);
    return tasks.admit({
      workspaceId: "default",
      principalId,
      operationKey: `key-${id}`,
      kind,
      intent: { prompt: `Said ${id}` },
      checkpointNamespace: "",
      origin: "web",
      now: () => at(next),
      ...(to.taskId === undefined ? {} : { taskId: to.taskId }),
      newTaskId: () => to.newTaskId ?? `task-${id}`,
      newThreadId: () => `thread-${id}`,
      newAdmissionId: () => `admission-${id}`,
    });
  };
  const add = (taskId: string, principalId: string, minute = 30): boolean =>
    tasks.addMember({ taskId, principalId, addedBy: "operator", addedAt: at(minute) });
  const settle = (taskId: string, admissionId: string, status: "completed" | "waiting"): void =>
    tasks.commitAdmission({ taskId, admissionId, state: "committed", result: { status, finalText: "" } });
  const delegate = (workerId: string, rootId: string, principalId: string): void => {
    admit(principalId, "start", { newTaskId: workerId });
    store.handle.prepare("UPDATE tavi_tasks SET origin = 'agent', chat_kind = 'worker' WHERE task_id = ?").run(workerId);
    const columns = store.handle.prepare("PRAGMA table_info(tavi_agent_delegation_admissions)").all() as {
      readonly name: string;
      readonly notnull: number;
      readonly dflt_value: string | null;
    }[];
    const row: Record<string, unknown> = {
      worker_task_id: workerId,
      root_task_id: rootId,
      parent_task_id: rootId,
      workspace_id: "default",
      principal_id: principalId,
    };
    for (const { name, notnull, dflt_value } of columns)
      if (row[name] === undefined && notnull === 1 && dflt_value === null)
        row[name] = name.endsWith("_json") ? "{}" : `${name}-${workerId}`;
    const names = Object.keys(row);
    store.handle.pragma("foreign_keys = OFF");
    store.handle
      .prepare(`INSERT INTO tavi_agent_delegation_admissions (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
      .run(...Object.values(row));
    store.handle.pragma("foreign_keys = ON");
  };
  return { store, repositories, tasks, admit, add, settle, delegate };
}

describe("who a chat is shared with", () => {
  it("is kept in the order they were added, each once, and never its own person", () => {
    const { tasks, admit, add } = fixture();
    admit("operator", "start", { newTaskId: "chat" });
    expect(tasks.get("chat")?.members).toBeUndefined();
    expect([add("chat", "sam", 40), add("chat", "leo", 35), add("chat", "sam", 50), add("chat", "operator")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(tasks.get("chat")?.members).toEqual(["leo", "sam"]);
    expect(tasks.listMembers("chat")[1]).toEqual({ taskId: "chat", principalId: "sam", addedBy: "operator", addedAt: at(40) });
    expect([tasks.removeMember("chat", "sam"), tasks.removeMember("chat", "sam")]).toEqual([true, false]);
    expect(tasks.get("chat")?.members).toEqual(["leo"]);
    expect(() => add("nothing", "sam")).toThrow(/does not exist/);
  });

  it("may be everyone at home", () => {
    const { tasks, admit, add } = fixture();
    const { task } = admit("operator", "start", { newTaskId: "chat" });
    expect(isChatMember(task, "sam")).toBe(false);
    add("chat", EVERYONE_AT_HOME);
    expect(isChatMember(tasks.get("chat") ?? {}, "sam")).toBe(true);
  });

  it("is a worker's too, which stays the chat's own person's when it is a member's", () => {
    const { tasks, admit, add, delegate } = fixture();
    admit("operator", "start", { newTaskId: "chat" });
    add("chat", "sam");
    delegate("worker-own", "chat", "operator");
    delegate("worker-sams", "chat", "sam");
    expect(tasks.get("worker-own")?.members).toEqual(["sam"]);
    expect(tasks.get("worker-own")?.chatPrincipalId).toBeUndefined();
    expect(tasks.get("worker-sams")).toMatchObject({ principalId: "sam", chatPrincipalId: "operator", members: ["sam"] });
  });
});

describe("a turn of a shared chat", () => {
  it("is taken by whoever is in it, and by nobody else", () => {
    const { tasks, admit, add } = fixture();
    admit("operator", "start", { newTaskId: "chat" });
    expect(() => admit("sam", "reply", { taskId: "chat" })).toThrow(/does not exist/);
    add("chat", "sam");
    expect(admit("sam", "reply", { taskId: "chat" }).task.principalId).toBe("operator");
    expect(() => admit("leo", "reply", { taskId: "chat" })).toThrow(/does not exist/);
    tasks.removeMember("chat", "sam");
    expect(() => admit("sam", "reply", { taskId: "chat" })).toThrow(/does not exist/);
  });

  it("is whoever's sent it, and stays theirs through what resumes it", () => {
    const { tasks, admit, add, settle } = fixture();
    const first = admit("operator", "start", { newTaskId: "chat" }).admission;
    expect(first.askedBy).toBe("operator");
    settle("chat", first.admissionId, "completed");
    add("chat", "sam");
    const sams = admit("sam", "reply", { taskId: "chat" }).admission;
    settle("chat", sams.admissionId, "waiting");
    expect(admit("operator", "approval", { taskId: "chat" }).admission.askedBy).toBe("sam");
    expect(tasks.listAdmissions("chat").map((admission) => admission.askedBy)).toEqual(["operator", "sam", "sam"]);
  });

  it("says whose it was in the chat's history, unless its own person's", () => {
    const { store, repositories, admit, add } = fixture();
    const mine = admit("operator", "start", { newTaskId: "chat" }).admission;
    add("chat", "sam");
    const sams = admit("sam", "reply", { taskId: "chat" }).admission;
    for (const [index, { admissionId }] of [mine, sams].entries())
      repositories.transcripts.append({
        taskId: "chat",
        admissionId,
        turn: { admissionKind: index === 0 ? "start" : "reply", prompt: "hi", items: [], outcome: { status: "completed" } },
        createdAt: at(index + 1),
      });
    // Whatever was admitted before a turn said whose it is was the chat's own person's.
    store.handle.prepare("UPDATE tavi_admissions SET asked_by = NULL WHERE admission_id = ?").run(mine.admissionId);
    const { entries } = repositories.transcripts.page("chat", { limit: 10 });
    expect(entries.map((entry) => entry.askedBy)).toEqual([undefined, "sam"]);
    expect(repositories.transcripts.page("chat", { after: 1, limit: 10 }).entries.map((entry) => entry.askedBy)).toEqual(["sam"]);
  });
});

describe("one person's list", () => {
  it("holds their own chats, the ones they were added to and their workers, and says who is in each", () => {
    const { store, admit, add, delegate } = fixture();
    for (const id of ["private", "shared", "everyone"]) admit("operator", "start", { newTaskId: id });
    admit("sam", "start", { newTaskId: "sams" });
    delegate("worker", "shared", "operator");
    delegate("worker-sams", "shared", "sam");
    add("shared", "sam", 31);
    add("shared", "leo", 32);
    add("everyone", EVERYONE_AT_HOME);
    const listed = (reader?: string, includeDelegated = true) =>
      store
        .listTaskSessions({ workspaceId: "default", includeDelegated }, reader)
        .rows.map((row) => row.taskId)
        .sort();
    expect(listed("sam")).toEqual(["everyone", "sams", "shared", "worker", "worker-sams"]);
    expect(listed("leo", false)).toEqual(["everyone", "shared"]);
    expect(listed("nana", false)).toEqual(["everyone"]);
    expect(listed("operator")).toEqual(["everyone", "private", "shared", "worker", "worker-sams"]);
    expect(listed()).toHaveLength(6);
    const rows = store.listTaskSessions({ workspaceId: "default" }, "operator").rows;
    expect(Object.fromEntries(rows.map((row) => [row.taskId, row.members]))).toEqual({
      private: undefined,
      shared: ["sam", "leo"],
      everyone: [EVERYONE_AT_HOME],
    });
    const workers = store.listTaskSessions({ workspaceId: "default", includeDelegated: true }, "sam").rows;
    expect(workers.find((row) => row.taskId === "worker")?.members).toEqual(["sam", "leo"]);
  });

  it("is paged by a cursor of its own", () => {
    const { store, admit } = fixture();
    for (const id of ["a", "b", "c"]) admit("operator", "start", { newTaskId: id });
    const page = store.listTaskSessions({ limit: 2 }, "operator");
    expect(store.listTaskSessions({ limit: 2, cursor: page.nextCursor ?? "" }, "operator").rows).toHaveLength(1);
    expect(() => store.listTaskSessions({ limit: 2, cursor: page.nextCursor ?? "" }, "sam")).toThrow(/cursor/);
  });
});

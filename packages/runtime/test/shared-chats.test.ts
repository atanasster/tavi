import { EVERYONE_AT_HOME } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { at, memoryStores } from "./support/household.js";

/** What becomes of a person's chats, and of their place in the ones of others, when they are taken out. */

const openStore = memoryStores();
const LATER = "2026-06-15T10:00:00.000Z";
const LEO = { workspaceId: "default", principalId: "leo" };

/** A turn of a chat over: what its first one is not, until it is said to be. */
const over = { status: "completed", finalText: "done" } as const;

async function household() {
  const store = openStore();
  const { tasks, people, taskFolders, toolPolicy } = store.asPort().repositories;
  for (const [index, principalId] of ["leo", "sam", "nana"].entries())
    await people.add({ workspaceId: "default", principalId, name: principalId, role: "member", state: "active", now: at(index) });
  const start = (principalId: string, taskId: string, more: { readonly chatKind?: "home" | "side"; readonly parentChatId?: string } = {}) =>
    tasks.admit({
      workspaceId: "default",
      principalId,
      operationKey: `key-${taskId}`,
      kind: "start",
      intent: { prompt: "hi" },
      checkpointNamespace: "",
      origin: "web",
      now: () => at(10),
      newTaskId: () => taskId,
      newThreadId: () => `thread-${taskId}`,
      newAdmissionId: () => `admission-${taskId}`,
      ...more,
    });
  const add = (taskId: string, principalId: string, minute: number) =>
    tasks.addMember({ taskId, principalId, addedBy: "leo", addedAt: at(minute) });
  const takeOut = (principalId: string) =>
    people.changeStanding({ workspaceId: "default", principalId }, { removed: true }, at(50), "operator");
  return { store, tasks, people, taskFolders, toolPolicy, start, add, takeOut };
}

describe("a chat of somebody who is taken out", () => {
  it("passes to whoever was added to it first and is still here, and stays with the others in it", async () => {
    const { store, tasks, start, add, takeOut } = await household();
    await start("leo", "home", { chatKind: "home" });
    await start("leo", "chat", { chatKind: "side", parentChatId: "home" });
    await add("chat", EVERYONE_AT_HOME, 20);
    await add("chat", "sam", 22);
    await add("chat", "nana", 21);
    await takeOut("nana");
    await takeOut("leo");
    const chat = await tasks.get("chat");
    expect(chat).toMatchObject({ principalId: "sam", members: [EVERYONE_AT_HOME] });
    // Beside a chat that is not theirs no more, and its first turn is still who asked it.
    expect([chat?.chatKind, chat?.parentChatId]).toEqual([undefined, undefined]);
    expect((await tasks.listAdmissions("chat")).map((admission) => admission.askedBy)).toEqual(["leo"]);
    expect(store.purgePerson(LEO, LATER)).toBe(true);
    expect((await tasks.get("chat"))?.principalId).toBe("sam");
    expect(await tasks.get("home")).toBeUndefined();
  });

  it("passes without the name they gave it and what they let it write", async () => {
    const { store, start, add, takeOut } = await household();
    const { chatReach } = store.asPort().repositories;
    for (const id of ["trip", "food"]) {
      await start("leo", id);
      await chatReach.name({ taskId: id, handle: id }, at(15));
      await add(id, "sam", 20);
    }
    await chatReach.permit({ from: { kind: "chat", id: "trip" }, to: { kind: "chat", id: "food" }, can: ["wake"] }, at(16));
    await takeOut("leo");
    expect(await chatReach.names()).toEqual([]);
    expect(await chatReach.permits()).toEqual([]);
  });

  it("passes to the main admin when everyone at home has it and nobody was named", async () => {
    const { tasks, start, add, takeOut } = await household();
    await start("leo", "chat");
    await add("chat", EVERYONE_AT_HOME, 20);
    await takeOut("leo");
    expect(await tasks.get("chat")).toMatchObject({ principalId: "operator", members: [EVERYONE_AT_HOME] });
  });

  it("goes with them when it is shared with nobody, or nobody in it is left", async () => {
    const { store, tasks, start, add, takeOut } = await household();
    await start("leo", "private");
    await start("leo", "chat");
    await add("chat", "sam", 20);
    await takeOut("sam");
    expect((await tasks.get("chat"))?.members).toBeUndefined();
    await takeOut("leo");
    expect((await tasks.get("chat"))?.principalId).toBe("leo");
    expect(store.purgePerson(LEO, LATER)).toBe(true);
    expect([await tasks.get("private"), await tasks.get("chat")]).toEqual([undefined, undefined]);
  });

  it("takes its workers along, and none of the folders or the leave its person gave it", async () => {
    const { store, tasks, taskFolders, toolPolicy, start, add, takeOut } = await household();
    await start("leo", "chat");
    await start("leo", "worker");
    await add("chat", "sam", 20);
    const db = store.handle;
    db.prepare(
      `INSERT INTO tavi_agent_delegation_admissions (workspace_id, principal_id, operation_key, worker_task_id, worker_agent_id, created_at, root_task_id, parent_task_id)
       VALUES ('default', 'leo', 'spawn', 'worker', 'agent', ?, NULL, 'chat')`, // recorded before roots were
    ).run(at(11));
    await taskFolders.write({
      taskId: "chat",
      workspaceId: "default",
      primaryKind: "host",
      primaryPath: "/home/leo/site",
      attachments: [],
      expectedRevision: 0,
      now: at(12),
    });
    await taskFolders.markTainted({ taskId: "chat", workspaceId: "default", now: at(13) });
    db.prepare(
      "INSERT INTO tavi_session_grants (grant_id, task_id, workspace_id, tool_id, grant_json, created_at) VALUES ('g', 'chat', 'default', 'web.fetch', '{}', ?), ('w', 'worker', 'default', 'web.fetch', '{}', ?)",
    ).run(at(13), at(13));
    await takeOut("leo");
    expect((await tasks.get("worker"))?.principalId).toBe("sam");
    expect(await taskFolders.get("chat")).toMatchObject({ primaryKind: "managed", attachments: [] });
    expect(await taskFolders.taintedAt("chat")).toBe(at(13));
    expect([...(await toolPolicy.listSessionGrants("chat")), ...(await toolPolicy.listSessionGrants("worker"))]).toEqual([]);
  });

  it("keeps a side chat's memory as its parent had it, and its spending", async () => {
    const { store, tasks, start, add, takeOut } = await household();
    await start("leo", "home", { chatKind: "home" });
    await start("leo", "off", { chatKind: "side", parentChatId: "home" });
    store.handle.prepare("INSERT INTO tavi_router_budget_totals VALUES ('default', 'leo', 'off', 700)").run();
    await add("off", "sam", 20);
    await tasks.setMemoryMode({ taskId: "home", mode: "off", now: at(21) });
    await takeOut("leo");
    expect((await tasks.get("off"))?.memoryMode).toBe("off");
    expect(store.handle.prepare("SELECT principal_id FROM tavi_router_budget_totals").pluck().all()).toEqual(["sam"]);
  });

  it("keeps the moment memory was turned back on beside it", async () => {
    const { tasks, start, add, takeOut } = await household();
    await start("leo", "home", { chatKind: "home" });
    await start("leo", "chat", { chatKind: "side", parentChatId: "home" });
    await add("chat", "sam", 20);
    await tasks.setMemoryMode({ taskId: "home", mode: "off", now: at(21) });
    await tasks.setMemoryMode({ taskId: "home", mode: "on", now: at(22) });
    await takeOut("leo");
    const chat = await tasks.get("chat");
    expect([chat?.memoryMode, chat?.memoryOnAt]).toEqual([undefined, at(22)]);
  });

  it("goes on without the turn of theirs that waited for somebody", async () => {
    const { store, tasks, start, add, takeOut } = await household();
    const { approvals } = store.asPort().repositories;
    await start("leo", "chat");
    await tasks.commitAdmission({
      admissionId: "admission-chat",
      taskId: "chat",
      state: "committed",
      result: { status: "waiting", finalText: "" },
    });
    await approvals.request({
      approvalId: "approval",
      taskId: "chat",
      admissionId: "admission-chat",
      toolId: "web.fetch",
      callId: "call",
      steps: 1,
      inputs: {},
      now: () => at(12),
    });
    await add("chat", "sam", 20);
    await takeOut("leo");
    expect(await tasks.get("chat")).toMatchObject({ principalId: "sam", status: "stopped" });
    expect((await approvals.get("approval"))?.state).toBe("cancelled");
    expect((await tasks.latestSettledAdmission("chat"))?.result?.status).toBe("stopped");
  });

  it("leaves a worker of theirs to the chat of somebody else's it works in", async () => {
    const { store, tasks, start, add, takeOut } = await household();
    await start("sam", "chat");
    await add("chat", "leo", 20);
    await start("leo", "worker");
    store.handle
      .prepare(
        `INSERT INTO tavi_agent_delegation_admissions (workspace_id, principal_id, operation_key, worker_task_id, worker_agent_id, created_at, root_task_id, parent_task_id)
         VALUES ('default', 'leo', 'spawn', 'worker', 'agent', ?, 'chat', 'chat')`,
      )
      .run(at(11));
    await takeOut("leo");
    expect((await tasks.get("worker"))?.principalId).toBe("sam");
    expect((await tasks.get("chat"))?.members).toBeUndefined();
  });
});

describe("sharing a chat", () => {
  it("waits for every turn of it and its workers, and adds all of the people or none", async () => {
    const { store, tasks, start } = await household();
    const share = (withWhom: readonly string[], by = "leo") => tasks.share({ taskId: "chat", by, with: withWhom, now: at(30) });
    const settle = (taskId: string, admissionId = `admission-${taskId}`) =>
      tasks.commitAdmission({ admissionId, taskId, state: "committed", result: over });
    await start("leo", "chat");
    expect(await share(["sam"])).toBe("busy");
    await settle("chat");
    // Its status says "completed" all through the next turn.
    await tasks.admit({
      workspaceId: "default",
      principalId: "leo",
      operationKey: "second",
      kind: "reply",
      intent: { prompt: "more" },
      checkpointNamespace: "",
      origin: "web",
      taskId: "chat",
      now: () => at(12),
      newTaskId: () => "unused",
      newThreadId: () => "unused",
      newAdmissionId: () => "second",
    });
    expect([await share(["sam"]), (await tasks.get("chat"))?.status]).toEqual(["busy", "completed"]);
    await tasks.setAdmissionState("second", "claimed");
    expect(await share(["sam"])).toBe("busy");
    await settle("chat", "second");
    await start("leo", "worker");
    store.handle
      .prepare(
        `INSERT INTO tavi_agent_delegation_admissions (workspace_id, principal_id, operation_key, worker_task_id, worker_agent_id, created_at, root_task_id, parent_task_id)
         VALUES ('default', 'leo', 'spawn', 'worker', 'agent', ?, 'chat', 'chat')`,
      )
      .run(at(13));
    expect(await share(["sam"])).toBe("busy");
    await settle("worker");
    expect([await share(["sam", "nobody"]), await share(["leo"]), await share(["leo"], "sam")]).toEqual(["nobody", "nobody", "not-theirs"]);
    expect((await tasks.get("chat"))?.members).toBeUndefined();
    expect(await share(["sam", EVERYONE_AT_HOME])).toBe("shared");
    expect((await tasks.get("chat"))?.members).toEqual(["sam", EVERYONE_AT_HOME]);
  });
});

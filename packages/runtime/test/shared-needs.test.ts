import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

/** Whom the chat list and the Center say a chat waits for, when others at home are in it. */

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const at = (minute: number): string => `2026-05-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

async function chat() {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { tasks, people, approvals, center } = store.asPort().repositories;
  for (const principalId of ["leo", "sam"])
    await people.add({ workspaceId: "default", principalId, name: principalId, role: "member", state: "active", now: at(0) });
  /** A turn `principalId` sends, left waiting on one call. */
  const ask = async (principalId: string, minute: number, taskId?: string) => {
    const admissionId = `admission-${minute}`;
    await tasks.admit({
      workspaceId: "default",
      principalId,
      operationKey: `key-${minute}`,
      kind: taskId === undefined ? "start" : "reply",
      intent: { prompt: "do it" },
      checkpointNamespace: "",
      origin: "web",
      now: () => at(minute),
      newTaskId: () => "chat",
      newThreadId: () => "thread",
      newAdmissionId: () => admissionId,
      ...(taskId === undefined ? {} : { taskId }),
    });
    await tasks.commitAdmission({ admissionId, taskId: "chat", state: "committed", result: { status: "waiting", finalText: "" } });
    await approvals.request({
      approvalId: `approval-${minute}`,
      taskId: "chat",
      admissionId,
      toolId: "files.write",
      callId: `call-${minute}`,
      steps: minute,
      inputs: {},
      now: () => at(minute),
    });
  };
  /** The chat as `principalId`'s list shows it: what waits for them, whom else it waits for, and their count of approvals. */
  const listOf = async (principalId: string | undefined) => {
    const [row] = store.listTaskSessions({ workspaceId: "default" }, principalId).rows;
    const inbox = store.listTaskSessions({ workspaceId: "default", needs: ["approval"] }, principalId).rows.length;
    const { counts } = await center.summary({
      workspaceId: "default",
      principalId: principalId ?? "operator",
      timezone: "UTC",
      days: 1,
      now: at(30),
      memoryProposals: 0,
      ...(principalId === undefined ? {} : { ownOnly: true }),
    });
    return { needs: row?.needs, own: row?.ownNeeds, waitsFor: row?.waitsFor, inbox, counted: counts.approvals };
  };
  const isListed = (principalId: string, taskIds: string[]): boolean =>
    store.listTaskSessions({ workspaceId: "default", taskIds }, principalId).rows.length > 0;
  return { tasks, ask, listOf, isListed };
}

describe("what a shared chat waits for", () => {
  it("is said on everybody's list, and needs only them", async () => {
    const { tasks, ask, listOf } = await chat();
    await ask("leo", 1);
    await tasks.addMember({ taskId: "chat", principalId: "sam", addedBy: "leo", addedAt: at(2) });
    const theirs = { needs: ["approval"], own: ["approval"], waitsFor: undefined, inbox: 1, counted: 1 };
    const others = { needs: [], own: [], inbox: 0, counted: 0 };
    expect([await listOf("leo"), await listOf("sam")]).toEqual([theirs, { ...others, waitsFor: "leo" }]);
    await tasks.removeMember("chat", "sam");
    // Nobody else in it: as before chats could be shared. The host's own list says every need.
    expect([await listOf("leo"), await listOf(undefined)]).toEqual([theirs, theirs]);
  });

  it("is read for one chat by its id, while the reader is in it", async () => {
    const { tasks, ask, isListed } = await chat();
    await ask("leo", 1);
    expect(isListed("sam", ["chat"])).toBe(false);
    await tasks.addMember({ taskId: "chat", principalId: "sam", addedBy: "leo", addedAt: at(2) });
    expect(isListed("sam", ["another", "chat"])).toBe(true);
    expect(isListed("sam", ["another"])).toBe(false);
    await tasks.removeMember("chat", "sam");
    expect(isListed("sam", ["chat"])).toBe(false);
  });

  it("is said on a chat whose turn somebody else sent", async () => {
    const { tasks, ask, listOf } = await chat();
    await ask("leo", 1);
    await tasks.commitAdmission({
      admissionId: "admission-1",
      taskId: "chat",
      state: "committed",
      result: { status: "completed", finalText: "" },
    });
    await tasks.addMember({ taskId: "chat", principalId: "sam", addedBy: "leo", addedAt: at(2) });
    await ask("sam", 3, "chat");
    expect([(await listOf("leo")).waitsFor, (await listOf("leo")).counted, (await listOf("sam")).needs]).toEqual(["sam", 0, ["approval"]]);
  });
});

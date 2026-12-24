import { EVERYONE_AT_HOME, turnPersonOf } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

/** Whose decision a task waits for, in a chat others at home are in. */

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const at = (minute: number): string => `2026-05-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

async function chat() {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { tasks, people, approvals, approvalInbox } = store.asPort().repositories;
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
  const waitsFor = async () => turnPersonOf((await tasks.get("chat")) ?? { principalId: "nobody" });
  const inboxOf = async (principalId: string) =>
    (await approvalInbox.pending({ workspaceId: "default", principalId, limit: 10 })).rows.map((row) => [row.steps, row.principalId]);
  return { tasks, people, ask, waitsFor, inboxOf };
}

describe("whose turn a chat waits on", () => {
  it("is whoever sent it, whose approvals and inbox it is in, until they are out of the chat", async () => {
    const { tasks, people, ask, waitsFor, inboxOf } = await chat();
    await ask("leo", 1);
    await tasks.addMember({ taskId: "chat", principalId: "sam", addedBy: "leo", addedAt: at(2) });
    expect([await waitsFor(), await inboxOf("sam")]).toEqual(["leo", []]);
    await ask("sam", 3, "chat");
    expect(await waitsFor()).toBe("sam");
    expect([await inboxOf("leo"), await inboxOf("sam")]).toEqual([[], [[3, "sam"]]]);
    await tasks.removeMember("chat", "sam");
    expect([await waitsFor(), await inboxOf("leo"), await inboxOf("sam")]).toEqual(["leo", [], []]);
    await tasks.addMember({ taskId: "chat", principalId: EVERYONE_AT_HOME, addedBy: "leo", addedAt: at(4) });
    expect(await waitsFor()).toBe("sam");
    await people.changeStanding({ workspaceId: "default", principalId: "sam" }, { removed: true }, at(5), "operator");
    // Nobody can finish what Sam asked, so it waits for nobody.
    expect([await waitsFor(), await inboxOf("leo")]).toEqual(["leo", []]);
  });
});

import { afterEach } from "vitest";

import { SqliteStore } from "../../src/persistence/store.js";

/** The stores of one test file, in memory, each closed after its test. */
export function memoryStores(): () => SqliteStore {
  const stores: SqliteStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });
  return () => {
    const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
    stores.push(store);
    return store;
  };
}

/** A minute of the one hour these tests happen in. */
export const at = (minute: number): string => `2026-05-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

/** A home Leo and Sam live in, and `ask`, by which one of them starts or goes on with its chat. */
export async function chatOfTwo(store: SqliteStore) {
  const { repositories } = store.asPort();
  const { tasks, people, approvals } = repositories;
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
  return { ...repositories, ask };
}

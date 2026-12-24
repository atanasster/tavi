import type { PersistencePort } from "@tavi/contracts";
import { describe, expect, it } from "vitest";
import { createOwnerReadMemos } from "../../src/runtime/read-memo.js";

/** The owner's memos of a turn's repeated reads, and the writes that drop them. */

function harness() {
  const reads = { settings: 0, delegations: 0, tasks: 0, people: 0 };
  let hub: string | undefined = "hub";
  let origin: string | undefined;
  let delegation: { readonly rootTaskId: string } | undefined;
  let listener: (operation: string, input: unknown) => void = () => {};
  const repositories = {
    workspaceSettings: {
      get: async (workspaceId: string) => ({ workspaceId, revision: ++reads.settings, settings: {} }),
      set: async () => ({}),
      list: async () => [],
    },
    agentDelegations: {
      getByWorkerTaskId: async () => {
        reads.delegations += 1;
        return delegation;
      },
      recordSpawn: async () => {},
    },
    tasks: {
      get: async (taskId: string) => {
        reads.tasks += 1;
        return origin === undefined ? undefined : { taskId, origin };
      },
    },
    people: {
      get: async (_workspaceId: string, principalId: string) => {
        reads.people += 1;
        return { principalId, role: principalId === "p-maya" ? "admin" : "member" };
      },
      list: async () => {
        reads.people += 1;
        return [{ principalId: "p-sam", state: "active", primary: false }];
      },
    },
  } as unknown as PersistencePort["repositories"];
  const memos = createOwnerReadMemos(
    {
      onSettled: (next) => {
        listener = next;
        return () => {};
      },
      getMeta: async () => hub,
    },
    repositories,
  );
  return {
    memos,
    reads,
    settle: (operation: string) => listener(operation, []),
    setHub: (next: string) => {
      hub = next;
    },
    setOrigin: (next: string) => {
      origin = next;
    },
    setDelegation: (next: { readonly rootTaskId: string }) => {
      delegation = next;
    },
  };
}

describe("createOwnerReadMemos", () => {
  it("knows who is an admin and who has an account until somebody's row changes or the hub is turned off", async () => {
    const { memos, reads, settle, setHub } = harness();
    const said = async () => [
      await memos.isAdmin("default", "p-sam"),
      await memos.isAdmin("default", "p-maya"),
      await memos.hasAccount("default", "p-sam"),
      await memos.hasAccount("default", "telegram-1"),
    ];
    expect(await said()).toEqual([false, true, true, false]);
    settle("repository.people.get");
    settle("repository.tasks.admit");
    await said();
    expect(reads.people).toBe(3);
    settle("repository.people.update");
    await said();
    expect(reads.people).toBe(6);
    setHub("solo");
    settle("store.setMeta");
    expect(await said()).toEqual([true, true, false, false]);
  });

  it("reads a workspace's settings once until a settings write settles", async () => {
    const { memos, reads, settle } = harness();
    await memos.workspaceSettings.get("default");
    await memos.workspaceSettings.get("default");
    settle("repository.workspaceSettings.get");
    settle("repository.tasks.admit");
    expect(reads.settings).toBe(1);
    settle("repository.workspaceSettings.set");
    expect((await memos.workspaceSettings.get("default")).revision).toBe(2);
  });

  it("keeps what each person reads apart, until one chooses for themself or the hub is turned on", async () => {
    const { memos, reads, settle } = harness();
    await memos.workspaceSettings.get("default");
    await memos.workspaceSettings.get("default", "p-sam");
    await memos.workspaceSettings.get("default", "p-sam");
    settle("repository.people.get");
    expect((await memos.workspaceSettings.get("default", "p-sam")).revision).toBe(2);
    for (const written of ["repository.people.update", "store.setMeta"]) {
      settle(written);
      const before = reads.settings;
      await memos.workspaceSettings.get("default", "p-sam");
      expect(reads.settings, written).toBe(before + 1);
    }
  });

  it("asks again for a delegation once a spawn is recorded: a chat with none may have gained one", async () => {
    const { memos, reads, settle, setDelegation } = harness();
    expect(await memos.agentDelegations.getByWorkerTaskId("task-1")).toBeUndefined();
    expect(await memos.agentDelegations.getByWorkerTaskId("task-1")).toBeUndefined();
    expect(reads.delegations).toBe(1);
    setDelegation({ rootTaskId: "root" });
    settle("repository.agentDelegations.recordSpawn");
    expect(await memos.agentDelegations.getByWorkerTaskId("task-1")).toEqual({ rootTaskId: "root" });
    expect(reads.delegations).toBe(2);
  });

  it("keeps a task's origin only once its row exists", async () => {
    const { memos, reads, setOrigin } = harness();
    expect(await memos.taskOrigin("task-1")).toBeUndefined();
    setOrigin("chat");
    expect(await memos.taskOrigin("task-1")).toBe("chat");
    expect(await memos.taskOrigin("task-1")).toBe("chat");
    expect(reads.tasks).toBe(2);
  });
});

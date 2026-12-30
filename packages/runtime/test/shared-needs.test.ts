import { describe, expect, it } from "vitest";

import { at, chatOfTwo, memoryStores } from "./support/household.js";

/** Whom the chat list and the Center say a chat waits for, when others at home are in it. */

const openStore = memoryStores();

async function chat() {
  const store = openStore();
  const { tasks, center, ask } = await chatOfTwo(store);
  /** The chat as `principalId`'s list shows it: what waits for them, whom else it waits for, and their count of approvals. */
  const listOf = async (principalId: string | undefined) => {
    const [row] = store.listTaskSessions({ workspaceId: "default" }, { reader: principalId }).rows;
    const inbox = store.listTaskSessions({ workspaceId: "default", needs: ["approval"] }, { reader: principalId }).rows.length;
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
    store.listTaskSessions({ workspaceId: "default", taskIds }, { reader: principalId }).rows.length > 0;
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

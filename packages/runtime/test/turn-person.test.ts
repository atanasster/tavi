import { EVERYONE_AT_HOME, turnPersonOf } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { at, chatOfTwo, memoryStores } from "./support/household.js";

/** Whose decision a task waits for, in a chat others at home are in. */

const openStore = memoryStores();

async function chat() {
  const store = openStore();
  const { tasks, people, approvalInbox, ask } = await chatOfTwo(store);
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

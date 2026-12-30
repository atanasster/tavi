import { afterEach, describe, expect, it } from "vitest";
import type { ChatNaming } from "@tavi/contracts";

import { SqliteStore } from "../src/persistence/store.js";

/** The picture a person gives a chat, and what a new one is called before its first message (`0063_chat_icon`). */

const AT = "2026-12-30T08:00:00.000Z";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const step of cleanup.splice(0).reverse()) step();
});

function opened() {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  cleanup.push(() => store.close());
  const { tasks, taskSummaries } = store.asPort().repositories;
  const send = async (id: string, options: { readonly chatName?: ChatNaming; readonly taskId?: string } = {}) =>
    (
      await tasks.admit({
        workspaceId: "default",
        principalId: "operator",
        operationKey: id,
        kind: options.taskId === undefined ? "start" : "reply",
        intent: { prompt: `prompt ${id}` },
        checkpointNamespace: "",
        origin: "ipc",
        ...options,
        now: () => AT,
        newTaskId: () => id,
        newThreadId: () => `thread-${id}`,
        newAdmissionId: () => `admission-${id}`,
      })
    ).task;
  const listed = async (id: string) => store.listTaskSessions({}).rows.find((row) => row.taskId === id);
  return { store, tasks, taskSummaries, send, listed };
}

describe("a chat's icon", () => {
  it("is none until its person gives it one, shows in the record and in the list, and is cleared again", async () => {
    const { tasks, taskSummaries, send, listed } = opened();
    expect(await send("trip")).not.toHaveProperty("icon");
    expect(await listed("trip")).not.toHaveProperty("icon");

    await taskSummaries.setIcon({ taskId: "trip", icon: { name: "travel", color: "blue" } });
    expect(await tasks.get("trip")).toMatchObject({ icon: { name: "travel", color: "blue" } });
    expect(await listed("trip")).toMatchObject({ icon: { name: "travel", color: "blue" } });

    await taskSummaries.setIcon({ taskId: "trip", icon: null });
    expect(await tasks.get("trip")).not.toHaveProperty("icon");
    expect(await listed("trip")).not.toHaveProperty("icon");
  });

  it("is refused for a chat that does not exist", () => {
    const { taskSummaries } = opened();
    expect(() => taskSummaries.setIcon({ taskId: "nope", icon: { name: "home", color: "green" } })).toThrow(/does not exist/);
  });

  it("reads as none when the name or the colour is one this build does not have", async () => {
    const { store, tasks, send, listed } = opened();
    await send("trip");
    store.handle.prepare("UPDATE tavi_tasks SET icon = 'dragon', icon_color = 'blue' WHERE task_id = 'trip'").run();
    expect(await tasks.get("trip")).not.toHaveProperty("icon");
    expect(await listed("trip")).not.toHaveProperty("icon");
  });
});

describe("what a new chat is called before its first message", () => {
  it("is saved with the chat as its person's own name, and is not a follow-up's to change", async () => {
    const { tasks, send, listed } = opened();
    await send("trip", { chatName: { title: "Rome in May", icon: { name: "travel", color: "orange" } } });
    expect(await tasks.get("trip")).toMatchObject({ title: "Rome in May", titleRenamed: true, icon: { name: "travel", color: "orange" } });
    expect(await listed("trip")).toMatchObject({ title: "Rome in May", titleSource: "reader" });

    await tasks.setAdmissionState("admission-trip", "committed");
    await send("later", { taskId: "trip", chatName: { title: "Something else" } });
    expect(await tasks.get("trip")).toMatchObject({ title: "Rome in May" });
  });
});

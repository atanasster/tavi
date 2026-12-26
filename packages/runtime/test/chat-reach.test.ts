import { NAMED_CHATS_MAX, type ChatEnd } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-03-01T01:00:00.000Z";
const chat = (id: string): ChatEnd => ({ kind: "chat", id });
const HALL: ChatEnd = { kind: "device", id: "hall" };

const opened = async (...ids: readonly string[]) => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { repositories } = store.asPort();
  const begun = async (taskId: string, principalId = "operator") => {
    await repositories.tasks.admit({
      workspaceId: "default",
      principalId,
      operationKey: `op-${taskId}`,
      kind: "start",
      intent: { prompt: "hi" },
      checkpointNamespace: "",
      newTaskId: () => taskId,
      newAdmissionId: () => `adm-${taskId}`,
      newThreadId: () => `thread-${taskId}`,
      now: () => AT,
    });
  };
  for (const id of ids) await begun(id);
  return { ...repositories, begun, handle: store.handle };
};
/** Why a call is refused, by its words' key. */
const refused = async (work: () => unknown): Promise<string | undefined> => {
  try {
    await work();
  } catch (error) {
    return (error as { readonly i18n?: { readonly key: string } }).i18n?.key ?? (error as { readonly code?: string }).code;
  }
  return "taken";
};

describe("what chats are called by each other", () => {
  it("is a word for each chat, its person's own, that can be changed and taken back", async () => {
    const { chatReach, begun } = await opened("t1", "t2");
    await begun("sams", "p-sam");
    await chatReach.name({ taskId: "t1", handle: "garden" }, AT);
    // Another person's chat may be called the same.
    await chatReach.name({ taskId: "sams", handle: "garden" }, AT);
    expect(await refused(async () => await chatReach.name({ taskId: "t2", handle: "garden" }, AT))).toBe("error.chats.taken");
    await chatReach.name({ taskId: "t1", handle: "allotment" }, AT);
    await chatReach.name({ taskId: "t2", handle: "garden" }, AT);
    expect(await chatReach.names("operator")).toEqual([
      { taskId: "t1", principalId: "operator", handle: "allotment", namedAt: AT },
      { taskId: "t2", principalId: "operator", handle: "garden", namedAt: AT },
    ]);
    await chatReach.name({ taskId: "t2", handle: null }, AT);
    expect((await chatReach.names()).map(({ taskId }) => taskId)).toEqual(["t1", "sams"]);
  });

  it("is never Home's, a device's, no word at all, a chat's that is not there, nor one too many", async () => {
    const ids = Array.from({ length: NAMED_CHATS_MAX + 1 }, (_, n) => `t${String(n)}`);
    const { chatReach, devices } = await opened(...ids);
    await devices.add({ id: "hall", handle: "hall", name: "Hall", area: null, about: null, approves: false }, AT);
    const naming = async (handle: string, taskId = "t0") => await refused(async () => await chatReach.name({ taskId, handle }, AT));
    expect(await naming("home")).toBe("error.chats.home");
    expect(await naming("hall")).toBe("error.chats.device");
    expect(await naming("The Garden")).not.toBe("taken");
    expect(await naming("garden", "gone")).toBe("error.task.notFound");
    expect(await chatReach.names()).toEqual([]);
    for (const [n, id] of ids.slice(0, NAMED_CHATS_MAX).entries()) await chatReach.name({ taskId: id, handle: `chat-${String(n)}` }, AT);
    expect(await naming("one-more", ids.at(-1))).toBe("error.chats.tooMany");
    // One that has a name already may take another.
    expect(await naming("another", "t0")).toBe("taken");
    // And a device takes no word of a chat's.
    const attic = { id: "attic", handle: "another", name: "Attic", area: null, about: null, approves: false };
    expect(await refused(async () => await devices.add(attic, AT))).toBe("error.hardware.handleTaken");
  });
});

describe("which chat may write to which", () => {
  it("is what was last said of each, one way, `send` with `wake`, and nothing for an empty one", async () => {
    const { chatReach, devices } = await opened("t1", "t2");
    await devices.add({ id: "hall", handle: "hall", name: "Hall", area: null, about: null, approves: false }, AT);
    expect(await chatReach.permit({ from: chat("t1"), to: chat("t2"), can: ["ask", "wake"] }, AT)).toMatchObject({
      can: ["send", "wake", "ask"],
    });
    await chatReach.permit({ from: chat("t1"), to: chat("t2"), can: ["ask", "ask"] }, AT);
    await chatReach.permit({ from: HALL, to: chat("t2"), can: ["send"] }, AT);
    expect(await chatReach.permits()).toEqual([
      { from: chat("t1"), to: chat("t2"), can: ["ask"] },
      { from: HALL, to: chat("t2"), can: ["send"] },
    ]);
    expect(await chatReach.permits(chat("t2"))).toEqual([]);
    await chatReach.permit({ from: chat("t1"), to: chat("t2"), can: [] }, AT);
    expect(await chatReach.permits(chat("t1"))).toEqual([]);
  });

  it("is never with itself, nor with one that is not there", async () => {
    const { chatReach } = await opened("t1");
    const permitting = async (to: ChatEnd) =>
      await refused(async () => await chatReach.permit({ from: chat("t1"), to, can: ["send"] }, AT));
    expect(await permitting(chat("t1"))).toBe("error.chats.itself");
    expect(await permitting(chat("gone"))).toBe("NOT_FOUND");
    expect(await permitting(HALL)).toBe("NOT_FOUND");
  });

  it("goes with either end", async () => {
    const { chatReach, devices, handle } = await opened("t1", "t2", "t3");
    await devices.add({ id: "hall", handle: "hall", name: "Hall", area: null, about: null, approves: false }, AT);
    await chatReach.name({ taskId: "t1", handle: "garden" }, AT);
    for (const [from, to] of [
      [chat("t1"), chat("t2")],
      [chat("t2"), chat("t1")],
      [HALL, chat("t2")],
      [chat("t2"), HALL],
      [chat("t2"), chat("t3")],
    ] as const)
      await chatReach.permit({ from, to, can: ["send"] }, AT);
    await devices.remove("hall", AT);
    handle.prepare("DELETE FROM tavi_admissions WHERE task_id = 't1'").run();
    handle.prepare("DELETE FROM tavi_tasks WHERE task_id = 't1'").run();
    expect(await chatReach.permits()).toEqual([{ from: chat("t2"), to: chat("t3"), can: ["send"] }]);
    expect(await chatReach.names()).toEqual([]);
  });
});

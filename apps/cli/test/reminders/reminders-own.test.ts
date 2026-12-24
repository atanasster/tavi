import { RemindersPayloadSchema } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { remindersCommand } from "../../src/features/reminders/owner.js";
import { SqliteStore } from "../support/database-fixture.js";
import { fixturePromptPolicy } from "../support/prompt-policy.js";

const directories = temporaryDirectories({ prefix: "tavi-reminders-own-" });
afterEach(() => directories.cleanup());

const NOW = "2026-10-01T10:00:00.000Z";

async function twoPeople() {
  const store = await SqliteStore.open({ databasePath: `${directories.create()}/tavi.sqlite` });
  const { repositories } = store.asPort();
  const task = async (taskId: string, principalId: string): Promise<void> => {
    await repositories.tasks.admit({
      prompt: fixturePromptPolicy,
      workspaceId: "default",
      principalId,
      operationKey: taskId,
      kind: "start",
      intent: { prompt: "go" },
      checkpointNamespace: "",
      newTaskId: taskId,
      newAdmissionId: `adm-${taskId}`,
      newThreadId: `thread-${taskId}`,
      now: NOW,
    });
  };
  await task("chat-ana", "ana");
  await task("chat-sam", "sam");
  /** Asks as one person's page, or as the host when none is named. */
  const as = (person?: string) => async (payload: Record<string, unknown>) =>
    (await remindersCommand(
      { repositories, principalOf: () => person ?? "ana", ownOnly: person !== undefined, now: () => new Date(NOW) },
      RemindersPayloadSchema.parse(payload),
    )) as { readonly ok: boolean; readonly result?: Record<string, unknown>; readonly error?: { readonly code: string } };
  return { store, repositories, as };
}

const reminder = (text: string) => ({ action: "create", text, when: { kind: "once", at: "2026-10-02T09:00:00Z" } });

describe("a signed-in person's reminders", () => {
  it("are the only ones they list, whoever the request names; the host lists everybody's", async () => {
    const { store, as } = await twoPeople();
    try {
      const [ana, sam, host] = [as("ana"), as("sam"), as()];
      expect(await ana(reminder("Ana's"))).toMatchObject({ result: { reminder: { principalId: "ana" } } });
      // A page cannot make one for somebody else.
      expect(await sam({ ...reminder("Sam's"), principalId: "ana" })).toMatchObject({ result: { reminder: { principalId: "sam" } } });
      await ana({ action: "todo-add", text: "Ana's to-do" });
      expect(await sam({ action: "todo-add", text: "Sam's to-do", principalId: "ana" })).toMatchObject({
        result: { todo: { principalId: "sam" } },
      });
      const texts = async (ask: typeof host, payload: Record<string, unknown>, key: string): Promise<unknown> =>
        ((await ask(payload)).result?.[key] as { text: string }[]).map((one) => one.text).sort();
      for (const named of [{}, { principalId: "ana" }]) {
        expect(await texts(sam, { action: "list", ...named }, "reminders")).toEqual(["Sam's"]);
        expect(await texts(sam, { action: "todos", ...named }, "todos")).toEqual(["Sam's to-do"]);
      }
      expect(await texts(sam, { action: "list", originTaskId: "chat-ana" }, "reminders")).toEqual([]);
      expect(await texts(host, { action: "list" }, "reminders")).toEqual(["Ana's", "Sam's"]);
      expect(await texts(host, { action: "todos" }, "todos")).toEqual(["Ana's to-do", "Sam's to-do"]);
    } finally {
      await store.close();
    }
  });

  it("are not found by another person, on any action", async () => {
    const { store, repositories, as } = await twoPeople();
    try {
      const [ana, sam] = [as("ana"), as("sam")];
      const made = (await ana(reminder("Ana's"))).result?.["reminder"] as { reminderId: string; updatedAt: string };
      const todo = (await ana({ action: "todo-add", text: "Ana's to-do" })).result?.["todo"] as { todoId: string };
      const { reminderId } = made;
      const tries: Record<string, unknown>[] = [
        { action: "get", reminderId },
        { action: "update", reminderId, expectedUpdatedAt: made.updatedAt, text: "Changed" },
        { action: "cancel", reminderId },
        { action: "pause", reminderId },
        { action: "resume", reminderId },
        { action: "snooze", reminderId, minutes: 10 },
        { action: "acknowledge", reminderId, fireAt: "2026-10-02T09:00:00Z" },
        { action: "fires", reminderId },
        { action: "todo-update", todoId: todo.todoId, status: "done" },
        { action: "todo-remove", todoId: todo.todoId },
        { ...reminder("In Ana's chat"), originTaskId: "chat-ana" },
        { ...reminder("A copy"), copyOf: reminderId },
      ];
      for (const payload of tries)
        expect(await sam(payload), JSON.stringify(payload)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(await repositories.reminders.get(reminderId)).toMatchObject({ text: "Ana's", status: "active" });
      expect(await repositories.reminders.getTodo(todo.todoId)).toMatchObject({ status: "open" });
    } finally {
      await store.close();
    }
  });

  it("are the only fires they see", async () => {
    const { store, repositories, as } = await twoPeople();
    try {
      await as("ana")(reminder("Ana's"));
      await as("sam")(reminder("Sam's"));
      const later = "2026-10-02T09:00:01.000Z";
      expect((await repositories.reminders.claimDue({ now: later, limit: 10 })).claimed).toHaveLength(2);
      const seen = async (person?: string): Promise<unknown> =>
        ((await as(person)({ action: "fires" })).result?.["fires"] as { text: string }[]).map((fire) => fire.text).sort();
      expect(await seen("sam")).toEqual(["Sam's"]);
      expect(await seen()).toEqual(["Ana's", "Sam's"]);
    } finally {
      await store.close();
    }
  });
});

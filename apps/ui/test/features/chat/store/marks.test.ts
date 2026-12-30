import type { TaskListRow } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createCanvasStore } from "../../../../src/features/chat/store/store.js";
import type { CanvasClient } from "../../../../src/features/chat/store/types.js";
import { taskRow } from "../../../support/rows.js";

/** Pins, archive and read marks as the page's store sends them: shown at once, and held to what the owner then lists. */

const listed = (taskId: string, marks: Partial<TaskListRow> = {}): TaskListRow =>
  taskRow(taskId, taskId, { place: { kind: "chat", id: taskId }, ...marks });

/** An owner that lists `rows`, and `archived` apart, and answers a mark as `answers` says. */
async function opened(rows: readonly TaskListRow[], archived: readonly TaskListRow[] = []) {
  const owner = { rows, answers: true };
  const asked: Record<string, unknown>[] = [];
  const client = {
    request: async (command: string, payload: unknown) => {
      const input = payload as Record<string, unknown>;
      asked.push({ command, ...input });
      if (command === "ui-preferences")
        return owner.answers ? { ok: true, result: { marked: 1 } } : { ok: false, error: { code: "NOT_FOUND", message: "gone" } };
      if (command !== "tasks" || input["action"] !== "list") return { ok: true, result: {} };
      const answer =
        input["needs"] !== undefined || input["chatKinds"] !== undefined ? [] : input["archived"] === "only" ? archived : owner.rows;
      return { ok: true, result: { action: "list", rows: answer, truncated: false } };
    },
    onState: () => () => undefined,
    state: () => "ready",
    close: () => undefined,
  } as unknown as CanvasClient;
  const store = createCanvasStore(client, { workspaceId: "default", principal: "operator" } as Parameters<typeof createCanvasStore>[1]);
  await store.loadSessions();
  const row = (taskId: string) => store.getSnapshot().directory?.rows.find((one) => one.taskId === taskId);
  return { store, owner, row, asked, marks: () => asked.filter(({ command }) => command === "ui-preferences") };
}

describe("a mark set on this page", () => {
  it("names the places, and is shown before the owner answers", async () => {
    const { store, row, marks } = await opened([listed("trip", { archived: true, unread: true }), listed("other")]);
    const saved = store.mark([row("trip")!], { pinned: true, read: true, upTo: "2026-09-20T00:00:00.000Z" });
    // Pinning brings back what was archived.
    expect(row("trip")).toMatchObject({ pinned: true });
    expect(row("trip")).not.toHaveProperty("archived");
    expect(row("trip")).not.toHaveProperty("unread");
    expect(row("other")).toEqual(listed("other"));
    expect(await saved).toBe(true);
    expect(marks()).toEqual([
      {
        command: "ui-preferences",
        action: "mark",
        workspaceId: "default",
        places: [{ kind: "chat", id: "trip" }],
        change: { pinned: true, read: true, upTo: "2026-09-20T00:00:00.000Z" },
      },
    ]);
    store.dispose();
  });

  it("unpins what it archives", async () => {
    const { store, owner, row } = await opened([listed("trip", { pinned: true })]);
    owner.rows = [listed("trip", { archived: true })];
    await store.mark([row("trip")!], { archived: true });
    expect(row("trip")).toMatchObject({ archived: true });
    expect(row("trip")).not.toHaveProperty("pinned");
    store.dispose();
  });

  it("is taken back when the owner refuses it", async () => {
    const { store, owner, row } = await opened([listed("trip")]);
    owner.answers = false;
    expect(await store.mark([row("trip")!], { pinned: true })).toBe(false);
    expect(row("trip")).not.toHaveProperty("pinned");
    store.dispose();
  });
});

describe("a list with nothing in it", () => {
  it("says whether that is because every chat is archived", async () => {
    const archived = await opened([], [listed("old", { archived: true })]);
    expect(archived.store.getSnapshot().directory).toMatchObject({ rows: [], allArchived: true });
    archived.store.dispose();
    const none = await opened([]);
    expect(none.store.getSnapshot().directory).not.toHaveProperty("allArchived");
    // A search that finds nothing asks no more.
    const before = none.asked.length;
    await none.store.loadSessions({ query: "nothing", archived: "no" });
    expect(none.asked.slice(before).filter((one) => one["archived"] === "only")).toEqual([]);
    none.store.dispose();
  });
});

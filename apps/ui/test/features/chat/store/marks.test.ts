import { SIDEBAR_MARK_LIMIT, type SidebarDevice, type SidebarPlace, type TaskListRow } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createCanvasStore } from "../../../../src/features/chat/store/store.js";
import type { CanvasClient } from "../../../../src/features/chat/store/types.js";
import { sidebarAnswer, taskRow } from "../../../support/rows.js";

/** Pins, archive and read marks as the page's store sends them: shown at once, and held to what the owner then lists. */

const listed = (taskId: string, marks: Partial<TaskListRow> = {}): TaskListRow =>
  taskRow(taskId, taskId, { place: { kind: "chat", id: taskId }, ...marks });

const LAMP: SidebarDevice = { id: "lamp", name: "Lamp", connected: true };
const place = (id: string, kind: SidebarPlace["kind"] = "chat"): SidebarPlace => ({ kind, id });

/** An owner that lists `rows` and a lamp, and answers a mark or a layout as `answers` says. */
async function opened(rows: readonly TaskListRow[]) {
  const owner: { rows: readonly TaskListRow[]; answers: boolean; refusesAfter?: number; held?: Promise<void> } = { rows, answers: true };
  const asked: Record<string, unknown>[] = [];
  const client = {
    request: async (command: string, payload: unknown) => {
      const input = payload as Record<string, unknown>;
      asked.push({ command, ...input });
      if (command === "ui-preferences") {
        await owner.held;
        return owner.answers && asked.filter((one) => one["command"] === command).length <= (owner.refusesAfter ?? Infinity)
          ? { ok: true, result: { marked: 1 } }
          : { ok: false, error: { code: "NOT_FOUND", message: "gone" } };
      }
      return { ok: true, result: sidebarAnswer(owner.rows, { devices: [LAMP] }) };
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
    const saved = store.mark([place("trip")], { pinned: true, read: true, upTo: "2026-09-20T00:00:00.000Z" });
    // Pinning brings back what was archived.
    expect(row("trip")).toMatchObject({ pinned: true });
    expect(row("trip")).not.toHaveProperty("archived");
    expect(row("trip")).not.toHaveProperty("unread");
    expect(row("other")).toMatchObject(listed("other"));
    expect(await saved).toBe(1);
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

  it("asks for as many places at a time as the owner takes", async () => {
    const { store, marks } = await opened([listed("trip")]);
    const many = Array.from({ length: SIDEBAR_MARK_LIMIT + 1 }, (_, n) => place(`c${String(n)}`));
    expect(await store.mark(many, { archived: true })).toBe(many.length);
    expect(marks().map(({ places }) => (places as unknown[]).length)).toEqual([SIDEBAR_MARK_LIMIT, 1]);
    store.dispose();
  });

  it("unpins what it archives", async () => {
    const { store, owner, row } = await opened([listed("trip", { pinned: true })]);
    owner.rows = [listed("trip", { archived: true })];
    await store.mark([place("trip")], { archived: true });
    expect(row("trip")).toMatchObject({ archived: true });
    expect(row("trip")).not.toHaveProperty("pinned");
    store.dispose();
  });

  it("is taken back when the owner refuses it", async () => {
    const { store, owner, row } = await opened([listed("trip")]);
    owner.answers = false;
    expect(await store.mark([place("trip")], { pinned: true })).toBe(0);
    expect(row("trip")).not.toHaveProperty("pinned");
    store.dispose();
  });

  it("says how many were kept where the owner refuses halfway", async () => {
    const { store, owner, marks } = await opened([listed("trip")]);
    const many = Array.from({ length: SIDEBAR_MARK_LIMIT + 1 }, (_, at) => place(`c${at}`));
    owner.refusesAfter = 1;
    expect(await store.mark(many, { archived: true })).toBe(SIDEBAR_MARK_LIMIT);
    expect(marks()).toHaveLength(2);
    store.dispose();
  });

  it("waits for the one set before it, and the list is read once the last is kept", async () => {
    const { store, asked, marks, owner } = await opened([listed("trip")]);
    let answer = (): void => undefined;
    owner.held = new Promise((resolve) => {
      answer = resolve;
    });
    const before = asked.length;
    const both = [store.mark([place("trip")], { archived: true }), store.mark([place("trip")], { archived: false })];
    await Promise.resolve();
    await Promise.resolve();
    expect(marks().map(({ change }) => change)).toEqual([{ archived: true }]);
    answer();
    await Promise.all(both);
    expect(asked.slice(before).map(({ command, change }) => change ?? command)).toEqual([{ archived: true }, { archived: false }, "tasks"]);
    store.dispose();
  });
});

describe("a device hidden from the list", () => {
  it("is hidden at once, and shown again when it is pinned", async () => {
    const { store } = await opened([]);
    const lamp = () => store.getSnapshot().directory?.sidebar?.devices[0];
    const hidden = store.mark([place("lamp", "device")], { archived: true });
    expect(lamp()).toMatchObject({ archived: true });
    await hidden;
    // As the owner has it, which this one says nothing of.
    expect(lamp()).toEqual(LAMP);
    void store.mark([place("lamp", "device")], { archived: true });
    void store.mark([place("lamp", "device")], { pinned: true });
    expect(lamp()).toEqual({ ...LAMP, pinned: true });
    store.dispose();
  });
});

describe("the list's arrangement", () => {
  it("is shown at once and kept with the owner, and taken back when that is refused", async () => {
    const { store, owner, marks } = await opened([]);
    const layout = () => store.getSnapshot().directory?.sidebar?.layout;
    const saved = store.arrange({ folded: ["mine"] });
    expect(layout()).toEqual({ folded: ["mine"] });
    expect(await saved).toBe(true);
    expect(marks()).toEqual([{ command: "ui-preferences", action: "layout", workspaceId: "default", layout: { folded: ["mine"] } }]);
    owner.answers = false;
    expect(await store.arrange({ hidden: ["shared"] })).toBe(false);
    expect(layout()).toEqual({});
    store.dispose();
  });

  it("is not undone by a list asked for before it", async () => {
    const { store } = await opened([listed("trip")]);
    const before = store.loadSessions();
    const saved = store.arrange({ byRoom: false });
    await before;
    expect(store.getSnapshot().directory?.sidebar?.layout).toEqual({ byRoom: false });
    await saved;
    store.dispose();
  });
});

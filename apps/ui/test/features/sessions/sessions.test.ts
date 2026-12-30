import { describe, expect, it } from "vitest";
import { directoryGroup, groupHeading, directoryLayout, sessionFilters } from "../../../src/features/sessions/sessions.js";
import type { TaskListRow } from "@tavi/contracts";

describe("session search and groups", () => {
  it("parses prefixes and keeps ordinary keywords", () => {
    expect(sessionFilters("origin:schedule broken report status:failed")).toEqual({
      origin: ["schedule"],
      status: ["failed"],
      query: "broken report",
    });
    expect(() => sessionFilters("status:bogus")).toThrow(/Unknown status/);
  });
  it("prioritizes needs even on a finished task, then groups completion dates", () => {
    expect(directoryGroup({ status: "completed", needs: ["review"] } as TaskListRow, "UTC")).toBe("Needs you");
    expect(directoryGroup({ status: "completed", needs: [], updatedAt: "2026-09-20T00:00:00Z" } as unknown as TaskListRow, "UTC")).toBe(
      "Completed · 2026-09-20",
    );
  });
  it("groups a completed session by its day in the workspace zone, not UTC's", () => {
    const late = { status: "completed", needs: [], updatedAt: "2026-09-19T23:30:00Z" } as unknown as TaskListRow;
    // 23:30 UTC is 01:30 the next day in Berlin, and 19:30 the same day in New York.
    expect(directoryGroup(late, "Europe/Berlin")).toBe("Completed · 2026-09-20");
    expect(directoryGroup(late, "America/New_York")).toBe("Completed · 2026-09-19");
  });
  it("gives a stopped chat a heading of its own: a stop is not a completion", () => {
    const stopped = { status: "stopped", needs: [], updatedAt: "2026-09-20T10:00:00Z" } as unknown as TaskListRow;
    expect(directoryGroup(stopped, "UTC")).toBe("Stopped · 2026-09-20");
    expect(directoryGroup({ ...stopped, needs: ["approval"] }, "UTC")).toBe("Needs you");
  });
  it("files a failed chat under a heading of its own, not under Completed (SER8 UI-39)", () => {
    const failed = { status: "failed", needs: [], updatedAt: "2026-09-20T10:00:00Z" } as unknown as TaskListRow;
    expect(directoryGroup(failed, "UTC")).toBe("Failed · 2026-09-20");
    expect(groupHeading("Failed · 2026-09-20")).toBe("Failed · 2026-09-20");
  });
  const row = (taskId: string, extra: Partial<TaskListRow> = {}): TaskListRow =>
    ({ taskId, status: "completed", needs: [], updatedAt: "2026-09-20T10:00:00Z", title: taskId, ...extra }) as unknown as TaskListRow;
  it("orders stopped chats among the days, newest first, stopped before completed on one day", () => {
    const layout = directoryLayout(
      [
        row("old-stop", { status: "stopped", updatedAt: "2026-09-18T10:00:00Z" }),
        row("done", { updatedAt: "2026-09-20T10:00:00Z" }),
        row("stop", { status: "stopped", updatedAt: "2026-09-20T09:00:00Z" }),
        row("older-done", { updatedAt: "2026-09-19T10:00:00Z" }),
        row("going", { status: "working" }),
        row("asks", { needs: ["question"] }),
      ],
      false,
      "UTC",
    );
    expect(layout.sections.map((section) => section.label)).toEqual([
      "Needs you",
      "Working",
      "Stopped · 2026-09-20",
      "Completed · 2026-09-20",
      "Completed · 2026-09-19",
      "Stopped · 2026-09-18",
    ]);
  });
  it("lists a run that needs the reader under Needs you, not Activity", () => {
    const layout = directoryLayout(
      [
        row("home", { chatKind: "home", principalId: "alice" }),
        row("fire", { chatKind: "run", needs: ["approval"] }),
        row("done-run", { chatKind: "run" }),
      ],
      true,
      "UTC",
      "alice",
    );
    expect(layout.sections.map((section) => [section.label, section.rows.map((item) => item.taskId)])).toEqual([
      ["Home", ["home"]],
      ["Needs you", ["fire"]],
      ["Activity", ["done-run"]],
    ]);
  });
  it("pins the reader's Home on top as an ordinary chat, under no Home heading, with chat.home off", () => {
    const rows = [
      row("chat-a", { updatedAt: "2026-09-21T10:00:00Z" }),
      row("home", { chatKind: "home", principalId: "alice", title: "Home" }),
      row("bob-home", { chatKind: "home", principalId: "bob" }),
    ];
    const layout = directoryLayout(rows, false, "UTC", "alice");
    expect(layout.sections.map((section) => [section.kind, section.rows.map((item) => item.taskId)])).toEqual([
      ["pinned", ["home"]],
      ["status", ["chat-a"]],
      ["status", ["bob-home"]],
    ]);
    expect(layout.sections.some((section) => section.label === "Home")).toBe(false);
    // Without knowing whose it is, no Home is pinned.
    expect(directoryLayout(rows, false, "UTC").sections.every((section) => section.kind === "status")).toBe(true);
  });
});

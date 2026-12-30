import { SIDEBAR_CHAT_SECTIONS, type TaskListRow, type TaskSidebarResult } from "@tavi/contracts";

/** The owner's answer to `tasks sidebar` for `rows`, each in the section it names or the reader's own chats, with `extra`. */
export function sidebarOf(rows: readonly (Pick<TaskListRow, "taskId"> & Partial<TaskListRow>)[], extra: Partial<TaskSidebarResult> = {}) {
  const listed = rows.map(
    (row): TaskListRow => ({
      workspaceId: "default",
      status: "completed",
      origin: "web",
      title: `${row.taskId} title`,
      createdAt: "2026-10-04T08:00:00Z",
      updatedAt: "2026-10-04T09:00:00Z",
      needs: [],
      counts: { admissions: 1, tools: null },
      section: "mine",
      place: { kind: "chat", id: row.taskId },
      ...row,
    }),
  );
  const waiting = listed.filter((row) => row.needs.length > 0).map((row) => row.taskId);
  const sections = Object.fromEntries(
    SIDEBAR_CHAT_SECTIONS.map((section) => {
      const own = listed.filter((row) => row.section === section && row.pinned !== true);
      return [section, { first: own.map((row) => row.taskId), total: own.length, needs: 0, unread: 0 }];
    }),
  ) as TaskSidebarResult["sections"];
  const home = listed.find((row) => row.section === "home")?.taskId;
  const answer: TaskSidebarResult = {
    action: "sidebar",
    rows: listed,
    ...(home === undefined ? {} : { home }),
    pinned: listed.filter((row) => row.pinned === true).map((row) => row.taskId),
    sections,
    needs: waiting,
    needsTotal: waiting.length,
    archived: 0,
    devices: [],
    layout: {},
    ...extra,
  };
  return answer;
}

import type { ToolCard, TranscriptEntry } from "@tavi/client/browser";
import {
  SIDEBAR_CHAT_SECTIONS,
  SIDEBAR_FIRST,
  type Idea,
  type SidebarChatSection,
  type TaskListRow,
  type TaskSidebarResult,
} from "@tavi/contracts";

import type { CanvasState } from "../../src/features/chat/store/types.js";

/** The rows the canvas's view tests show, each built from the few fields a test sets. */

/** The ideas' clock: when every idea `idea` builds was made. */
export const IDEA_AT = "2026-10-19T10:00:00.000Z";

/** An active idea for `key` (its category the key's first part), with `overrides`. */
export const idea = (key: string, overrides: Partial<Idea> = {}): Idea => ({
  id: `id-${key}`,
  workspaceId: "default",
  runId: "run-1",
  providerId: "tavi.ideasagent",
  key,
  category: key.split(".")[0] as Idea["category"],
  icon: "💡",
  title: `I can help with ${key}`,
  pitch: `A pitch for ${key}.`,
  label: key,
  prompt: `Help me with ${key}.`,
  basis: [{ kind: "general", ref: "general" }],
  uses: [{ capability: "web", approval: false }],
  score: 0.5,
  status: "active",
  pinned: false,
  shownRuns: 0,
  createdAt: IDEA_AT,
  updatedAt: IDEA_AT,
  expiresAt: "2026-11-19T10:00:00.000Z",
  ...overrides,
});

/** A settled web chat in the sidebar's list, titled `title`, with `extra`. */
export const taskRow = (taskId: string, title: string, extra: Partial<TaskListRow> = {}): TaskListRow => ({
  taskId,
  workspaceId: "default",
  status: "completed",
  origin: "web",
  title,
  createdAt: "2026-10-04T08:00:00Z",
  updatedAt: "2026-10-04T09:00:00Z",
  needs: [],
  counts: { admissions: 1, tools: null },
  ...extra,
});

/** A completed `sandbox.run` card in a transcript, on call `callId`, with `over`. */
export const toolCard = (callId: string, over: Partial<ToolCard> = {}): ToolCard => ({
  kind: "tool",
  key: callId,
  attemptId: "a",
  callId,
  toolName: "sandbox.run",
  status: "completed",
  ...over,
});

/** A transcript's text block `key`, saying `body`. */
export const textEntry = (key: string, body: string): TranscriptEntry => ({ kind: "text", key, attemptId: "a", blockId: key, text: body });

/** The section the owner would name for a row that names none. */
const sectionOf = (row: TaskListRow): NonNullable<TaskListRow["section"]> =>
  row.section ??
  (row.chatKind === "home"
    ? "home"
    : row.deviceChat === true
      ? "devices"
      : row.chatKind === "run"
        ? "automatic"
        : row.members !== undefined
          ? "shared"
          : row.conversationHome !== undefined
            ? "people"
            : "mine");

/** The owner's answer to `tasks sidebar` for `rows`, each in its section, with `extra`. */
export function sidebarAnswer(rows: readonly TaskListRow[], extra: Partial<TaskSidebarResult> = {}): TaskSidebarResult {
  const listed = rows.map((row) => ({ ...row, section: sectionOf(row), place: row.place ?? { kind: "chat" as const, id: row.taskId } }));
  const shown = listed.filter((row) => row.archived !== true || row.needs.length > 0);
  const waiting = listed.filter((row) => row.needs.length > 0).map((row) => row.taskId);
  const home = shown.find((row) => row.section === "home")?.taskId;
  const listOf = (section: SidebarChatSection) => {
    const own = shown.filter((row) => row.section === section && row.pinned !== true);
    return {
      first: own.slice(0, SIDEBAR_FIRST[section]).map((row) => row.taskId),
      total: own.length,
      needs: own.filter((row) => row.needs.length > 0).length,
      unread: own.filter((row) => row.unread === true).length,
    };
  };
  return {
    action: "sidebar",
    rows: listed,
    ...(home === undefined ? {} : { home }),
    pinned: shown.filter((row) => row.pinned === true && row.section !== "home").map((row) => row.taskId),
    sections: Object.fromEntries(SIDEBAR_CHAT_SECTIONS.map((section) => [section, listOf(section)])) as TaskSidebarResult["sections"],
    needs: waiting,
    needsTotal: waiting.length,
    archived: listed.length - shown.length,
    devices: [],
    layout: {},
    ...extra,
  };
}

/** The page's list once it has read `sidebarAnswer(rows, extra)`. */
export function listing(rows: readonly TaskListRow[], extra: Partial<TaskSidebarResult> = {}): NonNullable<CanvasState["directory"]> {
  const { action: _action, rows: listed, ...sidebar } = sidebarAnswer(rows, extra);
  const waiting = new Set(sidebar.needs);
  return { rows: listed, needs: listed.filter((row) => waiting.has(row.taskId)), sidebar, needsTruncated: false, loading: false };
}

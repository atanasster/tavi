import {
  SidebarLayoutSchema,
  TOPIC_CONVERSATION_SEPARATOR,
  type FormerSidebarMarks,
  type SidebarChange,
  type SidebarLayout,
  type SidebarOwner,
  type SidebarPlace,
  type SidebarPlaceKind,
} from "@tavi/contracts";

import type { SidebarRepositoryPort } from "../internal-contracts.js";
import { SIDEBAR_MARKS_MIGRATION } from "../migrations.js";
import { parseJsonColumn } from "../json-column.js";
import type { Database } from "../sqlite-loader.js";

/** The device whose chat task `t` is, as `deviceOfChat` reads it from the chat's key; NULL for any other. */
export const DEVICE_OF_CHAT_SQL = (t: string): string =>
  `CASE WHEN ${t}.chat_kind IS NULL AND ${t}.operation_key GLOB 'device:?*:?*' AND length(${t}.operation_key) - length(replace(${t}.operation_key, ':', '')) = 2
    THEN substr(${t}.operation_key, 8, instr(substr(${t}.operation_key, 8), ':') - 1) END`;

/** The chats of device `id`, newest first: what follows `SELECT …`. */
const CHATS_OF_DEVICE_SQL = (workspaceId: string, id: string): string =>
  `FROM tavi_tasks d WHERE d.workspace_id = ${workspaceId} AND d.operation_key GLOB 'device:*' AND d.operation_key > 'device:' || ${id} || ':'
    AND d.operation_key < 'device:' || ${id} || ';' AND ${DEVICE_OF_CHAT_SQL("d")} = ${id} ORDER BY d.created_at DESC, d.task_id DESC`;

/** Whether `c` is the chat a channel's conversation goes on in: never the owner's local connection, or a forum's topic. */
export const IS_OPEN_CONVERSATION_SQL = (c: string): string =>
  `${c}.active = 1 AND substr(${c}.connection_id, 1, 6) <> 'local-' AND instr(${c}.external_conversation_id, '${TOPIC_CONVERSATION_SEPARATOR}') = 0`;

/** The chat each device speaks in now, for a query that reads every chat: `PLACE_SQL` alone looks each one's up among its device's. */
export const DEVICE_CHATS_NOW_CTE = `device_chats_now(task_id) AS MATERIALIZED (SELECT task_id FROM (
    SELECT d.task_id, row_number() OVER (PARTITION BY d.workspace_id, ${DEVICE_OF_CHAT_SQL("d")} ORDER BY d.created_at DESC, d.task_id DESC) AS nth
    FROM tavi_tasks d WHERE d.operation_key GLOB 'device:*' AND ${DEVICE_OF_CHAT_SQL("d")} IS NOT NULL) WHERE nth = 1)`;

/**
 * The place task `t` is in now, as `<kind>:<id>` (`SidebarPlaceSchema`): its device while that is served and it is the
 * newest chat there, the conversation it goes on in, the routine or schedule whose run it is; else itself. With
 * `chatsNow`, by the query's own `DEVICE_CHATS_NOW_CTE`.
 */
export const PLACE_SQL = (t: string, { chatsNow = false }: { readonly chatsNow?: boolean } = {}): string => `COALESCE(
    (SELECT 'device:' || x.id FROM (SELECT ${DEVICE_OF_CHAT_SQL(t)} AS id) x
      WHERE EXISTS (SELECT 1 FROM tavi_devices v WHERE v.id = x.id) AND ${t}.task_id ${
        chatsNow
          ? "IN (SELECT task_id FROM device_chats_now)"
          : `= (SELECT d.task_id ${CHATS_OF_DEVICE_SQL(`${t}.workspace_id`, "x.id")} LIMIT 1)`
      }),
    CASE WHEN ${t}.origin = 'messaging' AND ${t}.chat_kind IS NULL THEN (SELECT 'conversation:' || c.place_id
      FROM tavi_messaging_conversation_tasks c WHERE c.task_id = ${t}.task_id AND ${IS_OPEN_CONVERSATION_SQL("c")} ORDER BY c.created_at LIMIT 1) END,
    (SELECT 'routine:' || rr.routine_id FROM tavi_routine_runs rr WHERE rr.task_id = ${t}.task_id AND rr.workspace_id = ${t}.workspace_id
      ORDER BY rr.claimed_at, rr.run_id LIMIT 1),
    CASE WHEN ${t}.origin = 'schedule' THEN 'schedule:' || ${t}.origin_schedule_id END,
    'chat:' || ${t}.task_id)`;

/** Whether task `t` is a conversation's chat from before its `/new`, which nobody writes in any more. */
export const IS_ENDED_CONVERSATION_SQL = (t: string): string =>
  `(${t}.origin IS 'messaging' AND EXISTS (SELECT 1 FROM tavi_messaging_conversation_tasks c WHERE c.task_id = ${t}.task_id)
    AND NOT EXISTS (SELECT 1 FROM tavi_messaging_conversation_tasks c WHERE c.task_id = ${t}.task_id AND c.active = 1))`;

/** Since when a chat nobody marked counts as unread: the day marks came to the database. */
export const UNREAD_SINCE_SQL = `(SELECT applied_at FROM tavi_schema_migrations WHERE migration_id = '${SIDEBAR_MARKS_MIGRATION}')`;

/** The kind and the id of a place said as `PLACE_SQL` says it. */
export const placeOf = (said: string): SidebarPlace => {
  const at = said.indexOf(":");
  return { kind: said.slice(0, at) as SidebarPlaceKind, id: said.slice(at + 1) };
};

/** The chat each kind of place shows, bound `@workspaceId` and `@id`. */
const CHAT_IN: Readonly<Record<SidebarPlaceKind, string>> = {
  chat: "SELECT task_id FROM tavi_tasks WHERE workspace_id = @workspaceId AND task_id = @id",
  device: `SELECT d.task_id ${CHATS_OF_DEVICE_SQL("@workspaceId", "@id")} LIMIT 1`,
  conversation: `SELECT c.task_id FROM tavi_messaging_conversation_tasks c JOIN tavi_tasks t ON t.task_id = c.task_id
    WHERE c.place_id = @id AND c.active = 1 AND t.workspace_id = @workspaceId LIMIT 1`,
  routine: `SELECT rr.task_id FROM tavi_routine_runs rr WHERE rr.workspace_id = @workspaceId AND rr.routine_id = @id AND rr.task_id IS NOT NULL
    ORDER BY rr.claimed_at DESC, rr.run_id DESC LIMIT 1`,
  schedule: `SELECT task_id FROM tavi_tasks WHERE workspace_id = @workspaceId AND origin_schedule_id = @id ORDER BY created_at DESC, task_id DESC LIMIT 1`,
};

/** What each person pinned, archived and read in the sidebar, and how they have it laid out. */
export class SqliteSidebarRepository implements SidebarRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  /** As they arranged it. One that is damaged is as if they had not: the list is worth more, and the next one replaces it. */
  layout({ workspaceId, principalId }: SidebarOwner): SidebarLayout {
    const row = this.#db()
      .prepare("SELECT layout_json FROM tavi_sidebar_layout WHERE workspace_id = ? AND principal_id = ?")
      .get(workspaceId, principalId) as { readonly layout_json: string } | undefined;
    if (row === undefined) return {};
    try {
      return parseJsonColumn(SidebarLayoutSchema, row.layout_json, "tavi_sidebar_layout.layout_json");
    } catch {
      return {};
    }
  }

  setLayout({ workspaceId, principalId }: SidebarOwner, layout: SidebarLayout, now: string): void {
    this.#db()
      .prepare(
        `INSERT INTO tavi_sidebar_layout (workspace_id, principal_id, layout_json, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (workspace_id, principal_id) DO UPDATE SET layout_json = excluded.layout_json, updated_at = excluded.updated_at`,
      )
      .run(workspaceId, principalId, JSON.stringify(SidebarLayoutSchema.parse(layout)), now);
  }

  mark({ workspaceId, principalId }: SidebarOwner, places: readonly SidebarPlace[], change: SidebarChange, now: string): void {
    const { pinned, archived, read, upTo = now } = change;
    const set = [
      // What is pinned is in sight, and what is put away is not: the later word holds.
      ...(pinned === undefined ? [] : [pinned ? "pinned_at = COALESCE(pinned_at, @now)" : "pinned_at = NULL"]),
      ...(archived === undefined ? [] : [archived ? "archived_at = COALESCE(archived_at, @now)" : "archived_at = NULL"]),
      ...(pinned === true && archived === undefined ? ["archived_at = NULL"] : []),
      ...(archived === true && pinned === undefined ? ["pinned_at = NULL"] : []),
      // A page that was behind takes nothing back of what was read since.
      ...(read === undefined ? [] : read ? ["seen_at = max(COALESCE(seen_at, ''), @upTo)", "unread_at = NULL"] : ["unread_at = @now"]),
    ];
    this.#transaction(() => {
      const db = this.#db();
      const add = db.prepare(
        "INSERT INTO tavi_sidebar_marks (workspace_id, principal_id, kind, subject_id) VALUES (@workspaceId, @principalId, @kind, @id) ON CONFLICT DO NOTHING",
      );
      const update = db.prepare(
        `UPDATE tavi_sidebar_marks SET ${set.join(", ")} WHERE workspace_id = @workspaceId AND principal_id = @principalId AND kind = @kind AND subject_id = @id`,
      );
      for (const { kind, id } of places) {
        add.run({ workspaceId, principalId, kind, id });
        update.run({
          workspaceId,
          principalId,
          kind,
          id,
          ...(set.some((one) => one.includes("@now")) ? { now } : {}),
          ...(read === true ? { upTo } : {}),
        });
      }
    });
  }

  chatIn(workspaceId: string, { kind, id }: SidebarPlace): string | undefined {
    return this.#db().prepare(CHAT_IN[kind]).pluck().get({ workspaceId, id }) as string | undefined;
  }

  takeOver({ workspaceId, principalId }: SidebarOwner, { pins, archived, seen }: FormerSidebarMarks, now: string): void {
    this.#transaction(() => {
      const db = this.#db();
      const place = db.prepare(`SELECT ${PLACE_SQL("t")} FROM tavi_tasks t WHERE t.workspace_id = ? AND t.task_id = ?`).pluck();
      const marks = new Map<string, { pinnedAt: string | null; archivedAt: string | null; seenAt: string | null }>();
      const on = (
        taskId: string,
        change: (mark: { pinnedAt: string | null; archivedAt: string | null; seenAt: string | null }) => void,
      ) => {
        // Nothing where the chat is gone.
        const said = place.get(workspaceId, taskId) as string | undefined;
        if (said === undefined) return;
        const mark = marks.get(said) ?? { pinnedAt: null, archivedAt: null, seenAt: null };
        change(mark);
        marks.set(said, mark);
      };
      for (const taskId of pins) on(taskId, (mark) => void (mark.pinnedAt = now));
      for (const taskId of archived)
        on(taskId, (mark) => {
          if (mark.pinnedAt === null) mark.archivedAt = now;
        });
      for (const [taskId, at] of Object.entries(seen))
        on(taskId, (mark) => void (mark.seenAt = (mark.seenAt ?? "") > at ? mark.seenAt : at));
      const add = db.prepare(
        `INSERT INTO tavi_sidebar_marks (workspace_id, principal_id, kind, subject_id, pinned_at, archived_at, seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      );
      for (const [said, mark] of marks) {
        const { kind, id } = placeOf(said);
        // One run put away is no word on the routine's next ones.
        const archivedAt = kind === "routine" || kind === "schedule" ? null : mark.archivedAt;
        add.run(workspaceId, principalId, kind, id, mark.pinnedAt, archivedAt, mark.seenAt);
      }
    });
  }
}

import {
  EVERYONE_AT_HOME,
  TURN_STOPPED_MESSAGE,
  type AdmissionOutcome,
  type AgentWaitOutcome,
  type PersonRef,
  type ShareChatInput,
  type ShareChatResult,
} from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";

import type { Database } from "../sqlite-loader.js";

/**
 * What becomes of the chats of somebody who is taken out, in the transaction that takes them out: a chat they shared
 * stays with the people in it, so it passes to whoever was added to it first and is still here, or, shared with
 * everyone at home and nobody by name, to the main admin. One shared with nobody stays theirs and goes as the rest of
 * theirs does. They leave every chat they were added to.
 */
export function passSharedChats(db: Database, ref: PersonRef): void {
  const { workspaceId, principalId } = ref;
  const shared = db
    .prepare(
      "SELECT task_id FROM tavi_tasks t WHERE workspace_id = ? AND principal_id = ? AND task_id IN (SELECT task_id FROM tavi_chat_members)",
    )
    .pluck()
    .all(workspaceId, principalId) as string[];
  for (const taskId of shared) {
    const heir = heirOf(db, workspaceId, taskId);
    if (heir !== undefined) passChat(db, ref, taskId, heir);
  }
  db.prepare(
    "DELETE FROM tavi_chat_members WHERE principal_id = ? AND task_id IN (SELECT task_id FROM tavi_tasks WHERE workspace_id = ?)",
  ).run(principalId, workspaceId);
  // A worker of theirs in a chat of somebody else's goes on being that chat's.
  for (const { worker, owner } of db
    .prepare(
      `SELECT d.worker_task_id AS worker, r.principal_id AS owner FROM tavi_agent_delegation_admissions d
         JOIN tavi_tasks r ON r.task_id = coalesce(d.root_task_id, d.parent_task_id)
        WHERE d.workspace_id = ? AND d.principal_id = ? AND r.principal_id <> d.principal_id`,
    )
    .all(workspaceId, principalId) as { readonly worker: string; readonly owner: string }[])
    passTask(db, ref, worker, owner);
  stopTurnsOf(db, ref);
}

/**
 * What a turn of somebody who is out waits for, in the chats that go on without them: over, as if it was stopped. It
 * goes on as whoever asked it, who may do nothing here any more, so nobody else could finish it either.
 */
function stopTurnsOf(db: Database, { workspaceId, principalId }: PersonRef): void {
  const waiting = db
    .prepare(
      `SELECT a.task_id AS taskId, a.admission_id AS admissionId FROM tavi_tasks t
         JOIN tavi_admissions a ON a.rowid = (SELECT rowid FROM tavi_admissions WHERE task_id = t.task_id AND result IS NOT NULL
              AND state <> 'refused' ORDER BY created_at DESC, rowid DESC LIMIT 1)
        WHERE t.workspace_id = ? AND t.status = 'waiting' AND t.principal_id <> ? AND a.asked_by = ?`,
    )
    .all(workspaceId, principalId, principalId) as { readonly taskId: string; readonly admissionId: string }[];
  const now = nowTimestamp();
  const stopped: AdmissionOutcome = {
    status: "stopped",
    finalText: TURN_STOPPED_MESSAGE,
    error: { code: "STOPPED", message: TURN_STOPPED_MESSAGE },
  };
  const unanswered: AgentWaitOutcome = { kind: "cancelled" };
  for (const { taskId, admissionId } of waiting) {
    db.prepare("UPDATE tavi_approvals SET state = 'cancelled', decided_at = ?, updated_at = ? WHERE task_id = ? AND state = 'pending'").run(
      now,
      now,
      taskId,
    );
    db.prepare(
      "UPDATE tavi_agent_wait_intents SET state = 'settled', settled_outcome_json = ?, settled_at = ? WHERE task_id = ? AND state <> 'settled'",
    ).run(JSON.stringify(unanswered), now, taskId);
    db.prepare("UPDATE tavi_admissions SET result = ?, updated_at = ? WHERE admission_id = ?").run(
      JSON.stringify(stopped),
      now,
      admissionId,
    );
    db.prepare("UPDATE tavi_tasks SET status = 'stopped', updated_at = ? WHERE task_id = ?").run(now, taskId);
  }
}

/** Who a shared chat passes to: the first named person in it who has an account, else the main admin when everyone is. */
function heirOf(db: Database, workspaceId: string, taskId: string): string | undefined {
  return db
    .prepare(
      `SELECT p.principal_id FROM tavi_chat_members m
         JOIN tavi_people p ON p.workspace_id = @workspaceId AND (p.state = 'active' OR p.is_primary = 1)
          AND (p.principal_id = m.principal_id OR (m.principal_id = '${EVERYONE_AT_HOME}' AND p.is_primary = 1))
        WHERE m.task_id = @taskId ORDER BY m.principal_id = '${EVERYONE_AT_HOME}', m.added_at, m.rowid LIMIT 1`,
    )
    .pluck()
    .get({ workspaceId, taskId }) as string | undefined;
}

function passChat(db: Database, from: PersonRef, taskId: string, heir: string): void {
  for (const id of [taskId, ...workersOf(db, taskId)]) {
    passTask(db, from, id, heir);
    // What they allowed in it went with them.
    db.prepare("DELETE FROM tavi_session_grants WHERE task_id = ?").run(id);
  }
  keepMemoryMode(db, taskId);
  // It was opened beside a chat that stays with the one who goes: nothing of that one is this chat's any more.
  db.prepare("UPDATE tavi_tasks SET chat_kind = NULL, parent_chat_id = NULL WHERE task_id = ?").run(taskId);
  // Nor are the folders of the computer they gave it. That its own folder is tainted stays.
  db.prepare(
    "UPDATE tavi_task_folders SET primary_kind = 'managed', primary_path = NULL, attachments_json = '[]', revision = revision + 1 WHERE task_id = ?",
  ).run(taskId);
  db.prepare("DELETE FROM tavi_chat_members WHERE task_id = ? AND principal_id = ?").run(taskId, heir);
}

/** The workers of a chat; one recorded before its root was is found by the task that set it to work. */
const workersOf = (db: Database, taskId: string): readonly string[] =>
  db
    .prepare("SELECT worker_task_id FROM tavi_agent_delegation_admissions WHERE coalesce(root_task_id, parent_task_id) = ?")
    .pluck()
    .all(taskId) as string[];

/**
 * A side chat follows its parents' memory live. Before it stops being one, what holds for it now becomes its own: the
 * stricter mode, and the latest moment memory was turned back on, so nothing said while it was off is ever kept.
 */
function keepMemoryMode(db: Database, taskId: string): void {
  db.prepare(
    `WITH RECURSIVE chain(id, parent, mode, on_at, hops) AS (
       SELECT task_id, parent_chat_id, memory_mode, memory_on_at, 0 FROM tavi_tasks WHERE task_id = @taskId
       UNION ALL
       SELECT p.task_id, p.parent_chat_id, p.memory_mode, p.memory_on_at, c.hops + 1 FROM chain c JOIN tavi_tasks p ON p.task_id = c.parent
        WHERE c.hops <= 32
     )
     UPDATE tavi_tasks SET
       memory_mode = (SELECT CASE WHEN max(mode IS 'private') THEN 'private' WHEN max(mode IS 'off') OR max(hops) > 32 THEN 'off' END FROM chain),
       memory_on_at = (SELECT max(on_at) FROM chain)
     WHERE task_id = @taskId`,
  ).run({ taskId });
}

/** A task of theirs is `heir`'s from now on; the turns it had so far stay the ones of who asked them. */
function passTask(db: Database, from: PersonRef, taskId: string, heir: string): void {
  db.prepare("UPDATE tavi_admissions SET asked_by = ? WHERE task_id = ? AND asked_by IS NULL").run(from.principalId, taskId);
  // An operation key is its own person's: under another, one of theirs could be the same.
  db.prepare("UPDATE tavi_tasks SET principal_id = ?, operation_key = NULL WHERE task_id = ? AND principal_id = ?").run(
    heir,
    taskId,
    from.principalId,
  );
  db.prepare(
    `UPDATE tavi_agent_delegation_admissions SET principal_id = @heir, operation_key = operation_key || ':' || worker_task_id
      WHERE worker_task_id = @taskId AND principal_id = @from`,
  ).run({ heir, taskId, from: from.principalId });
  // What it spent stays spent: its budget does not start again with its new person.
  db.prepare(
    "UPDATE tavi_router_budget_totals SET principal_id = @heir WHERE workspace_id = @workspaceId AND principal_id = @from AND task_key = @taskId",
  ).run({ heir, taskId, from: from.principalId, workspaceId: from.workspaceId });
}

/**
 * Add people to a chat of `by`'s, all or none. A turn begun as its person's own may know what their memory says, so a
 * chat nobody else is in yet is `busy` until every turn of it, and of its workers, is over, one still queued included.
 */
export function shareChat(db: Database, { taskId, by, with: people, now }: ShareChatInput): ShareChatResult {
  const task = db
    .prepare("SELECT workspace_id AS workspaceId, status FROM tavi_tasks WHERE task_id = ? AND principal_id = ? AND status <> 'cancelled'")
    .get(taskId, by) as { readonly workspaceId: string; readonly status: string } | undefined;
  if (task === undefined) return "not-theirs";
  const here = db.prepare(
    "SELECT 1 FROM tavi_people WHERE workspace_id = ? AND principal_id = ? AND principal_id <> ? AND (state = 'active' OR is_primary = 1)",
  );
  if (people.some((id) => id !== EVERYONE_AT_HOME && here.get(task.workspaceId, id, by) === undefined)) return "nobody";
  const shared = db.prepare("SELECT 1 FROM tavi_chat_members WHERE task_id = ? LIMIT 1").get(taskId) !== undefined;
  if (!shared && [taskId, ...workersOf(db, taskId)].some((id) => atWork(db, id))) return "busy";
  const add = db.prepare("INSERT OR IGNORE INTO tavi_chat_members (task_id, principal_id, added_by, added_at) VALUES (?, ?, ?, ?)");
  for (const id of people) add.run(taskId, id, by, now);
  return "shared";
}

/** Whether a turn of a task is queued, runs, or waits for somebody. A task's status alone says so only of its first. */
const atWork = (db: Database, taskId: string): boolean =>
  db
    .prepare(
      `SELECT 1 FROM tavi_tasks t WHERE t.task_id = ? AND (t.status IN ('admitted', 'waiting') OR EXISTS
         (SELECT 1 FROM tavi_admissions a WHERE a.task_id = t.task_id AND a.state IN ('pending', 'claimed') AND a.result IS NULL))`,
    )
    .get(taskId) !== undefined;

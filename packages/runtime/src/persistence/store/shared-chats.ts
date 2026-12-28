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
import { lastAskerSql, outsiderSql } from "./turn-person.js";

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
 * What somebody who is taken out waits for, in the chats that go on without them, and what of theirs is still to begin
 * in any, is over.
 */
function stopTurnsOf(db: Database, ref: PersonRef): void {
  const theirs = db
    .prepare(
      `SELECT t.task_id FROM tavi_tasks t
        WHERE t.workspace_id = @workspaceId AND ((t.status = 'waiting' AND t.principal_id <> @principalId AND ${lastAskerSql("t")} = @principalId)
          OR EXISTS (SELECT 1 FROM tavi_admissions a WHERE a.task_id = t.task_id AND a.state = 'pending' AND a.result IS NULL
            AND COALESCE(a.asked_by, t.principal_id) = @principalId)
          OR EXISTS (SELECT 1 FROM tavi_chat_steers s WHERE s.task_id = t.task_id AND s.state IN ('pending', 'claimed')
            AND COALESCE(s.asked_by, t.principal_id) = @principalId))`,
    )
    .pluck()
    .all({ workspaceId: ref.workspaceId, principalId: ref.principalId }) as string[];
  for (const taskId of theirs) endForOutsiders(db, taskId);
}

/**
 * Take somebody out of a chat; false when they were not in it. What they, or everyone at home, asked in it and is still
 * to begin, or waits for them, is over, in its workers too: it could go on only as somebody who is not there. One that
 * runs is the owner's to stop (`outsidersTurns`).
 */
export function leaveChat(db: Database, taskId: string, principalId: string): boolean {
  if (db.prepare("DELETE FROM tavi_chat_members WHERE task_id = ? AND principal_id = ?").run(taskId, principalId).changes === 0)
    return false;
  for (const id of [taskId, ...workersOf(db, taskId)]) endForOutsiders(db, id);
  return true;
}

/** The tasks of a workspace where a turn runs that whoever sent it may take no more. */
export const outsidersTurns = (db: Database, workspaceId: string): readonly string[] =>
  db
    .prepare(
      `SELECT DISTINCT a.task_id FROM tavi_admissions a JOIN tavi_tasks t ON t.task_id = a.task_id
        WHERE a.state = 'claimed' AND a.result IS NULL AND t.workspace_id = ? AND ${outsiderSql("t", "COALESCE(a.asked_by, t.principal_id)")}`,
    )
    .pluck()
    .all(workspaceId) as string[];

const STOPPED: AdmissionOutcome = {
  status: "stopped",
  finalText: TURN_STOPPED_MESSAGE,
  error: { code: "STOPPED", message: TURN_STOPPED_MESSAGE },
};

/** Ends what a task holds of whoever may take no turn in it any more: what they wrote and no turn has read, and a turn that waits. */
function endForOutsiders(db: Database, taskId: string): void {
  db.prepare(
    `DELETE FROM tavi_chat_steers WHERE steer_id IN (SELECT s.steer_id FROM tavi_chat_steers s JOIN tavi_tasks t ON t.task_id = s.task_id
      WHERE s.task_id = ? AND s.state IN ('pending', 'claimed') AND ${outsiderSql("t", "COALESCE(s.asked_by, t.principal_id)")})`,
  ).run(taskId);
  // Refused, as a turn that never began: whose turn ran last stays as it was.
  db.prepare(
    `UPDATE tavi_admissions SET state = 'refused', result = ?, updated_at = ? WHERE admission_id IN
      (SELECT a.admission_id FROM tavi_admissions a JOIN tavi_tasks t ON t.task_id = a.task_id
        WHERE a.task_id = ? AND a.state = 'pending' AND a.result IS NULL AND ${outsiderSql("t", "COALESCE(a.asked_by, t.principal_id)")})`,
  ).run(JSON.stringify(STOPPED), nowTimestamp(), taskId);
  const waits = db.prepare(
    `SELECT 1 FROM tavi_tasks t WHERE t.task_id = ? AND t.status = 'waiting' AND ${outsiderSql("t", lastAskerSql("t"))}`,
  );
  if (waits.get(taskId) !== undefined) stopWaiting(db, taskId);
}

/** Ends the turn a task waits in, as if it was stopped: nobody else can finish it, since it goes on as whoever asked. */
function stopWaiting(db: Database, taskId: string): void {
  const now = nowTimestamp();
  const unanswered: AgentWaitOutcome = { kind: "cancelled" };
  db.prepare("UPDATE tavi_approvals SET state = 'cancelled', decided_at = ?, updated_at = ? WHERE task_id = ? AND state = 'pending'").run(
    now,
    now,
    taskId,
  );
  db.prepare(
    "UPDATE tavi_agent_wait_intents SET state = 'settled', settled_outcome_json = ?, settled_at = ? WHERE task_id = ? AND state <> 'settled'",
  ).run(JSON.stringify(unanswered), now, taskId);
  db.prepare(
    `UPDATE tavi_admissions SET result = ?, updated_at = ? WHERE rowid = (SELECT rowid FROM tavi_admissions
      WHERE task_id = ? AND result IS NOT NULL AND state <> 'refused' ORDER BY created_at DESC, rowid DESC LIMIT 1)`,
  ).run(JSON.stringify(STOPPED), now, taskId);
  db.prepare("UPDATE tavi_tasks SET status = 'stopped', updated_at = ? WHERE task_id = ?").run(now, taskId);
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
  // What it was called was their word for it, and what it may write where theirs to say.
  db.prepare("DELETE FROM tavi_chat_names WHERE task_id = ?").run(taskId);
  db.prepare("DELETE FROM tavi_chat_permits WHERE from_kind = 'chat' AND from_id = ?").run(taskId);
  // Nor does a device that spoke for them leave anything in it.
  db.prepare("DELETE FROM tavi_device_rules WHERE to_chat = ?").run(taskId);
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
export function keepMemoryMode(db: Database, taskId: string): void {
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
  // A device speaks for its person alone: it leaves nothing where others read.
  db.prepare("DELETE FROM tavi_device_rules WHERE to_chat = ?").run(taskId);
  return "shared";
}

/**
 * Whether a turn of a task is queued, runs, or waits for somebody, or is about to begin on what one of its workers
 * found or another chat wrote; a message that waits for its next turn begins none. A task's status alone says so only of
 * its first turn.
 */
const atWork = (db: Database, taskId: string): boolean =>
  db
    .prepare(
      `SELECT 1 FROM tavi_tasks t WHERE t.task_id = ? AND (t.status IN ('admitted', 'waiting') OR EXISTS
         (SELECT 1 FROM tavi_admissions a WHERE a.task_id = t.task_id AND a.state IN ('pending', 'claimed') AND a.result IS NULL)
         OR EXISTS (SELECT 1 FROM tavi_agent_mailbox m WHERE m.recipient_task_id = t.task_id AND m.delivery_state = 'pending'
           AND (m.chat_json IS NULL OR json_extract(m.chat_json, '$.wakes') = 1)))`,
    )
    .get(taskId) !== undefined;

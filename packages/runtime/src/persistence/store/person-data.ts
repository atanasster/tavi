import { TaviError, type PersonRef } from "@tavi/contracts";

import { noteErasure } from "../erasure.js";
import type { Database } from "../sqlite-loader.js";
import { ARTIFACT_PERSON_SQL, eraseArtifacts } from "./artifacts.js";
import type { StoreContext } from "./context.js";
import { PERSON_MEMORY_ROWS, personMemory, type PersonMemoryRecord } from "./memory.js";

/**
 * What the database holds of one person: which rows of which table are theirs,
 * for an export that gives all of it and for the purge that erases it. A table
 * that is not in `PERSON_ROWS` is the household's or the host's. A turn
 * somebody took in another person's chat is that chat's: it is not in their
 * copy, and stays when they are erased.
 */

/** Rows under a person's own principal; every condition here is bound `@workspaceId` and `@principalId`. */
const OWN = "workspace_id = @workspaceId AND principal_id = @principalId";
const chosen = (column: string, table: string): string => `(SELECT ${column} FROM ${table} WHERE ${OWN})`;
const CHATS = chosen("task_id", "tavi_tasks");
const THREADS = chosen("thread_id", "tavi_tasks");
const ROUTINES = chosen("routine_id", "tavi_routines");
const RUNS = `(SELECT run_id FROM tavi_routine_runs WHERE routine_id IN ${ROUTINES})`;
const SCHEDULES = chosen("schedule_id", "tavi_schedules");
const REMINDERS = chosen("reminder_id", "tavi_reminders");
const inChat = `task_id IN ${CHATS}`;
const byRun = `run_id IN ${CHATS}`;
const inThread = `thread_id IN ${THREADS}`;
const ofRoutine = `routine_id IN ${ROUTINES}`;
const ofRun = `run_id IN ${RUNS}`;

/** Each table's rows that are a person's. The tables others are found through come last, for a purge goes in this order. */
export const PERSON_ROWS = {
  tavi_admissions: inChat,
  tavi_agent_delegation_admissions: OWN,
  tavi_agent_mailbox: `sender_task_id IN ${CHATS} OR recipient_task_id IN ${CHATS}`,
  tavi_agent_revisions: OWN,
  tavi_agent_wait_intents: inChat,
  tavi_approval_events: inChat,
  tavi_approval_links: inChat,
  tavi_approval_round_deliveries: inChat,
  tavi_approval_rounds: inChat,
  tavi_approvals: inChat,
  tavi_browser_visits: `session_id IN (SELECT session_id FROM tavi_browser_sessions WHERE ${inChat})`,
  tavi_browser_sessions: inChat,
  tavi_cancellations: inChat,
  tavi_chat_instructions: inChat,
  // Who theirs are shared with, and the ones of others they were added to.
  tavi_chat_members: `${inChat} OR (principal_id = @principalId AND task_id IN (SELECT task_id FROM tavi_tasks WHERE workspace_id = @workspaceId))`,
  tavi_chat_names: inChat,
  tavi_chat_permits: `(from_kind = 'chat' AND from_id IN ${CHATS}) OR (to_kind = 'chat' AND to_id IN ${CHATS})`,
  tavi_chat_steers: inChat,
  tavi_checkpoint_blobs: inThread,
  tavi_checkpoint_receipts: inChat,
  tavi_context_projections: inChat,
  tavi_device_rules: `to_chat IN ${CHATS}`,
  tavi_effects: inChat,
  tavi_executions: inChat,
  tavi_gate_observations: inChat,
  tavi_heartbeat_instructions: OWN,
  tavi_heartbeat_items: OWN,
  tavi_heartbeat_signals: OWN,
  tavi_heartbeat_ticks: OWN,
  tavi_heartbeats: OWN,
  tavi_invites: OWN,
  tavi_memory_marks: inChat,
  tavi_memory_prompts: OWN,
  tavi_messaging_conversation_tasks: inChat,
  tavi_messaging_identity_bindings: OWN,
  tavi_messaging_inbound_activity: "workspace_id = @workspaceId AND sender_principal_id = @principalId",
  tavi_need_deliveries: inChat,
  tavi_pending_reject_reasons: OWN,
  // Of the one workspace that devices and chat apps are served in.
  tavi_place_purposes: "principal_id = @principalId",
  tavi_permits: "holder_kind = 'person' AND holder_id = @principalId",
  tavi_plugin_hook_events: inChat,
  tavi_provider_attempt_requests: byRun,
  tavi_provider_attempts: byRun,
  tavi_provider_operations: byRun,
  tavi_reminder_fires: `reminder_id IN ${REMINDERS}`,
  tavi_reports: `${byRun} OR ${ofRun}`,
  tavi_router_budget_totals: OWN,
  tavi_router_configurations: OWN,
  tavi_router_decisions: inChat,
  tavi_routine_attempts: ofRun,
  tavi_routine_blob_refs: ofRoutine,
  tavi_routine_commands: OWN,
  tavi_routine_conversations: OWN,
  tavi_routine_coverage: ofRun,
  tavi_routine_delivery_jobs: ofRun,
  tavi_routine_delivery_targets: OWN,
  tavi_routine_details: ofRoutine,
  tavi_routine_quality: OWN,
  tavi_routine_evaluations: ofRoutine,
  tavi_routine_events: ofRoutine,
  tavi_routine_grants: OWN,
  tavi_routine_operations: OWN,
  tavi_routine_revisions: ofRoutine,
  tavi_routine_sources: ofRun,
  tavi_routine_staging: ofRun,
  tavi_routine_standing_answers: ofRoutine,
  tavi_routine_state: ofRoutine,
  tavi_routine_triggers: ofRoutine,
  tavi_schedule_fires: `schedule_id IN ${SCHEDULES}`,
  tavi_session_grants: inChat,
  tavi_sidebar_layout: OWN,
  tavi_sidebar_marks: OWN,
  tavi_sign_ins: OWN,
  tavi_skill_rollout_allowlist: inChat,
  tavi_skill_uses: inChat,
  tavi_tainted_host_writes: inChat,
  tavi_task_findings: inChat,
  tavi_task_folders: inChat,
  tavi_task_memory_use: inChat,
  tavi_task_prompt_pins: inChat,
  tavi_task_prompt_snapshots: inChat,
  tavi_task_routes: inChat,
  tavi_task_tool_calls: inChat,
  tavi_tool_disclosures: inChat,
  tavi_tool_rules: OWN,
  tavi_transcript_entries: inChat,
  tavi_chat_notices: inChat,
  checkpoints: inThread,
  writes: inThread,
  tavi_artifacts: `workspace_id = @workspaceId AND artifact_id IN (SELECT a.artifact_id FROM tavi_artifacts a WHERE a.workspace_id = @workspaceId AND ${ARTIFACT_PERSON_SQL} = @principalId)`,
  tavi_routine_runs: ofRoutine,
  tavi_schedules: OWN,
  tavi_routines: OWN,
  tavi_reminders: OWN,
  ...PERSON_MEMORY_ROWS,
  tavi_tasks: OWN,
  tavi_people: OWN,
} as const satisfies Readonly<Record<string, string>>;

/** The person's rows of each table this database has, for reading. */
export function personTables(db: Database): readonly { readonly table: string; readonly where: string }[] {
  const here = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { readonly name: string }[]).map((row) => row.name),
  );
  return Object.entries(PERSON_ROWS).flatMap(([table, where]) => (here.has(table) ? [{ table, where }] : []));
}

const idsOf = (db: Database, sql: string, ref: PersonRef): readonly string[] =>
  (db.prepare(sql).pluck().all({ workspaceId: ref.workspaceId, principalId: ref.principalId }) as string[]).map(String);

export interface PersonBelongings {
  readonly taskIds: readonly string[];
  readonly memory: readonly PersonMemoryRecord[];
}

/** What a purge takes away through its own services first: the chats, and the memory not forgotten yet. */
export function personBelongings(store: StoreContext, ref: PersonRef): PersonBelongings {
  return {
    taskIds: idsOf(store.handle, `SELECT task_id FROM tavi_tasks WHERE ${OWN} ORDER BY created_at, task_id`, ref),
    memory: personMemory(store.handle, ref),
  };
}

/**
 * Erase a removed person: every row of theirs, their files with their bodies,
 * and they themselves, all or nothing. Nothing for somebody who was not taken
 * out, or not by `before`: false then. Refused while any memory of theirs is not
 * forgotten.
 */
export function purgePerson(store: StoreContext, ref: PersonRef, before: string): boolean {
  const db = store.handle;
  const bound = { workspaceId: ref.workspaceId, principalId: ref.principalId };
  return store.transaction(() => {
    const due = db.prepare(`SELECT 1 FROM tavi_people WHERE ${OWN} AND is_primary = 0 AND state = 'removed' AND removed_at <= @before`);
    if (due.get({ ...bound, before }) === undefined) return false;
    if (personMemory(db, ref).length > 0)
      throw new TaviError("CONFLICT", `${ref.principalId} still has memory: it is forgotten through its service first`);
    noteErasure(db);
    // The memory itself was forgotten through its service: what is left of it says that something was erased, never what.
    // Tables that point at one another are emptied in one go: what matters is that nothing dangles at the end.
    db.pragma("defer_foreign_keys = ON");
    const files = idsOf(db, `SELECT artifact_id FROM tavi_artifacts WHERE ${PERSON_ROWS.tavi_artifacts}`, ref);
    for (const { table, where } of personTables(db)) {
      if (table === "tavi_artifacts") {
        // One a skill of the household was made from stays, as everywhere.
        eraseArtifacts(store, files);
      } else if (!(table in PERSON_MEMORY_ROWS)) db.prepare(`DELETE FROM "${table}" WHERE ${where}`).run(bound);
    }
    return true;
  });
}

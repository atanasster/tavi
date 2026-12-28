import { artifactLabel, CONTENT_LABEL_LIMITS, TaviError, type ChatFolderAttachment } from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";

import { labelOf, uniqueLabel } from "../../chat-folder-labels.js";
import { noteErasure } from "../erasure.js";
import { deleteIdeasCiting } from "../ideas-repository.js";
import { deleteHookEventsForTasks } from "../plugin-repository.js";
import type { Database } from "../sqlite-loader.js";
import { eraseArtifacts, getArtifact } from "./artifacts.js";
import type { StoreContext } from "./context.js";
import { keepMemoryMode } from "./shared-chats.js";

/**
 * Deleting a chat: the task, the workers it set to work, and every row and file of theirs. Most tables go with the
 * task's row, by their foreign key. What does not is named here, and a test holds each table that names a chat to one
 * of the three.
 */

const TREE = "(SELECT value FROM json_each(@ids))";
const THREADS = `(SELECT thread_id FROM tavi_tasks WHERE task_id IN ${TREE})`;

/** Rows of the chat that no foreign key takes with it. The plugins' hook events go too, by `deleteHookEventsForTasks`. */
export const CHAT_ROWS = {
  checkpoints: `thread_id IN ${THREADS}`,
  writes: `thread_id IN ${THREADS}`,
  tavi_checkpoint_blobs: `thread_id IN ${THREADS}`,
  // Read to know whether a message was answered, which only the chat's own turns say.
  tavi_messaging_inbound_activity: `task_id IN ${TREE}`,
  tavi_gate_observations: `task_id IN ${TREE}`,
  tavi_provider_attempt_requests: `run_id IN ${TREE}`,
  tavi_provider_operations: `run_id IN ${TREE}`,
  tavi_provider_attempts: `run_id IN ${TREE}`,
  tavi_skill_rollout_allowlist: `task_id IN ${TREE}`,
  tavi_skill_uses: `task_id IN ${TREE}`,
} as const satisfies Readonly<Record<string, string>>;

/** Columns of rows that outlive the chat and only point at it: emptied, so that nothing offers to open what is gone. */
export const CHAT_REFERENCES = [
  ["tavi_ideas", "seeded_task_id"],
  ["tavi_reminder_fires", "task_id"],
  ["tavi_reminders", "origin_task_id"],
  ["tavi_routine_runs", "task_id"],
  ["tavi_schedule_fires", "task_id"],
  ["tavi_schedules", "last_run_task_id"],
  // That a file of the computer was written by a tainted chat stays known; by which one does not.
  ["tavi_tainted_host_writes", "task_id"],
] as const;

/** Notices in other chats that only say how this one went. A result posted there is that chat's, and stays. */
const ABOUT_THE_CHAT = "('side-chat-settled', 'run-settled', 'conversation')";

/** The chat first, then every worker under it, at any depth. */
function chatTree(db: Database, taskId: string): readonly string[] {
  return db
    .prepare(
      `WITH RECURSIVE tree(id, ws) AS (
         SELECT task_id, workspace_id FROM tavi_tasks WHERE task_id = @taskId
         UNION SELECT d.worker_task_id, d.workspace_id FROM tree JOIN tavi_agent_delegation_admissions d
           ON d.workspace_id = tree.ws AND d.root_task_id = tree.id
         UNION SELECT d.worker_task_id, d.workspace_id FROM tree JOIN tavi_agent_delegation_admissions d
           ON d.workspace_id = tree.ws AND d.parent_task_id = tree.id
       ) SELECT id FROM tree ORDER BY id <> @taskId, id`,
    )
    .pluck()
    .all({ taskId }) as string[];
}

/** A memory record a chat is to take with it, and whom it is forgotten as. */
export interface ChatMemoryRecord {
  readonly recordId: string;
  /** Who wrote it, who alone can have it forgotten: not always the chat's own person. */
  readonly principalId: string;
  readonly agentId: string | null;
  readonly runId: string | null;
  /** It was proposed, and waits to be decided. */
  readonly waits: boolean;
}

export interface ChatBelongings {
  /** The chat, then its workers; empty when it does not exist. */
  readonly taskIds: readonly string[];
  /** What only the chat and its workers could read: no use to anybody once they are gone. */
  readonly notes: readonly ChatMemoryRecord[];
  /** What its person had it remember beyond the chat. */
  readonly taught: readonly ChatMemoryRecord[];
}

const memoryOfTree = (db: Database, ids: string, where: string): readonly ChatMemoryRecord[] =>
  (
    db
      .prepare(
        `SELECT record_id AS recordId, principal_id AS principalId, agent_id AS agentId, run_id AS runId, status = 'proposed' AS waits FROM tavi_memory_records
          WHERE status <> 'deleted' AND ${where} ORDER BY recorded_at, record_id`,
      )
      .all({ ids }) as (Omit<ChatMemoryRecord, "waits"> & { readonly waits: number })[]
  ).map((record) => ({ ...record, waits: record.waits === 1 }));

const NOTES = `scope_kind = 'run_local' AND run_id IN ${TREE}`;

/** What a delete takes away through its own services first: the tasks to stop, and the memory not forgotten yet. */
export function chatBelongings(store: StoreContext, taskId: string): ChatBelongings {
  const db = store.handle;
  const taskIds = chatTree(db, taskId);
  const ids = JSON.stringify(taskIds);
  return {
    taskIds,
    notes: memoryOfTree(db, ids, NOTES),
    // Nobody decides what another person has remembered: somebody else's in a shared chat stays theirs.
    taught: memoryOfTree(
      db,
      ids,
      `scope_kind <> 'run_local' AND origin_task_id IN ${TREE} AND status IN ('proposed', 'approved')
         AND principal_id = (SELECT principal_id FROM tavi_tasks WHERE task_id = json_extract(@ids, '$[0]'))`,
    ),
  };
}

/** Whether a turn of the chat, or of a worker of it, or a routine's run it is of, is still going. */
const goesOn = (db: Database, ids: string): boolean =>
  db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM tavi_admissions WHERE task_id IN ${TREE} AND state = 'claimed' AND result IS NULL)
           OR EXISTS (SELECT 1 FROM tavi_routine_runs WHERE task_id IN ${TREE} AND ended_at IS NULL)`,
    )
    .pluck()
    .get({ ids }) === 1;

/** Whether anything of the chat is still going: a delete waits until nothing is. */
export const chatGoesOn = (store: StoreContext, taskId: string): boolean =>
  goesOn(store.handle, JSON.stringify(chatTree(store.handle, taskId)));

export type DeletedChat =
  | { readonly outcome: "missing" }
  /** Something of it is still going, and nothing was erased. */
  | { readonly outcome: "busy" }
  | {
      readonly outcome: "deleted";
      readonly files: number;
      /** The chats opened beside it, which are chats of their own now. */
      readonly sideChats: readonly string[];
    };

/**
 * Erase a chat for good, all of it or nothing. Its memory is forgotten through its service first: refused while a note
 * only it could read is left. Published reports, and whatever a routine, a skill or another agent holds, stay.
 */
export function deleteChat(store: StoreContext, taskId: string): DeletedChat {
  const db = store.handle;
  return store.transactionImmediate((): DeletedChat => {
    const taskIds = chatTree(db, taskId);
    if (taskIds.length === 0) return { outcome: "missing" };
    const ids = JSON.stringify(taskIds);
    if (goesOn(db, ids)) return { outcome: "busy" };
    if (memoryOfTree(db, ids, NOTES).length > 0)
      throw new TaviError("CONFLICT", `Chat ${taskId} still has notes: they are forgotten through the memory service first`);
    noteErasure(db);
    const sideChats = releaseSideChats(db, ids);
    for (const id of taskIds) deleteIdeasCiting(db, id);
    // Before the references go: a posted result keeps its words, and points nowhere.
    db.prepare(
      `DELETE FROM tavi_chat_notices WHERE source_task_id IN ${TREE} AND task_id NOT IN ${TREE} AND kind IN ${ABOUT_THE_CHAT}`,
    ).run({ ids });
    db.prepare(`UPDATE tavi_chat_notices SET source_task_id = NULL WHERE source_task_id IN ${TREE} AND task_id NOT IN ${TREE}`).run({
      ids,
    });
    for (const [table, column] of CHAT_REFERENCES)
      db.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} IN ${TREE}`).run({ ids });

    const files = db
      .prepare(
        `SELECT artifact_id FROM tavi_artifacts WHERE run_id IN ${TREE}
         UNION SELECT thumbnail_artifact_id FROM tavi_browser_sessions WHERE task_id IN ${TREE} AND thumbnail_artifact_id IS NOT NULL`,
      )
      .pluck()
      .all({ ids }) as string[];
    const owners = files.map((id) => [id, getArtifact(store, id)?.principalId] as const);

    deleteHookEventsForTasks(db, taskIds);
    const here = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    // The checkpoint saver makes its own two tables, at its first use.
    for (const [table, where] of Object.entries(CHAT_ROWS))
      if (here.get(table) !== undefined) db.prepare(`DELETE FROM ${table} WHERE ${where}`).run({ ids });
    db.prepare(`DELETE FROM tavi_tasks WHERE task_id IN ${TREE}`).run({ ids });
    for (const [artifactId, principalId] of owners) keepFor(store, artifactId, principalId);
    // Bodies last: whatever failed above leaves each file with its row.
    const erased = eraseArtifacts(store, files).artifacts;
    // A picture another chat made of one of its files goes with that file, and stays while the file does.
    const orphans = db
      .prepare(
        `SELECT artifact_id FROM tavi_artifacts p WHERE preview IS NOT NULL AND derived_from IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (SELECT 1 FROM tavi_artifacts s WHERE s.artifact_id = p.derived_from)`,
      )
      .pluck()
      .all(JSON.stringify(files)) as string[];
    return { outcome: "deleted", files: erased + eraseArtifacts(store, orphans).artifacts, sideChats };
  });
}

/** The chats opened beside it become chats of their own, each as private as it was beside it, with the folders it had. */
function releaseSideChats(db: Database, ids: string): readonly string[] {
  const sideChats = db
    .prepare(`SELECT task_id FROM tavi_tasks WHERE parent_chat_id IN ${TREE} AND task_id NOT IN ${TREE} ORDER BY created_at, task_id`)
    .pluck()
    .all({ ids }) as string[];
  for (const id of sideChats) {
    keepMemoryMode(db, id);
    keepFolders(db, id);
    db.prepare("UPDATE tavi_tasks SET chat_kind = nullif(chat_kind, 'side'), parent_chat_id = NULL WHERE task_id = ?").run(id);
  }
  return sideChats;
}

interface FolderLink {
  readonly workspaceId: string;
  readonly origin: string | null;
  readonly hops: number;
  readonly path: string | null;
  readonly attachments: string | null;
}

/** As deep as a side chat's folders are read from its parents (`ChatFolders`). */
const FOLDER_CHAIN_MAX = 8;

/**
 * A side chat with no folders of its own has its parents', read live. Before it stops being one, those become its own:
 * else it would have an ordinary chat's, among them a folder that was taken away from the chat it was opened beside.
 */
function keepFolders(db: Database, taskId: string): void {
  const chain = db
    .prepare(
      `WITH RECURSIVE chain(id, parent, origin, ws, hops) AS (
         SELECT task_id, parent_chat_id, origin, workspace_id, 0 FROM tavi_tasks WHERE task_id = ?
         UNION ALL SELECT p.task_id, CASE WHEN p.chat_kind = 'side' THEN p.parent_chat_id END, p.origin, p.workspace_id, c.hops + 1
           FROM chain c JOIN tavi_tasks p ON p.task_id = c.parent AND p.workspace_id = c.ws WHERE c.hops < ${FOLDER_CHAIN_MAX}
       ) SELECT ws AS workspaceId, chain.origin, hops, f.primary_path AS path, f.attachments_json AS attachments
         FROM chain LEFT JOIN tavi_task_folders f ON f.task_id = chain.id AND f.revision > 0 ORDER BY hops`,
    )
    .all(taskId) as FolderLink[];
  const [own] = chain;
  const from = chain.find(({ attachments }) => attachments !== null);
  // Its own, or, with none said anywhere, what the first of them began with, which it begins with too.
  if (own === undefined || from === own || (from === undefined && chain.at(-1)?.origin === own.origin)) return;
  const attached: ChatFolderAttachment[] = [];
  if (from !== undefined && from.path !== null)
    attached.push({ path: from.path, mode: "ro", label: uniqueLabel(labelOf(from.path), attached, true) });
  for (const attachment of attachmentsOf(from?.attachments))
    if (!attached.some(({ path }) => path === attachment.path))
      attached.push({ ...attachment, label: uniqueLabel(attachment.label, attached, true) });
  db.prepare(
    `INSERT INTO tavi_task_folders (task_id, workspace_id, primary_kind, primary_path, attachments_json, revision, updated_at)
     VALUES (@taskId, @workspaceId, 'managed', NULL, @attachments, 1, @now)
     ON CONFLICT (task_id) DO UPDATE SET attachments_json = excluded.attachments_json, revision = 1, updated_at = excluded.updated_at`,
  ).run({ taskId, workspaceId: own.workspaceId, attachments: JSON.stringify(attached), now: nowTimestamp() });
}

/** A record that does not read gives nothing. */
function attachmentsOf(json: string | null | undefined): readonly ChatFolderAttachment[] {
  try {
    const read: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(read) ? (read as ChatFolderAttachment[]) : [];
  } catch {
    return [];
  }
}

/**
 * A file that outlives its chat (a published report, say) stays its person's: whose it is was read from the chat, so
 * from now on its label says it, as for a file that is in no chat. It names nobody else, for anybody it names could be
 * taken for its person; where its words came from, its sources and refs still say.
 */
function keepFor(store: StoreContext, artifactId: string, principalId: string | undefined): void {
  const kept = getArtifact(store, artifactId);
  if (kept === undefined) return;
  const label = artifactLabel(kept);
  const person = store.handle.prepare("SELECT 1 FROM tavi_people WHERE workspace_id = ? AND principal_id = ?");
  const others = label.principals.filter(
    (named) => named !== principalId && !named.startsWith("member:") && person.get(kept.workspaceId, named) === undefined,
  );
  const principals = [...(principalId === undefined ? [] : [principalId]), ...others].slice(0, CONTENT_LABEL_LIMITS.maxPrincipals);
  store.handle
    .prepare("UPDATE tavi_artifacts SET run_id = NULL, label_json = ? WHERE artifact_id = ?")
    .run(JSON.stringify({ ...label, principals }), artifactId);
}

import { TASK_NEEDS_CTE } from "./task-needs.js";
import { z } from "zod";
import {
  EVERYONE_AT_HOME,
  HOUSEHOLD_PRINCIPAL_ID,
  PLUMBING_ORIGINS_SQL,
  SIDEBAR_CHAT_SECTIONS,
  SIDEBAR_FIRST,
  SIDEBAR_NEEDS_MAX,
  SIDEBAR_PINNED_MAX,
  REMINDER_TASK_KEY_ISO_LENGTH,
  REMINDER_TASK_KEY_PREFIX,
  TASK_CHANNEL_LABEL_MAX,
  TASK_LIST_DEFAULT_LIMIT,
  TASK_LIST_ORDERS,
  TASK_NEEDS,
  TASK_NEEDS_LIMIT,
  TASK_PROMPT_TEXT_MAX,
  TASK_TITLE_MAX,
  TASK_PROMPTS_LIMIT,
  SidebarChatsSchema,
  TaskListFiltersSchema,
  TaskListResultSchema,
  TaskPromptsFiltersSchema,
  TaskPromptsResultSchema,
  TaviError,
  isDeviceChat,
  keyedError,
  type SidebarChats,
  type SidebarChatSection,
  type SidebarDeviceMarks,
  type SidebarPlaceKind,
  type SidebarSectionList,
  type TaskChannel,
  type TaskSection,
  type TaskListFilters,
  type TaskListResult,
  type TaskPromptsFilters,
  personNameKey,
  type TaskPromptsResult,
} from "@tavi/contracts";
import { clip } from "@tavi/contracts/util";
import { zodIssues } from "@tavi/contracts/zod-util";
import { sha256Hex } from "@tavi/node-kit";
import type { Database } from "./sqlite-loader.js";
import {
  DEVICE_CHATS_NOW_CTE,
  DEVICE_OF_CHAT_SQL,
  IS_ENDED_CONVERSATION_SQL,
  IS_OPEN_CONVERSATION_SQL,
  PLACE_SQL,
  placeOf,
  UNREAD_SINCE_SQL,
} from "./store/sidebar.js";
import { chatIconOf } from "./store/tasks.js";
import { MAIN_ADMIN } from "./migrations.js";

// The order is in the scope hash too; carrying it names which column `at` is.
// `home`: the last row shown was a Home listed first; absent otherwise.
const Cursor = z
  .object({
    v: z.literal(1),
    at: z.string().datetime(),
    id: z.string().min(1).max(128),
    scope: z.string(),
    order: z.enum(TASK_LIST_ORDERS),
    home: z.literal(true).optional(),
  })
  .strict();
/**
 * Task `t` is plumbing, not a chat (`PLUMBING_ORIGINS`): a heartbeat tick
 * or an idea's prepared step
 * — never listed, counted or shown as a day's work.
 */
export const IS_PLUMBING_TASK = `COALESCE(t.origin, '') IN (${PLUMBING_ORIGINS_SQL})`;
/** Whether task `t` is a delegation worker: nested under its root unless `includeDelegated` asks for its own row. */
export const IS_DELEGATION_WORKER = "EXISTS(SELECT 1 FROM tavi_agent_delegation_admissions d WHERE d.worker_task_id=t.task_id)";
/** The first 256 characters of task `t`'s starting prompt, or NULL: what a task's title and preview are read from. */
export const TASK_PROMPT_SQL = (t: string) =>
  `(SELECT substr(json_extract(adm.intent, '$.prompt'), 1, 256) FROM tavi_admissions adm WHERE adm.task_id=${t}.task_id AND adm.kind='start' ORDER BY adm.created_at, adm.admission_id LIMIT 1)`;
/**
 * Whether admission `a` is a follow-up prompt: a reply that carries text. A
 * system wake is a reply with an empty prompt; a refused reply never ran.
 */
export const FOLLOW_UP_SQL = (a: string) =>
  `(${a}.kind='reply' AND ${a}.state<>'refused' AND json_type(${a}.intent, '$.prompt')='text' AND trim(json_extract(${a}.intent, '$.prompt'), ' '||char(9,10,13))<>'')`;
/** The reminder id in a reminder task's operation key `k` (`reminderTaskOperationKey`): `reminder:<id>:<ISO instant>`. */
const REMINDER_ID_SQL = (k: string) =>
  `CASE WHEN substr(${k}, 1, ${REMINDER_TASK_KEY_PREFIX.length})='${REMINDER_TASK_KEY_PREFIX}' AND length(${k}) > ${REMINDER_TASK_KEY_PREFIX.length + REMINDER_TASK_KEY_ISO_LENGTH + 1}
    THEN substr(${k}, ${REMINDER_TASK_KEY_PREFIX.length + 1}, length(${k}) - ${REMINDER_TASK_KEY_PREFIX.length + REMINDER_TASK_KEY_ISO_LENGTH + 1}) END`;
/** A task's title: the first line of its prompt, clipped with an ellipsis to TASK_TITLE_MAX. */
const taskTitleOf = (prompt: string): string => clip(prompt.split(/\r?\n/)[0]!.trim(), TASK_TITLE_MAX);
/**
 * The title a task is shown under: its generated title when it has one, else
 * the first line of its prompt; undefined when neither says anything.
 */
export function displayTitleOf(generated: string | null, prompt: string | null): string | undefined {
  if (typeof generated === "string" && generated.trim() !== "") return clip(generated, TASK_TITLE_MAX);
  if (typeof prompt === "string" && taskTitleOf(prompt).trim() !== "") return taskTitleOf(prompt);
  return undefined;
}
/**
 * The title the chat list shows a task under (`queryTaskList`), and where it
 * came from: the reader's rename, then Home, then whose conversation it is, then its generated title, then
 * the first line of its prompt; undefined when it has none of them.
 */
export function listedTitleOf(row: {
  readonly title_override: string | null;
  readonly chat_kind: string | null;
  readonly title: string | null;
  readonly prompt: string | null;
  /** The person or the room, of a conversation that is not the reader's own. */
  readonly conversation?: string | null;
}): { readonly title: string; readonly titleSource: "reader" | "home" | "conversation" | "generated" | "prompt" } | undefined {
  if (typeof row.title_override === "string" && row.title_override.length > 0)
    return { title: clip(row.title_override, TASK_TITLE_MAX), titleSource: "reader" };
  // A Home is called Home, whatever was asked in it.
  if (row.chat_kind === "home") return { title: "Home", titleSource: "home" };
  if (typeof row.conversation === "string" && row.conversation.trim() !== "")
    return { title: clip(row.conversation, TASK_TITLE_MAX), titleSource: "conversation" };
  if (typeof row.title === "string" && row.title.length > 0) return { title: clip(row.title, TASK_TITLE_MAX), titleSource: "generated" };
  if (typeof row.prompt === "string") return { title: taskTitleOf(row.prompt), titleSource: "prompt" };
  return undefined;
}
/**
 * Task `t`'s channel kind, as `channelOf` names it from the page's columns: a
 * routine's run first, then the origin; a messaging task's kind is its first
 * conversation's provider, or `messaging` when none was recorded. NULL for
 * a task with no origin that no routine ran.
 */
const CHANNEL_KIND_SQL = (t: string) => `CASE
    WHEN EXISTS(SELECT 1 FROM tavi_routine_runs rr JOIN tavi_routines r ON r.routine_id=rr.routine_id WHERE rr.task_id=${t}.task_id AND rr.workspace_id=${t}.workspace_id) THEN 'routine'
    WHEN ${t}.origin='messaging' THEN COALESCE((SELECT c.provider_id
      FROM tavi_messaging_conversation_tasks c WHERE c.task_id=${t}.task_id ORDER BY c.created_at, c.connection_id LIMIT 1), 'messaging')
    WHEN ${t}.origin IN ('reminder', 'schedule', 'agent', 'web') THEN ${t}.origin
    WHEN ${t}.origin IN ('cli', 'ipc') THEN 'terminal'
  END`;
/** The conversations that task `t` is or was the chat of. */
const CONVERSATIONS_SQL = (t: string): string => `FROM tavi_messaging_conversation_tasks c WHERE c.task_id = ${t}.task_id`;
/**
 * What the conversation that goes on in task `t` is called at home: a group's room by its label, and a person by the name
 * they were let in under, else the one they have here.
 */
const CONVERSATION_NAME_SQL = (
  t: string,
): string => `CASE WHEN ${t}.origin = 'messaging' THEN (SELECT CASE WHEN c.conversation_kind = 'group'
    THEN (SELECT r.label FROM tavi_channel_rooms r WHERE r.connection_id = c.connection_id AND r.conversation_id = c.external_conversation_id)
    ELSE COALESCE(
      (SELECT NULLIF(trim(b.display_name), '') FROM tavi_messaging_identity_bindings b
        WHERE b.connection_id = c.connection_id AND b.workspace_id = ${t}.workspace_id AND b.principal_id = ${t}.principal_id
        ORDER BY b.display_name IS NULL, b.created_at LIMIT 1),
      (SELECT p.name FROM tavi_people p WHERE p.workspace_id = ${t}.workspace_id AND p.principal_id = ${t}.principal_id)) END
    ${CONVERSATIONS_SQL(t)} AND ${IS_OPEN_CONVERSATION_SQL("c")} ORDER BY c.created_at LIMIT 1) END`;
/**
 * The part of the sidebar task `t` of `facts` is in for `viewer`, by the first that holds: their Home; a device's; what runs by
 * itself; what others at home are in, once people have accounts; a room, or what somebody else said to Tavi; else their own.
 */
const SECTION_SQL = (t: string): string => `CASE
    WHEN ${t}.chat_kind IS 'home' AND ${t}.principal_id = (SELECT id FROM viewer) THEN 'home'
    WHEN ${t}.device_id IS NOT NULL THEN 'devices'
    WHEN ${t}.chat_kind IS 'run' OR ${t}.origin IN ('schedule', 'reminder') OR ${t}.place GLOB 'routine:*' THEN 'automatic'
    WHEN (SELECT accounts FROM viewer) AND (${t}.principal_id = '${HOUSEHOLD_PRINCIPAL_ID}'
      OR EXISTS (SELECT 1 FROM tavi_chat_members m WHERE m.task_id = COALESCE(${t}.root_task_id, ${t}.task_id))) THEN 'shared'
    WHEN ${t}.principal_id <> (SELECT id FROM viewer)
      OR (${t}.origin IS 'messaging' AND EXISTS (SELECT 1 ${CONVERSATIONS_SQL(t)} AND c.conversation_kind IN ('group', 'thread'))) THEN 'people'
    ELSE 'mine' END`;

/** Whom a list is for. */
export interface TaskListViewer {
  /**
   * Only what this person reaches: their own chats, the ones they were added to, and the workers of either. A row's needs
   * are then the ones they are to answer, and `waitsFor` names somebody else it waits for. Without, everybody's.
   */
  readonly reader?: string | undefined;
  /** An admin reads and answers in the household's chats as in their own. */
  readonly household?: boolean;
  /** Whose marks and sections the rows have: `reader`, or else the main admin. */
  readonly marksOf?: string | undefined;
  /** People have accounts here, so a chat may be shared. */
  readonly accounts?: boolean;
}

/**
 * Indexed, bounded session projection. Inbox filters deliberately bypass pagination.
 *
 * A row's `chatNotes` is not read here: memory is read through its service
 * only, so the owner adds each shown chat's count from
 * `MemoryServicePort.counts` after the page query.
 *
 * Each row is marked as `marksOf` marked its place in the sidebar.
 */
export function queryTaskList(db: Database, input: TaskListFilters, viewer: TaskListViewer = {}): TaskListResult {
  const { reader, household = false, marksOf = reader ?? MAIN_ADMIN.principalId, accounts = false } = viewer;
  const filters = TaskListFiltersSchema.parse(input);
  const needs = filters.needs ?? [];
  const inbox = needs.length > 0;
  const limit = inbox ? TASK_NEEDS_LIMIT : (filters.limit ?? TASK_LIST_DEFAULT_LIMIT);
  const order = filters.order ?? "updated";
  // The column the order, the keyset and since/until all read.
  const column = order === "created" ? "created_at" : "updated_at";
  const nested = !inbox && filters.includeDelegated !== true;
  // A Home is listed first: on the first page of a list by
  // last touch, whatever touched since, and on no later page. A list by
  // creation day (the Center's) or the needs inbox keeps its own order.
  const homeFirst = !inbox && order === "updated";
  // The newer filters join the hash only when set, so a cursor issued without them stays valid.
  const narrowed =
    filters.principalId === undefined && filters.channelKinds === undefined
      ? []
      : [filters.principalId ?? null, filters.channelKinds ?? null];
  // As the filters before them: in the hash only when set.
  const kinds =
    filters.chatKinds === undefined && filters.parentChatId === undefined ? [] : [filters.chatKinds ?? null, filters.parentChatId ?? null];
  const chosen = filters.taskIds === undefined ? [] : [{ taskIds: filters.taskIds }];
  const marked =
    filters.archived === undefined && filters.unread === undefined && filters.pinned === undefined
      ? []
      : [{ marksOf, archived: filters.archived, unread: filters.unread, pinned: filters.pinned }];
  const placed =
    filters.section === undefined && filters.of === undefined && filters.onePerPlace === undefined
      ? []
      : [{ marksOf, accounts, section: filters.section, of: filters.of, one: filters.onePerPlace }];
  const scope = sha256Hex(
    JSON.stringify([
      filters.workspaceId,
      filters.status,
      filters.origin,
      filters.since,
      filters.until,
      filters.query,
      order,
      nested,
      ...narrowed,
      ...kinds,
      ...chosen,
      ...marked,
      ...placed,
      ...(reader === undefined ? [] : [household ? { reader, household } : { reader }]),
    ]),
  );
  const wanted = conditions();
  const { add } = wanted;
  /** Where the page goes on from: of what is listed, once it is one row a place. */
  const from = conditions();
  if (filters.workspaceId !== undefined) add("workspace_id = ?", filters.workspaceId);
  if (filters.since !== undefined) add(`${column} >= ?`, filters.since);
  if (filters.until !== undefined) add(`${column} <= ?`, filters.until);
  if (nested) add("worker = 0");
  add(IS_LISTED_SQL);
  if (filters.status?.length) add(`session_status IN (${filters.status.map(() => "?").join(",")})`, ...filters.status);
  if (filters.origin?.length) {
    // A filter for `ipc` also matches the canvas runs recorded as `web`.
    const origins = [...new Set(filters.origin.flatMap((origin) => (origin === "ipc" ? ["ipc", "web"] : [origin])))];
    add(`origin IN (${origins.map(() => "?").join(",")})`, ...origins);
  }
  if (filters.principalId !== undefined) add("principal_id = ?", filters.principalId);
  if (reader !== undefined) add(REACHED_SQL, reader);
  if (filters.channelKinds?.length) add(`channel_kind IN (${filters.channelKinds.map(() => "?").join(",")})`, ...filters.channelKinds);
  // `chat` is a task recorded with no kind: an ordinary chat.
  if (filters.chatKinds?.length) {
    const named = filters.chatKinds.filter((kind) => kind !== "chat");
    const clauses = [
      ...(named.length ? [`chat_kind IN (${named.map(() => "?").join(",")})`] : []),
      ...(filters.chatKinds.includes("chat") ? ["chat_kind IS NULL"] : []),
    ];
    add(`(${clauses.join(" OR ")})`, ...named);
  }
  if (filters.taskIds !== undefined) add(`task_id IN (${filters.taskIds.map(() => "?").join(",")})`, ...filters.taskIds);
  if (filters.parentChatId !== undefined) add("parent_chat_id = ?", filters.parentChatId);
  if (filters.archived === "no") add(`(archived = 0 OR ${WAITS_SQL})`);
  if (filters.archived === "only") add("archived = 1");
  if (filters.unread === true) add("unread = 1");
  if (filters.pinned === true) add("pinned = 1");
  if (filters.section !== undefined) add("section = ?", filters.section);
  if (filters.of !== undefined) add(CHATS_OF_SQL[filters.of.kind], filters.of.id);
  const query = filters.query;
  if (query) {
    const searched = ["prompt", "final_text", "title", "title_override", "summary", "conversation"];
    // Words in A to Z alone are left to SQLite's own, which is twice as fast over long answers.
    const isPlain = /^\p{ASCII}*$/u.test(query);
    const found = searched.map((column) => (isPlain ? `instr(lower(${column}), ?) > 0` : `${column} GLOB ?`));
    const name = personNameKey(query);
    add(
      `(${[...found, ...(name === "" ? [] : [WITH_SOMEBODY_CALLED_SQL])].join(" OR ")})`,
      ...searched.map(() => (isPlain ? query.toLowerCase() : anyCaseGlob(query))),
      ...(name === "" ? [] : [name]),
    );
  }
  if (inbox) {
    const columns = { approval: "approval", review: "review", question: "question", handoff: "handoff", connect: "connect_need" } as const;
    add(`(${needs.map((need) => `${columns[need]} = 1`).join(" OR ")})`);
  } else if (filters.cursor !== undefined) {
    try {
      const cursor = Cursor.parse(JSON.parse(Buffer.from(filters.cursor, "base64url").toString("utf8")));
      if (cursor.scope !== scope || cursor.order !== order) throw new Error("scope changed");
      // Paged over the whole sort key: Homes first, then the rest. After a Home, the
      // Homes after it and every other row follow; after any other row, no Home does.
      if (homeFirst && cursor.home === true) {
        from.add(
          `((chat_kind IS 'home' AND (${column} < ? OR (${column} = ? AND task_id < ?))) OR chat_kind IS NOT 'home')`,
          cursor.at,
          cursor.at,
          cursor.id,
        );
      } else {
        from.add(`(${column} < ? OR (${column} = ? AND task_id < ?))`, cursor.at, cursor.at, cursor.id);
        if (homeFirst) from.add("chat_kind IS NOT 'home'");
      }
    } catch {
      throw new TaviError("INVALID_INPUT", "Invalid session cursor; restart the list query");
    }
  }
  const rows = readRows(
    db,
    { reader, household, marksOf, accounts },
    { wanted, from, onePerPlace: filters.onePerPlace === true, homeFirst, column, limit: limit + 1 },
  );
  const truncated = rows.length > limit;
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return answerOf(TaskListResultSchema, {
    action: "list",
    truncated,
    ...(!inbox && truncated && last
      ? {
          nextCursor: Buffer.from(
            JSON.stringify({
              v: 1,
              at: order === "created" ? last.created_at : last.updated_at,
              id: last.task_id,
              scope,
              order,
              ...(homeFirst && last.chat_kind === "home" ? { home: true } : {}),
            }),
          ).toString("base64url"),
        }
      : {}),
    rows: shown.map(rowOf),
  });
}

/** Conditions on the listed rows, and the values bound in them, in order. */
interface Conditions {
  readonly sql: string[];
  readonly values: (string | number)[];
  readonly add: (sql: string, ...values: (string | number)[]) => void;
}
function conditions(): Conditions {
  const sql: string[] = [];
  const values: (string | number)[] = [];
  return {
    sql,
    values,
    add: (one, ...bound) => {
      sql.push(one);
      values.push(...bound);
    },
  };
}
const whereOf = ({ sql }: Pick<Conditions, "sql">): string => (sql.length === 0 ? "" : `WHERE ${sql.join(" AND ")}`);

/** Forms of a small letter that `toUpperCase` and `toLowerCase` do not lead to. */
const FURTHER_FORMS: Readonly<Record<string, string>> = { σ: "ς", ß: "ẞ" };
/**
 * The pattern of every text with `words` in it, in capitals or not: SQLite's own `lower` and `LIKE` know the two cases of
 * A to Z alone, so each letter stands here with its other case.
 */
const anyCaseGlob = (words: string): string => {
  const one = (character: string): string => {
    const upper = character.toUpperCase();
    const forms = [character, character.toLowerCase(), upper, upper.toLowerCase()].flatMap((each) => [each, FURTHER_FORMS[each] ?? each]);
    // One of more than one letter (ß is SS in capitals) is none that a class can hold.
    const cases = [...new Set(forms)].filter((each) => [...each].length === 1);
    return cases.length > 1 || "*?[".includes(character) ? `[${cases.join("")}]` : character;
  };
  return `*${[...words].map(one).join("")}*`;
};

/** Whether somebody other than who asks, whose name has the words searched for, is in the chat: whose it is, or a member of it. */
const WITH_SOMEBODY_CALLED_SQL = `EXISTS (SELECT 1 FROM tavi_people p WHERE p.workspace_id = listed.workspace_id
    AND p.principal_id <> (SELECT id FROM viewer) AND instr(p.name_key, ?) > 0
    AND (p.principal_id = listed.principal_id
      OR p.principal_id IN (SELECT m.principal_id FROM tavi_chat_members m WHERE m.task_id = COALESCE(listed.root_task_id, listed.task_id))))`;

/** Plumbing — a heartbeat tick, an idea's prepared step — is never a row of the list, whatever the filters (principle 9). */
const IS_LISTED_SQL = `COALESCE(origin, '') NOT IN (${PLUMBING_ORIGINS_SQL})`;
/** What the reader reaches, bound by their id once more. */
const REACHED_SQL = `(principal_id IN (SELECT id FROM reader) OR root_task_id IN (SELECT own.task_id FROM tavi_tasks own WHERE own.principal_id IN (SELECT id FROM reader))
        OR COALESCE(root_task_id, task_id) IN (SELECT m.task_id FROM tavi_chat_members m WHERE m.principal_id IN (?, '${EVERYONE_AT_HOME}')))`;
const WAITS_SQL = "(approval OR review OR question OR handoff OR connect_need)";
/** The chats each kind of place has or had, bound by its id. */
const CHATS_OF_SQL: Readonly<Record<SidebarPlaceKind, string>> = {
  chat: "task_id = ?",
  device: "device_id = ?",
  conversation: "task_id IN (SELECT c.task_id FROM tavi_messaging_conversation_tasks c WHERE c.place_id = ?)",
  routine: "task_id IN (SELECT rr.task_id FROM tavi_routine_runs rr WHERE rr.routine_id = ?)",
  schedule: "origin_schedule_id = ?",
};

type Whose = Required<Pick<TaskListViewer, "household" | "accounts">> & { readonly reader: string | undefined; readonly marksOf: string };
/** The values `listedCte` binds. */
const boundOf = ({ reader, household, marksOf, accounts }: Whose): (string | number | null)[] => [
  reader ?? null,
  reader !== undefined && household ? 1 : 0,
  marksOf,
  accounts ? 1 : 0,
];

/** What a row says of itself, beside where it stands: worked out for the rows that are shown, or searched. */
const ROW_FACTS_SQL = `t.origin_schedule_id, t.operation_key, t.created_at, t.final_text, t.tool_count,
      t.title, t.title_override, t.icon, t.icon_color, t.summary, t.summary_state, t.parent_chat_id, t.memory_mode,
      -- A worker with neither id is counted nowhere rather than guessed at.
      (SELECT count(*) FROM tavi_agent_delegation_admissions d WHERE d.workspace_id=t.workspace_id AND d.worker_task_id<>t.task_id
        AND (d.root_task_id=t.task_id OR (d.root_task_id IS NULL AND d.parent_task_id=t.task_id))) AS delegated,
      ${TASK_PROMPT_SQL("t")} AS prompt,
      (SELECT count(*) FROM tavi_admissions a WHERE a.task_id=t.task_id) AS admissions,
      (SELECT group_concat(DISTINCT n.need) FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.via_child=0) AS own_needs,
      (SELECT group_concat(DISTINCT n.need) FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.via_child=1) AS descendant_needs,
      (SELECT n.person FROM needs n WHERE n.person NOT IN (SELECT id FROM reader) AND n.task_id=t.task_id AND n.workspace_id=t.workspace_id ORDER BY n.via_child, n.person LIMIT 1) AS waits_for,
      ${CHANNEL_KIND_SQL("t")} AS channel_kind,
      ${CONVERSATION_NAME_SQL("t")} AS conversation,`;

/**
 * `listed`: every task as `viewer` would see it in the list, with their marks and its place in their sidebar. `whole` for a
 * query that reads them all, which has each one's facts worked out once and not again where they are named; `standing` for
 * one that asks only where each stands, and leaves out `ROW_FACTS_SQL`.
 */
const listedCte = ({
  whole,
  standing = false,
}: {
  readonly whole: boolean;
  readonly standing?: boolean;
}): string => `WITH RECURSIVE ${TASK_NEEDS_CTE}, reader(id) AS (SELECT ? UNION ALL SELECT '${HOUSEHOLD_PRINCIPAL_ID}' WHERE ?), viewer(id, accounts) AS (SELECT ?, ?),
  needs_here AS MATERIALIZED (SELECT n.* FROM needs n JOIN reader r ON r.id IS NULL OR n.person = r.id),
  ${whole ? `${DEVICE_CHATS_NOW_CTE}, ` : ""}facts AS ${whole ? "MATERIALIZED" : "NOT MATERIALIZED"} (
    SELECT t.task_id, t.workspace_id, t.principal_id, t.origin, t.updated_at, t.chat_kind, ${standing ? "" : ROW_FACTS_SQL}
      ${IS_DELEGATION_WORKER} AS worker,
      (SELECT COALESCE(d.root_task_id, d.parent_task_id) FROM tavi_agent_delegation_admissions d WHERE d.worker_task_id=t.task_id) AS root_task_id,
      EXISTS(SELECT 1 FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.need='approval') AS approval,
      EXISTS(SELECT 1 FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.need='review') AS review,
      EXISTS(SELECT 1 FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.need='question') AS question,
      EXISTS(SELECT 1 FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.need='handoff') AS handoff,
      EXISTS(SELECT 1 FROM needs_here n WHERE n.task_id=t.task_id AND n.workspace_id=t.workspace_id AND n.need='connect') AS connect_need,
      -- A Home never ends: between turns it is idle, never completed or failed.
      CASE WHEN t.chat_kind = 'home' AND t.status IN ('completed', 'failed', 'stopped') THEN 'idle'
        ELSE CASE t.status WHEN 'admitted' THEN 'submitted' WHEN 'running' THEN 'working' WHEN 'waiting' THEN 'input-required'
        WHEN 'completed' THEN 'completed' WHEN 'cancelled' THEN 'canceled' WHEN 'failed' THEN 'failed' WHEN 'stopped' THEN 'stopped'
        ELSE 'unknown' END END AS session_status,
      ${PLACE_SQL("t", { chatsNow: whole })} AS place, ${DEVICE_OF_CHAT_SQL("t")} AS device_id, ${IS_ENDED_CONVERSATION_SQL("t")} AS ended
    FROM tavi_tasks t
  ), listed AS (
    SELECT facts.*, ${SECTION_SQL("facts")} AS section, m.pinned_at IS NOT NULL AS pinned,
      -- One's own Home is never put away: it is where a message with nothing open goes.
      m.archived_at IS NOT NULL AND NOT (facts.chat_kind IS 'home' AND facts.principal_id = (SELECT id FROM viewer)) AS archived,
      -- What a device answered was heard there; that it could not answer was not.
      (device_id IS NULL OR session_status = 'failed' AND place GLOB 'device:*') AND session_status NOT IN ('submitted', 'working')
        AND (m.unread_at IS NOT NULL OR ended = 0 AND facts.updated_at > COALESCE(m.seen_at, ${UNREAD_SINCE_SQL})) AS unread
    FROM facts LEFT JOIN tavi_sidebar_marks m ON m.workspace_id = facts.workspace_id AND m.principal_id = (SELECT id FROM viewer)
      AND m.kind = substr(place, 1, instr(place, ':') - 1) AND m.subject_id = substr(place, instr(place, ':') + 1)
  )`;

interface ListedRow {
  routine_name: string | null;
  connection_id: string | null;
  provider_id: string | null;
  conversation_home: string | null;
  reminder_text: string | null;
  schedule_name: string | null;
  follow_ups: number;
  chat_instructions: number;
  members: string;
  task_id: string;
  workspace_id: string;
  principal_id: string;
  origin: string | null;
  created_at: string;
  updated_at: string;
  root_task_id: string | null;
  delegated: number;
  final_text: string | null;
  tool_count: number | null;
  prompt: string | null;
  title: string | null;
  title_override: string | null;
  icon: string | null;
  icon_color: string | null;
  summary: string | null;
  summary_state: string | null;
  chat_kind: string | null;
  operation_key: string | null;
  parent_chat_id: string | null;
  memory_mode: string | null;
  own_needs: string | null;
  descendant_needs: string | null;
  waits_for: string | null;
  admissions: number;
  approval: number;
  review: number;
  question: number;
  handoff: number;
  connect_need: number;
  session_status: string;
  place: string;
  device_id: string | null;
  section: TaskSection;
  conversation: string | null;
  pinned: number;
  archived: number;
  unread: number;
}

/** The rows of the list that are `wanted`, in its order. With `onePerPlace`, of each place the one that waits, else the last. */
function readRows(
  db: Database,
  whose: Whose,
  {
    wanted,
    from = conditions(),
    onePerPlace = false,
    homeFirst = false,
    column = "updated_at",
    limit,
  }: {
    readonly wanted: Conditions;
    readonly from?: Conditions;
    readonly onePerPlace?: boolean;
    readonly homeFirst?: boolean;
    readonly column?: "created_at" | "updated_at";
    readonly limit: number;
  },
): readonly ListedRow[] {
  const inOrder = `${homeFirst ? "(chat_kind IS 'home') DESC, " : ""}${column} DESC, task_id DESC`;
  if (onePerPlace) from.add("nth = 1");
  const source = onePerPlace
    ? `(SELECT *, row_number() OVER (PARTITION BY place ORDER BY ${WAITS_SQL} DESC, ${column} DESC, task_id DESC) AS nth FROM listed ${whereOf(wanted)})`
    : "listed";
  const kept = onePerPlace ? from : { sql: [...wanted.sql, ...from.sql], values: [...wanted.values, ...from.values] };
  return db
    .prepare(`${listedCte({ whole: onePerPlace })}, page AS (
    SELECT task_id, workspace_id, principal_id, origin, origin_schedule_id, operation_key, created_at, updated_at, substr(final_text,1,256) AS final_text,
      tool_count, title, title_override, icon, icon_color, summary, summary_state, chat_kind, parent_chat_id, memory_mode, prompt, admissions, approval, review, question, handoff, connect_need, own_needs, descendant_needs, waits_for, session_status, root_task_id, delegated, place, device_id, section, conversation, pinned, archived, unread
      FROM ${source} ${whereOf(kept)} ORDER BY ${inOrder} LIMIT ?
  )
  -- Read for the page only: where each shown task came from, and its follow-ups.
  SELECT page.*,
    (SELECT r.name FROM tavi_routine_runs rr JOIN tavi_routines r ON r.routine_id=rr.routine_id
      WHERE rr.task_id=page.task_id AND rr.workspace_id=page.workspace_id ORDER BY rr.claimed_at, rr.run_id LIMIT 1) AS routine_name,
    CASE WHEN page.origin='messaging' THEN (SELECT c.connection_id FROM tavi_messaging_conversation_tasks c WHERE c.task_id=page.task_id ORDER BY c.created_at, c.connection_id LIMIT 1) END AS connection_id,
    CASE WHEN page.origin='messaging' THEN (SELECT c.provider_id FROM tavi_messaging_conversation_tasks c WHERE c.task_id=page.task_id ORDER BY c.created_at, c.connection_id LIMIT 1) END AS provider_id,
    -- A conversation's Home: the active epoch of a channel's DM or group, never the local connection's or a topic's.
    CASE WHEN page.origin='messaging' AND page.chat_kind IS NULL THEN (SELECT json_object('kind', c.conversation_kind, 'epoch', c.epoch)
      FROM tavi_messaging_conversation_tasks c WHERE c.task_id=page.task_id AND ${IS_OPEN_CONVERSATION_SQL("c")} ORDER BY c.created_at LIMIT 1) END AS conversation_home,
    CASE WHEN page.origin='reminder' THEN (SELECT m.text FROM tavi_reminders m WHERE m.workspace_id=page.workspace_id AND m.reminder_id=${REMINDER_ID_SQL("page.operation_key")}) END AS reminder_text,
    CASE WHEN page.origin='schedule' THEN (SELECT s.name FROM tavi_schedules s WHERE s.schedule_id=page.origin_schedule_id AND s.workspace_id=page.workspace_id) END AS schedule_name,
    (SELECT count(*) FROM tavi_admissions a WHERE a.task_id=page.task_id AND ${FOLLOW_UP_SQL("a")}) AS follow_ups,
    -- The chat's own instructions in force (its latest revision, not blank).
    -- Blank as the runtime reads it: whitespace of any kind, not spaces alone.
    EXISTS(SELECT 1 FROM tavi_chat_instructions c WHERE c.task_id=page.task_id AND trim(c.text, ' '||char(9)||char(10)||char(11)||char(12)||char(13))<>''
      AND c.revision=(SELECT max(c2.revision) FROM tavi_chat_instructions c2 WHERE c2.task_id=page.task_id)) AS chat_instructions,
    (SELECT json_group_array(m.principal_id) FROM (SELECT principal_id FROM tavi_chat_members WHERE task_id=COALESCE(page.root_task_id, page.task_id) ORDER BY added_at, rowid) m) AS members
  FROM page ORDER BY ${inOrder}`)
    .all(...boundOf(whose), ...(onePerPlace ? wanted.values : []), ...kept.values, limit) as ListedRow[];
}

/** `answer` as its schema has it. Where a stored value does not fit, it is said in words whose it is and which. */
function answerOf<S extends z.ZodType>(
  schema: S,
  answer: { readonly rows: readonly { readonly taskId: string }[]; readonly [field: string]: unknown },
): z.output<S> {
  const read = schema.safeParse(answer);
  if (read.success) return read.data;
  const [list, index, ...field] = read.error.issues[0]?.path ?? [];
  const row = list === "rows" && typeof index === "number" ? answer.rows[index] : undefined;
  const issues = zodIssues(read.error);
  throw row === undefined
    ? new TaviError("INTERNAL", `The list of chats is malformed: ${issues.join("; ")}`, { details: { issues } })
    : keyedError("INTERNAL", "error.task.listUnreadable", { taskId: row.taskId, field: field.join(".") }, { details: { issues } });
}

/** A row as the answer has it, for its schema to check. */
function rowOf(row: ListedRow) {
  return {
    taskId: row.task_id,
    workspaceId: row.workspace_id,
    principalId: row.principal_id,
    status: row.session_status,
    origin: row.origin,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    delegated: row.delegated,
    ...(row.root_task_id === null ? {} : { rootTaskId: row.root_task_id }),
    ...(typeof row.prompt === "string" ? { promptPreview: row.prompt.slice(0, 256) } : {}),
    ...listedTitleOf({ ...row, conversation: row.section === "people" ? row.conversation : null }),
    ...optional("icon", chatIconOf(row)),
    summary: typeof row.summary === "string" && row.summary.length > 0 ? row.summary : null,
    summaryState: row.summary_state,
    ...(row.final_text === null ? {} : { lastText: clip(row.final_text, 256) }),
    needs: [
      row.approval ? "approval" : null,
      row.review ? "review" : null,
      row.question ? "question" : null,
      row.handoff ? "handoff" : null,
      row.connect_need ? "connect" : null,
    ].filter(Boolean),
    ownNeeds: TASK_NEEDS.filter((need) => row.own_needs?.split(",").includes(need) === true),
    ...(row.descendant_needs ? { descendantNeeds: row.descendant_needs.split(",") } : {}),
    ...(row.waits_for === null ? {} : { waitsFor: row.waits_for }),
    counts: { admissions: row.admissions, tools: row.tool_count },
    ...optional("channel", channelOf(row)),
    followUps: row.follow_ups,
    ...(row.chat_instructions === 1 ? { chatInstructions: true } : {}),
    ...(row.chat_kind === null ? {} : { chatKind: row.chat_kind }),
    ...(row.chat_kind === null && isDeviceChat({ creationOperationKey: row.operation_key }) ? { deviceChat: true } : {}),
    ...(row.device_id === null ? {} : { deviceId: row.device_id }),
    ...(row.parent_chat_id === null ? {} : { parentChatId: row.parent_chat_id }),
    ...(row.memory_mode === null ? {} : { memoryMode: row.memory_mode }),
    ...optional("conversationHome", conversationHomeOf(row.conversation_home)),
    section: row.section,
    place: placeOf(row.place),
    ...(row.pinned === 1 ? { pinned: true } : {}),
    ...(row.archived === 1 ? { archived: true } : {}),
    ...(row.unread === 1 ? { unread: true } : {}),
    ...(row.members === "[]" ? {} : { members: JSON.parse(row.members) as unknown }),
  };
}

/** What the sidebar shows of the chats, and how the devices are marked, whose rows are made of what they are. */
export interface QueriedSidebar {
  readonly chats: SidebarChats;
  readonly devices: SidebarDeviceMarks;
}

/** The chats of the sidebar (`tasks sidebar`): each section's first and its figures, what is pinned and what needs whoever asks. */
export function querySidebar(db: Database, workspaceId: string, viewer: TaskListViewer = {}): QueriedSidebar {
  const { reader, household = false, marksOf = reader ?? MAIN_ADMIN.principalId, accounts = false } = viewer;
  const whose: Whose = { reader, household, marksOf, accounts };
  const wanted = conditions();
  wanted.add("workspace_id = ?", workspaceId);
  wanted.add("worker = 0");
  wanted.add(IS_LISTED_SQL);
  if (reader !== undefined) wanted.add(REACHED_SQL, reader);
  // Every chat, though a sidebar shows few: a home has some thousands at most, and each section is counted whole.
  const all = db
    .prepare(`${listedCte({ whole: true, standing: true })}
  SELECT task_id AS taskId, place, section, pinned, archived, unread, ended, waits, nth FROM (
    SELECT task_id, place, section, pinned, archived, unread, ended, updated_at, ${WAITS_SQL} AS waits,
      row_number() OVER (PARTITION BY place ORDER BY ${WAITS_SQL} DESC, updated_at DESC, task_id DESC) AS nth
    FROM listed ${whereOf(wanted)}
  ) WHERE nth = 1 OR waits ORDER BY updated_at DESC, task_id DESC`)
    .all(...boundOf(whose), ...wanted.values) as {
    readonly taskId: string;
    readonly place: string;
    readonly section: TaskSection;
    readonly pinned: number;
    readonly archived: number;
    readonly unread: number;
    readonly ended: number;
    readonly waits: number;
    readonly nth: number;
  }[];
  const waiting = all.filter(({ waits }) => waits === 1);
  const needs = waiting.slice(0, SIDEBAR_NEEDS_MAX).map(({ taskId }) => taskId);
  const places = all.filter(({ nth }) => nth === 1);
  const listed = places.filter(({ archived, waits }) => archived === 0 || waits === 1);
  const chats = listed.filter(({ section }) => section !== "devices");
  const home = chats.find(({ section }) => section === "home")?.taskId;
  const pinned = chats
    .filter((row) => row.pinned === 1 && row.section !== "home")
    .slice(0, SIDEBAR_PINNED_MAX)
    .map(({ taskId }) => taskId);
  const above = new Set(pinned);
  const sectionOf = (section: SidebarChatSection): SidebarSectionList => {
    const rows = chats.filter((row) => row.section === section && !above.has(row.taskId));
    return {
      // A conversation is there once: its chats from before a /new are on the section's page, unless one was marked itself.
      first: rows
        .filter(({ ended, waits, unread }) => ended === 0 || waits === 1 || unread === 1)
        .slice(0, SIDEBAR_FIRST[section])
        .map(({ taskId }) => taskId),
      total: rows.length,
      needs: rows.filter(({ waits }) => waits === 1).length,
      unread: rows.filter(({ unread }) => unread === 1).length,
    };
  };
  const sections = Object.fromEntries(SIDEBAR_CHAT_SECTIONS.map((section) => [section, sectionOf(section)]));
  const spokenIn = places.filter(({ place }) => place.startsWith("device:")).map(({ taskId }) => taskId);
  const shown = new Set([
    ...(home === undefined ? [] : [home]),
    ...pinned,
    ...Object.values(sections).flatMap(({ first }) => first),
    ...needs,
    ...spokenIn,
  ]);
  const ids = conditions();
  ids.add("task_id IN (SELECT value FROM json_each(?))", JSON.stringify([...shown]));
  const marked = db
    .prepare(
      `SELECT subject_id AS id, pinned_at IS NOT NULL AS pinned, archived_at IS NOT NULL AS archived FROM tavi_sidebar_marks
       WHERE workspace_id = ? AND principal_id = ? AND kind = 'device' AND (pinned_at IS NOT NULL OR archived_at IS NOT NULL)`,
    )
    .all(workspaceId, marksOf) as { readonly id: string; readonly pinned: number; readonly archived: number }[];
  const resorted = db
    .prepare(`SELECT 1 FROM tavi_tasks WHERE workspace_id = ? AND principal_id = ? AND created_at < ${UNREAD_SINCE_SQL} LIMIT 1`)
    .pluck()
    .get(workspaceId, marksOf);
  return {
    chats: answerOf(SidebarChatsSchema, {
      rows: readRows(db, whose, { wanted: ids, limit: shown.size }).map((row) => rowOf({ ...row, final_text: null })),
      ...(home === undefined ? {} : { home }),
      pinned,
      sections,
      needs,
      needsTotal: waiting.length,
      archived: places.length - listed.length,
      ...(resorted === undefined ? {} : { resorted: true }),
    }),
    devices: Object.fromEntries(
      marked.map((one) => [
        one.id,
        { ...(one.pinned === 1 ? { pinned: true as const } : {}), ...(one.archived === 1 ? { archived: true as const } : {}) },
      ]),
    ),
  };
}

/** A conversation Home's facts from the mapping row the list joined: its kind, as the conversation recorded it, and its epoch. */
function conversationHomeOf(json: string | null): { readonly kind: "direct" | "group"; readonly epoch: number } | undefined {
  if (json === null) return undefined;
  const mapping = JSON.parse(json) as { readonly kind: string | null; readonly epoch: number | null };
  return { kind: mapping.kind === "group" ? "group" : "direct", epoch: mapping.epoch ?? 0 };
}

const optional = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
const labelled = (kind: TaskChannel["kind"], label: string | null): TaskChannel =>
  label === null || label.trim() === "" ? { kind } : { kind, label: clip(label, 256) };

/**
 * Where a task came from. A routine's run is
 * named first, whatever origin its task records; then the origin decides.
 * Undefined for a task with no origin that no routine ran.
 */
function channelOf(row: {
  origin: string | null;
  routine_name: string | null;
  connection_id: string | null;
  provider_id: string | null;
  reminder_text: string | null;
  schedule_name: string | null;
}): TaskChannel | undefined {
  if (row.routine_name !== null) return labelled("routine", row.routine_name);
  switch (row.origin) {
    // A messaging task's kind is its conversation's provider.
    case "messaging":
      return labelled(row.provider_id ?? "messaging", row.connection_id);
    case "reminder":
      return labelled("reminder", row.reminder_text === null ? null : clip(row.reminder_text, TASK_CHANNEL_LABEL_MAX));
    case "schedule":
      return labelled("schedule", row.schedule_name);
    case "agent":
      return { kind: "agent" };
    case "web":
      return { kind: "web" };
    case "cli":
    case "ipc":
      return { kind: "terminal" };
    default:
      return undefined;
  }
}

/**
 * A task's follow-up prompts, oldest first (`tasks prompts`). Undefined when
 * the task does not exist, or is in another workspace than the one named.
 */
export function queryTaskPrompts(db: Database, input: TaskPromptsFilters): TaskPromptsResult | undefined {
  const { taskId, workspaceId } = TaskPromptsFiltersSchema.parse(input);
  const task = db.prepare("SELECT workspace_id FROM tavi_tasks WHERE task_id=?").get(taskId) as { workspace_id: string } | undefined;
  if (task === undefined || (workspaceId !== undefined && task.workspace_id !== workspaceId)) return undefined;
  const rows = db
    .prepare(`SELECT a.created_at AS at, substr(json_extract(a.intent, '$.prompt'), 1, ${TASK_PROMPT_TEXT_MAX}) AS text FROM tavi_admissions a
    WHERE a.task_id=? AND ${FOLLOW_UP_SQL("a")} ORDER BY a.created_at, a.admission_id LIMIT ?`)
    .all(taskId, TASK_PROMPTS_LIMIT + 1) as { at: string; text: string }[];
  return TaskPromptsResultSchema.parse({
    action: "prompts",
    truncated: rows.length > TASK_PROMPTS_LIMIT,
    // SQLite counts characters, JavaScript UTF-16 units: clipped again here so an astral character cannot overrun the bound.
    items: rows.slice(0, TASK_PROMPTS_LIMIT).map((row) => ({ at: row.at, text: row.text.slice(0, TASK_PROMPT_TEXT_MAX) })),
  });
}

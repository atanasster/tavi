import { ChannelProviderIdSchema } from "./channels.js";
import { z } from "zod";
import { ChatIconSchema } from "./chat-icon.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import { TASK_NEEDS } from "./need-kinds.js";
import { CONVERSATION_HOME_KINDS } from "./messaging.js";
import { CHAT_KINDS, CHAT_MEMORY_MODES, TASK_ORIGINS } from "./ports/tasks.js";
import { TASK_SUMMARY_STATES, TASK_SUMMARY_TEXT_MAX } from "./task-summaries.js";
import { SIDEBAR_SECTIONS, SidebarLayoutSchema, SidebarPlaceSchema } from "./ui-preferences.js";

/** Session list bounds also keep worst-case escaped Unicode within one IPC frame. */
export const TASK_LIST_LIMIT = 100;
export const TASK_NEEDS_LIMIT = 128;
export const TASK_LIST_DEFAULT_LIMIT = 50;
/** The chat kinds a list may be narrowed to: the recorded kinds, and `chat` for a task with none. */
export const TASK_LIST_CHAT_KINDS = ["home", "side", "worker", "run", "chat"] as const;
/**
 * The part of the sidebar a chat is in: Home, or one of its sections (`mine`: only its reader is in it; `people`: a room,
 * or what somebody else said to Tavi; `automatic`: a run, or begun by a routine, a schedule or a reminder).
 */
export const TASK_SECTIONS = ["home", ...SIDEBAR_SECTIONS] as const;
export type TaskSection = (typeof TASK_SECTIONS)[number];
/**
 * A listed task's status. `idle` is a Home's between turns: a chat that
 * never ends is never `completed`, nor `failed` because
 * one turn failed — its latest turn is working, needs the reader, or is done.
 */
export const TASK_SESSION_STATUSES = [
  "submitted",
  "working",
  "input-required",
  "idle",
  "completed",
  "stopped",
  "canceled",
  "failed",
  "unknown",
] as const;
/** `updated`: last touched first (the session sidebar). `created`: the day the prompt was asked. */
export const TASK_LIST_ORDERS = ["updated", "created"] as const;
export type TaskListOrder = (typeof TASK_LIST_ORDERS)[number];
export const TaskNeedSchema = z.enum(TASK_NEEDS);
const needs = z
  .array(TaskNeedSchema)
  .max(TASK_NEEDS.length)
  .refine((items) => new Set(items).size === items.length, "needs must be a set");
/**
 * Where a task came from, as a reader names it:
 * the routine whose run it is, the reminder or schedule that started it, a
 * delegation (`agent`), or the front end — `web` for the canvas, `terminal`
 * for `tavi run`/`tavi chat` (`cli`, `ipc`). A messaging task's kind is its
 * channel's provider id (`telegram`, `mailgun`, any plugin's), or `messaging`
 * when its provider was never recorded, so this list is
 * not closed: `TaskChannelKindSchema` accepts any provider id.
 */
export const TASK_CHANNEL_KINDS = ["messaging", "routine", "reminder", "schedule", "agent", "web", "terminal"] as const;
export const TaskChannelKindSchema = ChannelProviderIdSchema;
export type TaskChannelKind = string;
/** Opaque keyset cursor. Only the owner interprets its contents. */
export const TaskListCursorSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/);
export const TaskListFiltersSchema = z
  .object({
    workspaceId: IdSchema.optional(),
    status: z.array(z.enum(TASK_SESSION_STATUSES)).max(TASK_SESSION_STATUSES.length).optional(),
    /** `ipc` also matches `web`: a canvas run was recorded as `ipc` before `web` existed. */
    origin: z.array(z.enum(TASK_ORIGINS)).max(TASK_ORIGINS.length).optional(),
    /** Tasks this person started only. */
    principalId: IdSchema.optional(),
    /** Tasks whose `channel` is one of these kinds; a task with no channel matches none. */
    channelKinds: z.array(TaskChannelKindSchema).min(1).max(32).optional(),
    /** Only these kinds of chat; `chat` is a task recorded with no kind. */
    chatKinds: z.array(z.enum(TASK_LIST_CHAT_KINDS)).min(1).max(TASK_LIST_CHAT_KINDS.length).optional(),
    /** Only these chats, whichever of them the reader reaches: one that is not listed is not there for them. */
    taskIds: z.array(IdSchema).min(1).max(TASK_LIST_DEFAULT_LIMIT).optional(),
    /** By the archive marks of whoever asks: without them, only them, or both (`any`, when absent). What needs them is listed under `no` too. */
    archived: z.enum(["no", "only", "any"]).optional(),
    /** Only what whoever asks has not read. */
    unread: z.literal(true).optional(),
    /** Only what they pinned. */
    pinned: z.literal(true).optional(),
    /** Only one section of the sidebar of whoever asks. */
    section: z.enum(TASK_SECTIONS).optional(),
    /** Only one place's chats, its earlier ones too: a routine's runs, those a device had, a conversation's from before its `/new`. */
    of: SidebarPlaceSchema.optional(),
    /** One row a place: of a routine or a schedule its last run, or one that needs whoever asks. */
    onePerPlace: z.literal(true).optional(),
    /** Only the side chats opened from this chat. */
    parentChatId: IdSchema.optional(),
    // SQLite stores UTC milliseconds; normalize accepted ISO precision to match.
    since: TimestampSchema.transform((value) => new Date(value).toISOString()).optional(),
    until: TimestampSchema.transform((value) => new Date(value).toISOString()).optional(),
    query: z.string().max(256).optional(),
    limit: z.number().int().min(1).max(TASK_LIST_LIMIT).optional(),
    cursor: TaskListCursorSchema.optional(),
    /** Absent: `updated`. The order also decides the column `since`/`until` bound; a cursor is valid only in its own order. */
    order: z.enum(TASK_LIST_ORDERS).optional(),
    /** Delegation workers are nested under their root (`delegated`) unless this is true. An inbox (`needs`) always includes them. */
    includeDelegated: z.boolean().optional(),
    /** Nonempty needs selects the complete matching inbox, ignoring limit/cursor, up to TASK_NEEDS_LIMIT. */
    needs: needs.optional(),
  })
  .strict()
  .refine((value) => value.since === undefined || value.until === undefined || value.since <= value.until, "since must not follow until");
export type TaskListFilters = z.infer<typeof TaskListFiltersSchema>;

/** A channel label's bound: a reminder's text is clipped to it. */
export const TASK_CHANNEL_LABEL_MAX = 60;
export const TaskChannelSchema = z
  .object({
    kind: TaskChannelKindSchema,
    /** The connection's id, the routine's or schedule's name, or the reminder's text; absent for the front ends and delegation. */
    label: z.string().min(1).max(256).optional(),
  })
  .strict();
export type TaskChannel = z.infer<typeof TaskChannelSchema>;

/** Projected durable session facts; never full prompts, tool payloads or credentials. */
export const TaskListRowSchema = z
  .object({
    taskId: IdSchema,
    workspaceId: IdSchema,
    /**
     * A status this build does not know (a newer owner's) reads as `unknown`, so a
     * list never fails on one row's status.
     */
    status: z.enum(TASK_SESSION_STATUSES).catch("unknown"),
    origin: z.enum(TASK_ORIGINS).nullable(),
    /**
     * The reader's rename, else for a conversation of `people` whose it is, or its room's name, else the generated title
     * when the task has one, else the first line of its prompt (`titleSource`).
     */
    title: z.string().max(120).optional(),
    /** Optional so an older owner's rows still parse; this owner sends it with every title. */
    titleSource: z.enum(["generated", "prompt", "reader", "home", "conversation"]).optional(),
    /** The picture its person gave it; absent, it has the one of its kind. */
    icon: ChatIconSchema.optional(),
    /** The generated one-line summary of what the task did, or null before one exists. */
    summary: z.string().max(TASK_SUMMARY_TEXT_MAX).nullable().optional(),
    /** Where the summary stands: null for a Home, or before the task's first admission. */
    summaryState: z.enum(TASK_SUMMARY_STATES).nullable().optional(),
    promptPreview: z.string().max(256).optional(),
    lastText: z.string().max(256).optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    /** Every need of the task and of its delegation workers (`descendantNeeds`), merged. */
    needs,
    /**
     * The task's own needs, without its workers': what an inbox shows on this
     * row, since a worker's own row carries its need. Optional so an older
     * owner's rows still parse; this owner always sends it.
     */
    ownNeeds: needs.optional(),
    /** The subset hoisted from descendants; live parent events must not clear it. */
    descendantNeeds: needs.optional(),
    /**
     * Somebody other than the reader the chat waits for, in a chat several people share: its needs are
     * the reader's own to answer, never this person's. Absent: nobody, or an older owner.
     */
    waitsFor: IdSchema.optional(),
    // Historical calls may predate a durable counter; unknown must never mean zero.
    counts: z.object({ admissions: z.number().int().nonnegative(), tools: z.number().int().nonnegative().nullable() }).strict(),
    // Optional so an older owner's rows still parse; this owner always sends the first two.
    principalId: IdSchema.optional(),
    /** Delegation workers whose root (their parent, for a row without one) is this task. */
    delegated: z.number().int().nonnegative().optional(),
    /** Set on a delegation worker's own row, listed only under `includeDelegated`. */
    rootTaskId: IdSchema.optional(),
    /** Where the task came from; absent for a task whose start no longer says (an older owner's rows too). */
    channel: TaskChannelSchema.optional(),
    /** Follow-up prompts: replies with text, not system wakes (`tasks prompts` lists them). Optional so an older owner's rows still parse. */
    followUps: z.number().int().nonnegative().optional(),
    /** The chat has instructions of its own in force. Absent: none, or an older owner. */
    chatInstructions: z.literal(true).optional(),
    /** How many notes the chat keeps, in force or proposed. Absent: none, or an older owner. */
    chatNotes: z.number().int().positive().optional(),
    /** What chat the task is; absent for an ordinary chat recorded before kinds. */
    chatKind: z.enum(CHAT_KINDS).optional(),
    /** The chat of a device served by name (`isDeviceChat`), where a chat grant lasts a day. Absent: not one, or an older owner. */
    deviceChat: z.literal(true).optional(),
    /** The device whose chat it is, or was. */
    deviceId: IdSchema.optional(),
    parentChatId: IdSchema.optional(),
    /** The chat's own memory mode: absent while memory is on, or from an older owner. */
    memoryMode: z.enum(CHAT_MEMORY_MODES).optional(),
    /**
     * Set when the task is a messaging conversation's Home: the current
     * epoch's task of a DM or group on a channel (never the owner's local
     * connection, never a forum topic's side chat). `kind` is read from the
     * conversation's ids, `epoch` counts its `/new`s. Absent: not one,
     * an ended epoch, or an older owner.
     */
    conversationHome: z
      .object({ kind: z.enum(CONVERSATION_HOME_KINDS), epoch: z.number().int().nonnegative() })
      .strict()
      .optional(),
    /** The part of the sidebar it is in, for whoever asks. Absent from an older owner. */
    section: z.enum(TASK_SECTIONS).optional(),
    /** Where the marks below are kept: the device, conversation or routine the chat is part of now, else the chat itself. Absent from an older owner. */
    place: SidebarPlaceSchema.optional(),
    /** As whoever asks marked its place. */
    pinned: z.literal(true).optional(),
    archived: z.literal(true).optional(),
    /**
     * It said something since they last read it, and is done. The chat a device speaks in is only when its last turn failed:
     * what it answers is heard there.
     */
    unread: z.literal(true).optional(),
    /** Who else is in the chat, first added first (`TaskRecord.members`). Absent: nobody, or an older owner. */
    members: z.array(IdSchema).min(1).optional(),
  })
  .strict();
export type TaskListRow = z.infer<typeof TaskListRowSchema>;
/** `tasks list`'s answer; `action` names which `tasks` answer it is. */
export const TaskListResultSchema = z
  .object({
    action: z.literal("list"),
    rows: z.array(TaskListRowSchema).max(TASK_NEEDS_LIMIT),
    nextCursor: TaskListCursorSchema.optional(),
    truncated: z.boolean(),
  })
  .strict();
export type TaskListResult = z.infer<typeof TaskListResultSchema>;

/**
 * The most pinned chats that stand on top of the sidebar, any more in their own sections; and the most that need the
 * person whose rows it holds, every one counted.
 */
export const SIDEBAR_PINNED_MAX = 40;
export const SIDEBAR_NEEDS_MAX = 40;

/** The sections with chats in them: `devices` has rows of its own. */
export const SIDEBAR_CHAT_SECTIONS = SIDEBAR_SECTIONS.filter((section) => section !== "devices");
export type SidebarChatSection = (typeof SIDEBAR_CHAT_SECTIONS)[number];
/** What the sidebar says of one of them. One of `pinned` is in none of its figures: it stands above them. */
export const SidebarSectionListSchema = z.strictObject({
  /** Its first chats (`SIDEBAR_FIRST`), the one last touched first. */
  first: z.array(IdSchema),
  /** How many rows it has; the archived are not counted, unless they need the person. */
  total: z.number().int().nonnegative(),
  needs: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
});
export type SidebarSectionList = z.infer<typeof SidebarSectionListSchema>;

/**
 * A device as its row in the sidebar says it. Of one that is the household's a member is told what it is, where, and
 * whether it is there: `closed`, for what is said to it is an admin's to read, and nothing that would say who is at home.
 */
export const SidebarDeviceSchema = z.strictObject({
  id: IdSchema,
  name: z.string(),
  room: z.string().optional(),
  /** It is one person's, while people have accounts here: whoever asks. */
  mine: z.literal(true).optional(),
  closed: z.literal(true).optional(),
  /** It has a chat of its own: a box of buttons has none. */
  talks: z.literal(true).optional(),
  connected: z.boolean(),
  /**
   * It should be there and is not, since then, where whoever asks may know. One that sleeps between its reports is not away.
   * `comes`: it comes and goes, so that it is away is no fault.
   */
  away: z.strictObject({ since: TimestampSchema.optional(), comes: z.literal(true).optional() }).optional(),
  batteryLow: z.literal(true).optional(),
  /** What it says of itself waits for whoever asks to approve it: for the first time (`pending`), or because it is another now. */
  waits: z.enum(["pending", "changed"]).optional(),
  /** The first thing it measures, unless it is too old to go by. */
  reading: z.strictObject({ value: z.number(), unit: z.string().optional() }).optional(),
  pinned: z.literal(true).optional(),
  /** Hidden from the list. */
  archived: z.literal(true).optional(),
});
export type SidebarDevice = z.infer<typeof SidebarDeviceSchema>;

/** How a person marked the devices that have rows, by id. */
export type SidebarDeviceMarks = Readonly<Record<string, Pick<SidebarDevice, "pinned" | "archived">>>;

/** The chats of `tasks sidebar`, as the database has them. */
export const SidebarChatsSchema = z.strictObject({
  /** Every chat that is named below, each once, with those that the devices speak in now; without `lastText`. */
  rows: z.array(TaskListRowSchema),
  home: IdSchema.optional(),
  pinned: z.array(IdSchema),
  sections: z.record(z.enum(SIDEBAR_CHAT_SECTIONS), SidebarSectionListSchema),
  /** What needs the person, wherever it is, up to `SIDEBAR_NEEDS_MAX`; `needsTotal` is all of it. */
  needs: z.array(IdSchema),
  needsTotal: z.number().int().nonnegative(),
  /** How many rows are archived and not listed for that. */
  archived: z.number().int().nonnegative(),
  /** The reader has chats from before the list was sorted by who is in them: they are told so once (`layout.told`). */
  resorted: z.literal(true).optional(),
});
export type SidebarChats = z.infer<typeof SidebarChatsSchema>;

/** `tasks sidebar`: what the whole sidebar shows, in one answer; a section's other rows are `tasks list` with `section`. */
export const TaskSidebarResultSchema = SidebarChatsSchema.extend({
  action: z.literal("sidebar"),
  /** By room in the household's own order, those with none last, and by name in each. */
  devices: z.array(SidebarDeviceSchema),
  layout: SidebarLayoutSchema,
});
export type TaskSidebarResult = z.infer<typeof TaskSidebarResultSchema>;

/** `tasks prompts`: at most this many follow-ups, oldest first. */
export const TASK_PROMPTS_LIMIT = 50;
/** Each follow-up's text is clipped to this many characters. */
export const TASK_PROMPT_TEXT_MAX = 500;
export const TaskPromptsFiltersSchema = z
  .object({
    taskId: IdSchema,
    /** When set, a task in another workspace is not found. */
    workspaceId: IdSchema.optional(),
  })
  .strict();
export type TaskPromptsFilters = z.infer<typeof TaskPromptsFiltersSchema>;
/**
 * A task's follow-up prompts: its `reply`
 * admissions that carry text, oldest first. The start prompt is the row's own,
 * a system wake has no text, and a refused reply never ran — none is listed.
 */
export const TaskPromptsResultSchema = z
  .object({
    action: z.literal("prompts"),
    items: z.array(z.object({ at: TimestampSchema, text: z.string().max(TASK_PROMPT_TEXT_MAX) }).strict()).max(TASK_PROMPTS_LIMIT),
    /** More follow-ups exist than `items` holds; the newest are left out. */
    truncated: z.boolean(),
  })
  .strict();
export type TaskPromptsResult = z.infer<typeof TaskPromptsResultSchema>;

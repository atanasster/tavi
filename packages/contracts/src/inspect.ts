import { z } from "zod";

import {
  CONTENT_LABEL_LIMITS,
  IntegritySchema,
  LabelRefSchema,
  type LabelSummary,
  LabelSummarySchema,
  utf8Bytes,
} from "./content-label.js";
import { redactToolText, scrubCredentialText } from "./redaction.js";
import { DEVICE_QOS_LEVELS, DEVICE_QOS_REASONS } from "./device-ipc.js";
import { PRIVATE_STATE_KEYS } from "./events.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import { MEMORY_KINDS } from "./memory.js";
import { ADMISSION_KINDS, TASK_STATUSES } from "./ports/tasks.js";

/**
 * The inspector feed (`inspect`): what the owner is doing, as ids and numbers, for a person or a test watching it on
 * the owner's own socket. It never carries text a person or a model wrote: no instruction, snippet, title, preference
 * value, mailbox text, tool input or output, request or reply. The few free-text fields (a model's name, an operation, a
 * reason, an outcome) are scrubbed of secrets and cut to `INSPECT_TEXT_MAX_BYTES` by the owner. A watch opens a
 * subscription that carries `inspect` frames, apart from a task's events: they never enter a task's event ring, and a
 * client that never watches never sees one. The device endpoint and the web bridge refuse the command.
 */

/** The feed's own version, in a watch's answer: it changes apart from the IPC and client protocols. */
export const INSPECT_FEED_VERSION = 1;
/** Frames a subscriber's queue holds; past it the oldest are dropped and counted in the next frame's `dropped`. */
export const INSPECT_QUEUE_FRAMES = 256;
/** The most one event may take, as JSON: an event past it is not sent. */
export const INSPECT_EVENT_MAX_BYTES = 8 * 1024;
/** The most a free-text field may take, in UTF-8 bytes, once scrubbed. */
export const INSPECT_TEXT_MAX_BYTES = 256;

/**
 * A free-text field as the feed carries it: secrets scrubbed (`scrubCredentialText`, then the credential shapes a
 * tool's output is masked for, `redactToolText`), then cut to
 * `INSPECT_TEXT_MAX_BYTES` UTF-8 bytes at a character boundary.
 */
export function inspectText(text: string): string {
  let scrubbed = redactToolText(scrubCredentialText(text)).text;
  if (utf8Bytes(scrubbed) <= INSPECT_TEXT_MAX_BYTES) return scrubbed;
  // Cut by code points, so no surrogate pair is split.
  const points = [...scrubbed];
  while (utf8Bytes(scrubbed) > INSPECT_TEXT_MAX_BYTES) {
    points.length = Math.max(0, points.length - Math.ceil((utf8Bytes(scrubbed) - INSPECT_TEXT_MAX_BYTES) / 4));
    scrubbed = points.join("");
  }
  return scrubbed;
}

const count = z.number().int().nonnegative();

/**
 * A label as the feed shows it: the summary without what each source says about itself (a ref's `title`, a page's
 * or a message's own words). Where it came from (`source`, `ref`, `host`) and when stay.
 */
export const InspectLabelSchema = LabelSummarySchema.extend({
  refs: z.array(LabelRefSchema.omit({ title: true })).max(CONTENT_LABEL_LIMITS.summaryRefs),
});
export type InspectLabel = z.infer<typeof InspectLabelSchema>;

/** `label` without its refs' titles (`InspectLabelSchema`). */
export function inspectLabel(label: LabelSummary): InspectLabel {
  return { ...label, refs: label.refs.map(({ title: _title, ...rest }) => rest) };
}
const tokens = count;
/** A free-text field: scrubbed by the owner, and short. */
const InspectTextSchema = z
  .string()
  .max(INSPECT_TEXT_MAX_BYTES)
  .refine((text) => utf8Bytes(text) <= INSPECT_TEXT_MAX_BYTES, `at most ${String(INSPECT_TEXT_MAX_BYTES)} bytes`);

/** The sections of a turn's context, as the manifest counts them. */
export const INSPECT_CONTEXT_SECTIONS = [
  "instructions",
  "device",
  "skills",
  "recommendedSkills",
  "preferences",
  "profile",
  "evidence",
  "mailbox",
  "tools",
  "history",
] as const;

/** A run opened: its ids, so the inspector can follow its task's own stream. */
const TaskSeenSchema = z.strictObject({
  kind: z.literal("task.seen"),
  workspaceId: IdSchema,
  taskId: IdSchema,
  parentTaskId: IdSchema.optional(),
  runId: IdSchema,
  /** How the run opened: a new task's start, a reply, an approval's or a deadline's resume, a cancel. */
  admissionKind: z.enum(ADMISSION_KINDS),
  /** The conversation (thread) the run belongs to, when it has one. */
  threadId: IdSchema.optional(),
});

/** What one model call of a turn was given, by section: counts and ids, never the text. */
const TurnContextSchema = z.strictObject({
  kind: z.literal("turn.context"),
  workspaceId: IdSchema,
  taskId: IdSchema,
  runId: IdSchema,
  attemptId: IdSchema.optional(),
  step: count,
  tokenEstimate: tokens,
  budgetTokens: tokens,
  sections: z
    .array(
      z.strictObject({
        name: z.enum(INSPECT_CONTEXT_SECTIONS),
        tokens,
        count,
        truncated: z.boolean(),
        omitted: count,
      }),
    )
    .max(INSPECT_CONTEXT_SECTIONS.length),
  evidence: z
    .array(
      z.strictObject({
        recordId: IdSchema,
        revisionId: IdSchema,
        kind: z.enum(MEMORY_KINDS),
        conflict: z.boolean(),
        superseded: z.boolean(),
      }),
    )
    .max(64),
  preferences: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(128),
        source: z.string().min(1).max(64),
        conflict: z.boolean(),
        revisionId: IdSchema.optional(),
      }),
    )
    .max(64),
  tools: z.array(z.strictObject({ id: z.string().min(1).max(128), tokens, deferred: z.boolean() })).max(128),
  history: z.strictObject({ messages: count, tokens, compacted: z.boolean() }),
  /**
   * Records and preferences counted, not listed: hidden by the operator's view of memory, of a kind the feed does not
   * name, or past the list's cap.
   */
  hidden: count,
  memoryUnavailable: z.boolean(),
  reducedReason: InspectTextSchema.optional(),
});

const UsageSchema = z.strictObject({
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  cachedInputTokens: count.optional(),
  reasoningTokens: count.optional(),
});

/** One model call, as the ledger records it: never its request or its reply. */
const ModelCallSchema = z.strictObject({
  kind: z.literal("model.call"),
  workspaceId: IdSchema.optional(),
  /** The task whose run made the call, when it was a task's: a watch of one task gets its calls alone. */
  taskId: IdSchema.optional(),
  callId: IdSchema,
  attemptId: IdSchema.optional(),
  runId: IdSchema.optional(),
  connectionId: IdSchema,
  model: InspectTextSchema,
  purpose: z.string().min(1).max(64),
  operation: InspectTextSchema.optional(),
  step: count.optional(),
  /** As the ledger has it: `started`, then how it settled. */
  state: z.enum(["started", "completed", "failed", "aborted", "uncertain"]),
  startedAt: TimestampSchema,
  finishedAt: TimestampSchema.optional(),
  durationMs: count.optional(),
  usage: UsageSchema.optional(),
  estimatedUsd: z.number().nonnegative().finite().optional(),
  priceRevision: z.string().max(64).optional(),
  systemHash: z.string().max(128).optional(),
  toolsHash: z.string().max(128).optional(),
  local: z.boolean(),
});

/**
 * The memory a model call of a turn answered with: the records by id and revision, the hidden counted, and how many
 * preferences applied (`turn.context` names them).
 */
const MemoryUsedSchema = z.strictObject({
  kind: z.literal("memory.used"),
  workspaceId: IdSchema,
  taskId: IdSchema,
  admissionId: IdSchema,
  records: z.array(z.strictObject({ recordId: IdSchema, revisionId: IdSchema })).max(64),
  preferences: count,
  hidden: count,
});

/** A memory proposed: by whom, from where, and its integrity. */
const MemoryProposedSchema = z.strictObject({
  kind: z.literal("memory.proposed"),
  workspaceId: IdSchema,
  recordId: IdSchema,
  revisionId: IdSchema,
  memoryKind: z.enum(MEMORY_KINDS),
  author: z.enum(["operator", "model"]),
  origin: z.enum(["tool", "capture", "idle-review", "consolidation", "device"]),
  integrity: IntegritySchema,
  originTaskId: IdSchema.optional(),
});

/** A turn's label changed (`tasks label` answers the same). */
const LabelChangedSchema = z.strictObject({
  kind: z.literal("label.changed"),
  workspaceId: IdSchema,
  taskId: IdSchema,
  label: InspectLabelSchema,
});

/** The heartbeat ticked. */
const HeartbeatTickSchema = z.strictObject({
  kind: z.literal("heartbeat.tick"),
  workspaceId: IdSchema.optional(),
  at: TimestampSchema,
  wakeReason: InspectTextSchema.optional(),
  outcome: InspectTextSchema,
});

/** A routine's run changed state. */
const RoutineRunSchema = z.strictObject({
  kind: z.literal("routine.run"),
  workspaceId: IdSchema.optional(),
  routineId: IdSchema,
  runId: IdSchema,
  state: z.string().min(1).max(64),
  at: TimestampSchema,
});

/** A line key: short, and never one of the private-state names, which no inspector frame carries at any depth. */
const DeviceLineKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(new RegExp(`^(?!(?:${PRIVATE_STATE_KEYS.join("|")})$)`));

/** A line of the device's own logs, as the file gets it: numbers, kinds and short words, never what was said. */
const DeviceLineSchema = z
  .record(DeviceLineKeySchema, z.union([InspectTextSchema, z.number().finite(), z.boolean(), z.null()]))
  .refine((line) => Object.keys(line).length <= 64, "at most 64 keys");

/** What the owner decided of a sensor observation (`decisions.jsonl`). */
const SensorDecisionSchema = z.strictObject({ kind: z.literal("sensor.decision"), line: DeviceLineSchema });

/** A spoken turn's or fast intent's timings (`stages.jsonl`). */
const StageTimingSchema = z.strictObject({ kind: z.literal("stage.timing"), line: DeviceLineSchema });

/** The device's state: the board's load, and the world as `tavi device status` shows it. */
const DeviceStateSchema = z.strictObject({
  kind: z.literal("device.state"),
  qos: z.strictObject({ level: z.enum(DEVICE_QOS_LEVELS), reasons: z.array(z.enum(DEVICE_QOS_REASONS)).max(DEVICE_QOS_REASONS.length) }),
  world: DeviceLineSchema.optional(),
});

export const InspectEventSchema = z.discriminatedUnion("kind", [
  TaskSeenSchema,
  TurnContextSchema,
  ModelCallSchema,
  MemoryUsedSchema,
  MemoryProposedSchema,
  LabelChangedSchema,
  HeartbeatTickSchema,
  RoutineRunSchema,
  SensorDecisionSchema,
  StageTimingSchema,
  DeviceStateSchema,
]);
export type InspectEvent = z.infer<typeof InspectEventSchema>;
export type InspectEventKind = InspectEvent["kind"];

export const INSPECT_EVENT_KINDS = [
  "task.seen",
  "turn.context",
  "model.call",
  "memory.used",
  "memory.proposed",
  "label.changed",
  "heartbeat.tick",
  "routine.run",
  "sensor.decision",
  "stage.timing",
  "device.state",
] as const satisfies readonly InspectEventKind[];

/**
 * Where the owner's emit points send inspector events. `active(kind)` is false unless some watch takes that kind: an
 * emit point asks it first and builds nothing when nobody watches. `emit` checks the event strictly and sends it to the
 * watches that take it.
 */
export interface InspectPort {
  readonly active: (kind: InspectEventKind) => boolean;
  readonly emit: (event: InspectEvent) => void;
}

/**
 * The `inspect` command, on the owner's own socket only. `watch` opens a subscription of `inspect` frames, of `kinds`
 * (all when absent), and of one task's when `taskId` is given (events tied to no task still come); it lasts until
 * `unsubscribe` or the connection ends. `snapshot` answers what can be read without having watched.
 */
export const InspectPayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("watch"),
    taskId: IdSchema.optional(),
    kinds: z.array(z.enum(INSPECT_EVENT_KINDS)).min(1).max(INSPECT_EVENT_KINDS.length).optional(),
  }),
  z.strictObject({ action: z.literal("snapshot"), taskId: IdSchema.optional() }),
]);
export type InspectPayload = z.infer<typeof InspectPayloadSchema>;

/** A watch's answer: its subscription, and the feed's version. */
export const InspectWatchResultSchema = z.strictObject({ subscriptionId: IdSchema, v: z.literal(INSPECT_FEED_VERSION) });
export type InspectWatchResult = z.infer<typeof InspectWatchResultSchema>;

/** How many tasks, plugins, model-call rows and turn contexts a snapshot carries at most. */
export const INSPECT_SNAPSHOT_LIMITS = { tasks: 100, plugins: 256, modelCalls: 50, contexts: 20 } as const;

/**
 * A snapshot's answer: what can be read without having watched. The live tasks (or the one asked for) with their
 * labels, `null` where a label cannot be read; each plugin's state; those tasks' newest ledger rows as `model.call`
 * events; the newest turn contexts the feed sent while some watch was open (a turn's context is not stored, so a turn
 * nobody watched has none); the last heartbeat tick; and on a device its load.
 */
export const InspectSnapshotSchema = z.strictObject({
  v: z.literal(INSPECT_FEED_VERSION),
  tasks: z
    .array(z.strictObject({ taskId: IdSchema, workspaceId: IdSchema, status: z.enum(TASK_STATUSES), label: InspectLabelSchema.nullable() }))
    .max(INSPECT_SNAPSHOT_LIMITS.tasks),
  plugins: z
    .array(z.strictObject({ pluginId: z.string().min(1).max(128), state: z.string().min(1).max(64) }))
    .max(INSPECT_SNAPSHOT_LIMITS.plugins),
  modelCalls: z.array(ModelCallSchema).max(INSPECT_SNAPSHOT_LIMITS.modelCalls),
  /** Newest first: `turn.context` events as the feed sent them. */
  contexts: z.array(TurnContextSchema).max(INSPECT_SNAPSHOT_LIMITS.contexts),
  heartbeat: HeartbeatTickSchema.optional(),
  device: DeviceStateSchema.optional(),
});
export type InspectSnapshot = z.infer<typeof InspectSnapshotSchema>;

/**
 * One inspector event on a watch: `seq` counts the subscription's frames, `at` is when the owner made it, and `dropped`
 * how many frames were dropped just before this one because the subscriber's queue was full.
 */
export const IpcInspectSchema = z.strictObject({
  type: z.literal("inspect"),
  subscriptionId: IdSchema,
  seq: count,
  at: TimestampSchema,
  dropped: count,
  event: InspectEventSchema,
});
export type IpcInspect = z.infer<typeof IpcInspectSchema>;

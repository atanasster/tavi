import {
  INSPECT_SNAPSHOT_LIMITS,
  type HeartbeatTickRecord,
  type InspectEvent,
  type InspectSnapshot,
  type LabelSummary,
  type ProviderAttempt,
  type TaskRecord,
} from "@tavi/contracts";

const LIVE = new Set<TaskRecord["status"]>(["admitted", "running", "waiting"]);

export interface InspectSnapshotDependencies {
  /** The newest tasks, any state; the snapshot keeps the live ones. */
  readonly tasks: () => Promise<readonly TaskRecord[]>;
  /** One task by id, any state and any age. */
  readonly task: (taskId: string) => Promise<TaskRecord | undefined>;
  /** A task's label as `tasks label` answers it; null when it cannot be read. */
  readonly label: (task: TaskRecord) => Promise<LabelSummary | null>;
  readonly plugins: () => Promise<readonly { readonly pluginId: string; readonly state: string }[]>;
  /** A run's ledger rows. */
  readonly modelCalls: (runId: string) => Promise<readonly ProviderAttempt[]>;
  /** A row as the feed shows it (`modelCallEvent`). */
  readonly modelCallEvent: (row: ProviderAttempt) => Promise<Extract<InspectEvent, { kind: "model.call" }>>;
  readonly lastTick: () => Promise<HeartbeatTickRecord | undefined>;
  readonly tickEvent: (tick: HeartbeatTickRecord) => Extract<InspectEvent, { kind: "heartbeat.tick" }>;
  /** The device's load and sensors now, on a device owner. */
  readonly device: () => Extract<InspectEvent, { kind: "device.state" }> | undefined;
}

/**
 * `inspect snapshot`: what can be read without having watched. The live tasks (or the one asked for) with their labels,
 * the plugins' states, those tasks' newest ledger rows as `model.call` events, the last heartbeat tick, and on a device
 * its load. A turn's context is not stored, so none is here.
 */
export async function inspectSnapshot(deps: InspectSnapshotDependencies, taskId?: string): Promise<InspectSnapshot> {
  const named = taskId === undefined ? undefined : await deps.task(taskId);
  const tasks =
    taskId === undefined
      ? (await deps.tasks()).filter((task) => LIVE.has(task.status)).slice(0, INSPECT_SNAPSHOT_LIMITS.tasks)
      : named === undefined
        ? []
        : [named];
  const rows = (await Promise.all(tasks.map((task) => deps.modelCalls(task.taskId))))
    .flat()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, INSPECT_SNAPSHOT_LIMITS.modelCalls);
  const tick = await deps.lastTick();
  const device = deps.device();
  return {
    v: 1,
    tasks: await Promise.all(
      tasks.map(async (task) => ({
        taskId: task.taskId,
        workspaceId: task.workspaceId,
        status: task.status,
        label: await deps.label(task),
      })),
    ),
    plugins: (await deps.plugins()).slice(0, INSPECT_SNAPSHOT_LIMITS.plugins),
    modelCalls: await Promise.all(rows.map((row) => deps.modelCallEvent(row))),
    ...(tick === undefined ? {} : { heartbeat: deps.tickEvent(tick) }),
    ...(device === undefined ? {} : { device }),
  };
}

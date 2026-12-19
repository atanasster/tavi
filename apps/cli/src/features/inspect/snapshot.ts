import {
  INSPECT_SNAPSHOT_LIMITS,
  inspectLabel,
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
  /** The newest turn contexts the feed sent, newest first: `taskId`'s alone when given (`InspectHub.contexts`). */
  readonly contexts: (taskId?: string) => readonly Extract<InspectEvent, { kind: "turn.context" }>[];
  /** Which of these memory revisions are still kept: a forgotten record's are not. */
  readonly liveRevisions: (revisionIds: readonly string[]) => Promise<readonly string[]>;
  readonly lastTick: () => Promise<HeartbeatTickRecord | undefined>;
  readonly tickEvent: (tick: HeartbeatTickRecord) => Extract<InspectEvent, { kind: "heartbeat.tick" }>;
  /** The device's load and sensors now, on a device owner. */
  readonly device: () => Extract<InspectEvent, { kind: "device.state" }> | undefined;
}

/**
 * A plugin's state as `inspect snapshot` names it: `not_installed` for a built-in whose package is not installed
 * (its setting would say "enabled" while nothing runs, SER8 INST-19), else its phase, else its setting.
 */
export function snapshotPluginState(plugin: { readonly installed?: boolean; readonly phase?: string; readonly enabled: boolean }): string {
  if (plugin.installed === false) return "not_installed";
  return plugin.phase ?? (plugin.enabled ? "enabled" : "disabled");
}

/**
 * `inspect snapshot`: what can be read without having watched. The live tasks (or the one asked for) with their labels,
 * the plugins' states, those tasks' newest ledger rows as `model.call` events, the newest turn contexts the feed sent
 * while some watch was open (a turn's context is stored nowhere else), the last heartbeat tick, and on a device its load.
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
        label: await deps.label(task).then((label) => (label === null ? null : inspectLabel(label))),
      })),
    ),
    plugins: (await deps.plugins()).slice(0, INSPECT_SNAPSHOT_LIMITS.plugins),
    modelCalls: await Promise.all(rows.map((row) => deps.modelCallEvent(row))),
    contexts: await withoutForgotten(deps, deps.contexts(taskId).slice(0, INSPECT_SNAPSHOT_LIMITS.contexts)),
    ...(tick === undefined ? {} : { heartbeat: deps.tickEvent(tick) }),
    ...(device === undefined ? {} : { device }),
  };
}

type TurnContext = Extract<InspectEvent, { kind: "turn.context" }>;

/**
 * The kept contexts as they may be shown now: a record forgotten since a turn used it is named no more. Its evidence
 * and preference entries go, counted in `hidden`, so its id resolves to "not found" and is not shown beside it.
 */
async function withoutForgotten(deps: InspectSnapshotDependencies, contexts: readonly TurnContext[]): Promise<TurnContext[]> {
  const named = [
    ...new Set(
      contexts.flatMap((context) => [
        ...context.evidence.map((entry) => entry.revisionId),
        ...context.preferences.flatMap((entry) => (entry.revisionId === undefined ? [] : [entry.revisionId])),
      ]),
    ),
  ];
  const live = new Set(named.length === 0 ? [] : await deps.liveRevisions(named));
  return contexts.map((context) => {
    const evidence = context.evidence.filter((entry) => live.has(entry.revisionId));
    const preferences = context.preferences.filter((entry) => entry.revisionId === undefined || live.has(entry.revisionId));
    const gone = context.evidence.length - evidence.length + (context.preferences.length - preferences.length);
    return gone === 0 ? context : { ...context, evidence, preferences, hidden: context.hidden + gone };
  });
}

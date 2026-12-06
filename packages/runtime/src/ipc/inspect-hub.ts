import {
  INSPECT_EVENT_KINDS,
  INSPECT_EVENT_MAX_BYTES,
  INSPECT_FEED_VERSION,
  INSPECT_QUEUE_FRAMES,
  INSPECT_SNAPSHOT_LIMITS,
  InspectEventSchema,
  TaviError,
  type InspectEvent,
  type InspectEventKind,
  type InspectPort,
  type InspectWatchResult,
  type IpcInspect,
} from "@tavi/contracts";

/**
 * The owner's inspector feed (`inspect watch`): who watches, and what each is sent.
 *
 * - **Nothing is built when nobody watches.** An emit point asks `active(kind)` first; it is false unless some watch
 *   takes that kind, and then the caller builds nothing.
 * - **Strict, and small.** An event is parsed against `InspectEventSchema` (strict objects: an undeclared key fails)
 *   and measured as JSON; one that fails either is reported and sent to nobody.
 * - **A bounded queue per watch.** A watch holds at most `INSPECT_QUEUE_FRAMES` frames its connection has not taken;
 *   past that the oldest go, and the next frame sent says how many in `dropped`. A watcher that reads slowly loses
 *   frames, never the owner its memory.
 * - **Apart from the tasks.** Frames go on the watch's own subscription (`sendInspect`), never into a task's ring.
 * - **The newest turn contexts, kept.** A turn's context is stored nowhere else, so the hub keeps the last
 *   `INSPECT_SNAPSHOT_LIMITS.contexts` `turn.context` events it sent, for a snapshot to show. Only what some watch took
 *   is there: nothing is built for it while nobody watches.
 */

/** What the hub needs of an IPC connection: `IpcConnection`'s inspect surface. */
export interface InspectHubConnection {
  readonly createSubscription: (input: {
    readonly subscriptionId: string;
    readonly requestId: string;
    readonly onDropped: (reason: string) => void;
    readonly inspect: true;
  }) => void;
  readonly dropSubscription: (subscriptionId: string) => void;
  readonly sendInspect: (subscriptionId: string, frame: Omit<IpcInspect, "type" | "subscriptionId">) => boolean;
  readonly backlogBytes: () => number;
  readonly onClose: (listener: () => void) => () => void;
}

export interface InspectHubOptions {
  readonly newSubscriptionId: () => string;
  /** The time a frame is stamped with, as an ISO timestamp; injectable for tests. */
  readonly now?: () => string;
  /** Past this many bytes of the connection's backlog, frames wait in the watch's queue. Default 1 MiB. */
  readonly pauseBytes?: number;
  /** How long a queue waiting on its connection's backlog waits before it is tried again. Default 100 ms. */
  readonly retryMs?: number;
  /** Frames a watch's queue holds. Default `INSPECT_QUEUE_FRAMES`. */
  readonly queueFrames?: number;
  /** An event refused (not strict, or too large), or a reporter's own failure. */
  readonly onError?: (error: unknown) => void;
}

export interface InspectHubWatchInput {
  readonly connection: InspectHubConnection;
  readonly requestId: string;
  readonly taskId?: string | undefined;
  readonly kinds?: readonly InspectEventKind[] | undefined;
}

export interface InspectHub extends InspectPort {
  watch(input: InspectHubWatchInput): InspectWatchResult;
  /** Whether `subscriptionId` is a watch of `connection`'s. */
  owns(connection: InspectHubConnection, subscriptionId: string): boolean;
  unwatch(connection: InspectHubConnection, subscriptionId: string): void;
  /** Watches open now, on every connection. */
  count(): number;
  /** The newest `turn.context` events sent, newest first: `taskId`'s alone when given. */
  contexts(taskId?: string): Extract<InspectEvent, { kind: "turn.context" }>[];
  close(): void;
}

interface Watch {
  readonly id: string;
  readonly connection: InspectHubConnection;
  readonly taskId: string | undefined;
  readonly kinds: ReadonlySet<InspectEventKind> | undefined;
  readonly queue: { readonly at: string; readonly event: InspectEvent }[];
  seq: number;
  dropped: number;
  retry: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
  readonly detachClose: () => void;
}

/** 1 MiB: a watch's frames wait while its connection holds more than this for its peer. */
const DEFAULT_PAUSE_BYTES = 1024 * 1024;

export function createInspectHub(options: InspectHubOptions): InspectHub {
  const now = options.now ?? (() => new Date().toISOString());
  const pauseBytes = options.pauseBytes ?? DEFAULT_PAUSE_BYTES;
  const retryMs = options.retryMs ?? 100;
  const queueFrames = options.queueFrames ?? INSPECT_QUEUE_FRAMES;
  const watches = new Map<string, Watch>();
  /** Watches that take each kind: `active` reads it, so an emit point costs one lookup when nobody watches. */
  const takers = new Map<InspectEventKind, number>();
  const encoder = new TextEncoder();
  /** The newest turn contexts sent, oldest first. */
  const recentContexts: Extract<InspectEvent, { kind: "turn.context" }>[] = [];

  const report = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // A reporter that throws must not break the hub.
    }
  };
  const counted = (watch: Watch, step: 1 | -1): void => {
    for (const kind of watch.kinds ?? INSPECT_EVENT_KINDS) {
      const next = (takers.get(kind) ?? 0) + step;
      if (next <= 0) takers.delete(kind);
      else takers.set(kind, next);
    }
  };

  function end(watch: Watch): void {
    if (watch.closed) return;
    watch.closed = true;
    watches.delete(watch.id);
    counted(watch, -1);
    if (watch.retry !== undefined) clearTimeout(watch.retry);
    watch.queue.length = 0;
    watch.detachClose();
  }

  /** Sends what the queue holds while the connection has room; a connection that refuses a frame ends the watch. */
  function flush(watch: Watch): void {
    while (!watch.closed && watch.queue.length > 0) {
      if (watch.connection.backlogBytes() > pauseBytes) {
        watch.retry ??= setTimeout(() => {
          watch.retry = undefined;
          flush(watch);
        }, retryMs);
        return;
      }
      const next = watch.queue.shift();
      if (next === undefined) return;
      const frame = { seq: watch.seq, at: next.at, dropped: watch.dropped, event: next.event };
      watch.seq += 1;
      watch.dropped = 0;
      if (!watch.connection.sendInspect(watch.id, frame)) end(watch);
    }
  }

  const takes = (watch: Watch, event: InspectEvent): boolean => {
    if (watch.kinds !== undefined && !watch.kinds.has(event.kind)) return false;
    if (watch.taskId === undefined) return true;
    // A watch on one task gets that task's events, and those tied to no task.
    const taskId = "taskId" in event ? event.taskId : "originTaskId" in event ? event.originTaskId : undefined;
    return taskId === undefined || taskId === watch.taskId;
  };

  return {
    active: (kind) => (takers.get(kind) ?? 0) > 0,

    emit(event) {
      if (!((takers.get(event.kind) ?? 0) > 0)) return;
      const parsed = InspectEventSchema.safeParse(event);
      if (!parsed.success) {
        report(new TaviError("INVALID_INPUT", `an inspector event of kind ${event.kind} is not as its schema says; it was not sent`));
        return;
      }
      const bytes = encoder.encode(JSON.stringify(parsed.data)).length;
      if (bytes > INSPECT_EVENT_MAX_BYTES) {
        report(
          new TaviError(
            "BUDGET_EXCEEDED",
            `an inspector event of kind ${event.kind} takes ${bytes} bytes, past ${INSPECT_EVENT_MAX_BYTES}; it was not sent`,
          ),
        );
        return;
      }
      const at = now();
      if (parsed.data.kind === "turn.context") {
        recentContexts.push(parsed.data);
        if (recentContexts.length > INSPECT_SNAPSHOT_LIMITS.contexts) recentContexts.shift();
      }
      for (const watch of [...watches.values()]) {
        if (watch.closed || !takes(watch, parsed.data)) continue;
        watch.queue.push({ at, event: parsed.data });
        if (watch.queue.length > queueFrames) {
          const over = watch.queue.length - queueFrames;
          watch.queue.splice(0, over);
          watch.dropped += over;
        }
        flush(watch);
      }
    },

    watch(input) {
      const id = options.newSubscriptionId();
      let detach = (): void => {};
      const watch: Watch = {
        id,
        connection: input.connection,
        taskId: input.taskId,
        kinds: input.kinds === undefined ? undefined : new Set(input.kinds),
        queue: [],
        seq: 0,
        dropped: 0,
        retry: undefined,
        closed: false,
        detachClose: () => {
          detach();
        },
      };
      // A transport drop (backlog, or a failed creating response) ends the watch too. Throws for a connection that
      // holds no more subscriptions, before anything is counted.
      input.connection.createSubscription({ subscriptionId: id, requestId: input.requestId, onDropped: () => end(watch), inspect: true });
      watches.set(id, watch);
      counted(watch, 1);
      detach = input.connection.onClose(() => end(watch));
      return { subscriptionId: id, v: INSPECT_FEED_VERSION };
    },

    owns: (connection, subscriptionId) => watches.get(subscriptionId)?.connection === connection,

    unwatch(connection, subscriptionId) {
      const watch = watches.get(subscriptionId);
      if (watch?.connection !== connection) return;
      end(watch);
      connection.dropSubscription(subscriptionId);
    },

    count: () => watches.size,

    contexts: (taskId) => recentContexts.filter((context) => taskId === undefined || context.taskId === taskId).reverse(),

    close() {
      for (const watch of [...watches.values()]) {
        end(watch);
        watch.connection.dropSubscription(watch.id);
      }
    },
  };
}

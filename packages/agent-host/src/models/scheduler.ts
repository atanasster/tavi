import type { ModelCallSite, ModelEvent, ModelOutcome, ModelPort } from "@tavi/contracts";

/**
 * One local model, shared fairly between the person and the background.
 *
 * A small device runs one model on one server, which answers one call at a
 * time; a memory review or a summary that starts just before the person
 * speaks makes the spoken turn wait for it. The scheduler puts each call in a
 * class by its call site:
 *
 * - **interactive**: a chat's own steps, and anything with no site;
 * - **turn-internal**: work a turn does for itself or waits on (a fold's
 *   summary and its epoch flush, a page extraction, an image read, the
 *   injection classifier, a sub-agent the chat started, a spoken turn's
 *   prompt read ahead from a partial transcript) — never delayed;
 * - **background**: heartbeat ticks, ideas, routines' research, memory
 *   review, consolidation and task summaries.
 *
 * Interactive and turn-internal calls go straight through, and one starting
 * on a connection takes the model back from any background call in flight on
 * it: that call is aborted and goes back to the head of the queue, to be sent
 * again from the start at the next idle moment. Its caller sees only the run
 * that finished — a background call's events are held until then — and the
 * ledger keeps each run as its own attempt. A background call waits until its
 * connection has had no foreground call for `idleMs`, runs alone, and is never
 * deferred longer than `maxDeferMs`: past that it runs at the next moment no
 * foreground call is in flight, however short the gap.
 *
 * The scheduler wraps the accounted port, so a held call is checked against
 * its connection's current configuration, and opens its ledger row, only when
 * it is sent. A caller's own time limit should not count the wait: the
 * `onHold` option is told when the call starts and stops waiting, and
 * {@link holdableTimeout} is a deadline that pauses meanwhile.
 *
 * Calls are grouped per connection id: two connections never wait for each
 * other. Embeddings are not scheduled.
 */

export type ModelCallPriority = "interactive" | "turn-internal" | "background";

const TURN_INTERNAL_SITES: ReadonlySet<ModelCallSite> = new Set([
  "compaction",
  // Awaited by the fold that rolls the epoch over: holding it would hold the person's turn.
  "epoch-flush",
  "extract",
  "extract-repair",
  "find",
  "vision",
  "classifier",
  // A sub-agent the person's chat started, often while the chat goes on.
  "worker",
  // The prompt of the turn the person is still speaking: the turn reuses what it read.
  "prefill",
  // A device's screen is waiting on it, and the person's next words end it (`device brief`).
  "brief",
]);
const BACKGROUND_SITES: ReadonlySet<ModelCallSite> = new Set([
  "heartbeat",
  "ideas",
  "routine-research",
  "routine-synthesis",
  "memory-review",
  "consolidation",
  "summarizer",
  "idle-fold",
  "warm-up",
]);

/** A call's class, from where it was made. A routine's evaluation runs against its own deadline, so it is not held. */
export function priorityOfSite(site: ModelCallSite | undefined): ModelCallPriority {
  if (site === undefined) return "interactive";
  if (TURN_INTERNAL_SITES.has(site)) return "turn-internal";
  return BACKGROUND_SITES.has(site) ? "background" : "interactive";
}

/** Six hours: a background call is never put off for longer. */
const DEFAULT_MAX_DEFER_MS = 6 * 60 * 60 * 1000;

export interface ModelSchedulerOptions {
  /** How long a connection must have had no foreground call before a background one starts. */
  readonly idleMs: number;
  /** The longest a background call waits; past it, it runs at the next gap. Default: six hours. */
  readonly maxDeferMs?: number;
  /** Injectable clock and timer, for tests. */
  readonly now?: () => number;
  readonly setTimeout?: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

/** What `tavi doctor` reports: the settings, and what the scheduler has done since the owner started. */
export interface ModelSchedulerStatus {
  readonly idleMs: number;
  readonly maxDeferMs: number;
  /** Background calls waiting now, over every connection. */
  readonly waiting: number;
  /** Background calls a foreground call took the model back from (each sent again later). */
  readonly preempted: number;
  /** Background calls that ran past `maxDeferMs` without an idle gap. */
  readonly forced: number;
}

interface Waiter {
  readonly enqueuedAt: number;
  readonly start: () => void;
}

interface ConnectionState {
  foreground: number;
  lastForegroundEnd: number;
  readonly running: Set<AbortController>;
  /** Background calls let through whose call has not started yet: they hold the connection as a running one does. */
  starting: number;
  readonly queue: Waiter[];
  timer: unknown;
}

/** The reason a preempted background call is aborted with. */
export class BackgroundCallPreempted extends Error {
  constructor(connectionId: string) {
    super(`a foreground call on ${connectionId} took the model`);
    this.name = "BackgroundCallPreempted";
  }
}

export interface ModelScheduler {
  /** `port`, with every `stream` scheduled. */
  port(port: ModelPort): ModelPort;
  status(): ModelSchedulerStatus;
}

/**
 * A deadline of `ms` that does not run while a call is held: pass `signal` as (part of) the call's signal and
 * `hold` as its `onHold`. Without a scheduler `hold` is never called, and it is a plain timeout. Holds are
 * counted, so calls made together under one deadline pause it until none of them is held.
 */
export function holdableTimeout(ms: number): {
  readonly signal: AbortSignal;
  readonly hold: (held: boolean) => void;
  /** The work ended first: the deadline is let go, and never aborts. */
  readonly clear: () => void;
} {
  const controller = new AbortController();
  let remaining = ms;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let holds = 0;
  const run = (): void => {
    startedAt = Date.now();
    timer = setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), remaining);
    // A deadline never keeps the process alive on its own, as `AbortSignal.timeout` does not.
    (timer as { unref?: () => void }).unref?.();
  };
  run();
  return {
    signal: controller.signal,
    clear: () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      holds = Number.POSITIVE_INFINITY;
    },
    hold: (held) => {
      holds = Math.max(0, holds + (held ? 1 : -1));
      if (controller.signal.aborted) return;
      if (held && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        remaining = Math.max(0, remaining - (Date.now() - startedAt));
      } else if (!held && holds === 0 && timer === undefined) {
        run();
      }
    },
  };
}

export function createModelScheduler(options: ModelSchedulerOptions): ModelScheduler {
  const now = options.now ?? Date.now;
  const setTimer = options.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const maxDeferMs = options.maxDeferMs ?? DEFAULT_MAX_DEFER_MS;
  const states = new Map<string, ConnectionState>();
  let preempted = 0;
  let forced = 0;

  const stateOf = (connectionId: string): ConnectionState => {
    let state = states.get(connectionId);
    if (state === undefined) {
      state = { foreground: 0, lastForegroundEnd: Number.NEGATIVE_INFINITY, running: new Set(), starting: 0, queue: [], timer: undefined };
      states.set(connectionId, state);
    }
    return state;
  };

  /** Starts the next background call when its connection is free, or sets a timer for when it will be. */
  const pump = (state: ConnectionState): void => {
    if (state.timer !== undefined) {
      clearTimer(state.timer);
      state.timer = undefined;
    }
    if (state.foreground > 0 || state.running.size > 0 || state.starting > 0) return;
    const next = state.queue[0];
    if (next === undefined) return;
    const at = now();
    const idleFor = at - state.lastForegroundEnd;
    const waited = at - next.enqueuedAt;
    if (idleFor >= options.idleMs || waited >= maxDeferMs) {
      if (idleFor < options.idleMs) forced += 1;
      state.queue.shift();
      state.starting += 1;
      next.start();
      return;
    }
    state.timer = setTimer(() => pump(state), Math.min(options.idleMs - idleFor, maxDeferMs - waited));
  };

  /** Waits for the connection to let a background call through; `enqueuedAt` keeps a preempted call's place in time. */
  const admitted = (state: ConnectionState, caller: AbortSignal, enqueuedAt: number, first: boolean): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (caller.aborted) {
        reject(caller.reason);
        return;
      }
      const waiter: Waiter = {
        enqueuedAt,
        start: () => {
          caller.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = (): void => {
        const index = state.queue.indexOf(waiter);
        if (index >= 0) state.queue.splice(index, 1);
        reject(caller.reason);
        pump(state);
      };
      caller.addEventListener("abort", onAbort, { once: true });
      // A preempted call goes back to the head of the queue: it was let through first.
      if (first) state.queue.push(waiter);
      else state.queue.unshift(waiter);
      pump(state);
    });

  const scheduled =
    (inner: ModelPort): ModelPort["stream"] =>
    async (request, callOptions) => {
      const state = stateOf(request.connectionId);
      const { onHold, ...forwarded } = callOptions;
      if (priorityOfSite(callOptions.site) !== "background") {
        state.foreground += 1;
        for (const controller of state.running) {
          preempted += 1;
          controller.abort(new BackgroundCallPreempted(request.connectionId));
        }
        try {
          return await inner.stream(request, forwarded);
        } finally {
          state.foreground -= 1;
          state.lastForegroundEnd = now();
          pump(state);
        }
      }
      const caller = callOptions.signal;
      const enqueuedAt = now();
      for (let first = true; ; first = false) {
        onHold?.(true);
        try {
          await admitted(state, caller, enqueuedAt, first);
        } finally {
          onHold?.(false);
        }
        const controller = new AbortController();
        const forward = (): void => controller.abort(caller.reason);
        caller.addEventListener("abort", forward, { once: true });
        state.starting -= 1;
        state.running.add(controller);
        // A cancellation between the hand-off and here, or a foreground call that started meanwhile, stops it at once.
        if (caller.aborted) controller.abort(caller.reason);
        else if (state.foreground > 0) {
          preempted += 1;
          controller.abort(new BackgroundCallPreempted(request.connectionId));
        }
        // Held until the call is done: a preempted run's events never reach the caller.
        const events: ModelEvent[] = [];
        let result: { readonly ok: true; readonly outcome: ModelOutcome } | { readonly ok: false; readonly error: unknown };
        try {
          result = {
            ok: true,
            outcome: await inner.stream(request, { ...forwarded, signal: controller.signal, onEvent: (event) => events.push(event) }),
          };
        } catch (error) {
          result = { ok: false, error };
        } finally {
          caller.removeEventListener("abort", forward);
          state.running.delete(controller);
        }
        if (controller.signal.reason instanceof BackgroundCallPreempted && !caller.aborted) {
          // `admitted` pumps the queue, with this call back at its head.
          continue;
        }
        pump(state);
        for (const event of events) callOptions.onEvent(event);
        if (!result.ok) throw result.error;
        return result.outcome;
      }
    };

  return {
    port: (inner) => ({ ...inner, stream: scheduled(inner) }),
    status: () => ({
      idleMs: options.idleMs,
      maxDeferMs,
      waiting: [...states.values()].reduce((sum, state) => sum + state.queue.length, 0),
      preempted,
      forced,
    }),
  };
}

import {
  INSPECT_EVENT_KINDS,
  INSPECT_EVENT_MAX_BYTES,
  INSPECT_FEED_VERSION,
  INSPECT_SNAPSHOT_LIMITS,
  type InspectEvent,
  type IpcInspect,
} from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInspectHub, type InspectHubConnection } from "../src/ipc/inspect-hub.js";

type Sent = Omit<IpcInspect, "type">;

/** A connection that records what it is sent; `backlog` stands for what it holds for its peer. */
function fakeConnection(backlog: () => number = () => 0) {
  const sent: Sent[] = [];
  const subscriptions = new Map<string, (reason: string) => void>();
  const closers: (() => void)[] = [];
  let closed = false;
  const connection: InspectHubConnection = {
    createSubscription: ({ subscriptionId, onDropped, inspect }) => {
      expect(inspect).toBe(true);
      subscriptions.set(subscriptionId, onDropped);
    },
    dropSubscription: (subscriptionId) => {
      subscriptions.delete(subscriptionId);
    },
    sendInspect: (subscriptionId, frame) => {
      if (closed || !subscriptions.has(subscriptionId)) return false;
      sent.push({ subscriptionId, ...frame });
      return true;
    },
    backlogBytes: backlog,
    onClose: (listener) => {
      closers.push(listener);
      return () => {
        closers.splice(closers.indexOf(listener), 1);
      };
    },
  };
  return {
    connection,
    sent,
    subscriptions,
    close() {
      closed = true;
      for (const closer of [...closers]) closer();
    },
  };
}

function hub(options: { queueFrames?: number; onError?: (error: unknown) => void } = {}) {
  let counter = 0;
  return createInspectHub({
    newSubscriptionId: () => `inspect-${String((counter += 1))}`,
    now: () => "2026-12-06T10:00:00.000Z",
    retryMs: 10,
    ...options,
  });
}

const tick = (n: number): Extract<InspectEvent, { kind: "heartbeat.tick" }> => ({
  kind: "heartbeat.tick",
  at: "2026-12-06T10:00:00.000Z",
  outcome: `tick ${String(n)}`,
});
const label = (taskId: string): InspectEvent => ({
  kind: "label.changed",
  workspaceId: "default",
  taskId,
  label: { integrity: "trusted", sources: [], principals: [], confidentiality: "personal", refs: [] },
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the inspect hub", () => {
  it("is inactive with nobody watching, and sends nothing", () => {
    const feed = hub();
    for (const kind of INSPECT_EVENT_KINDS) expect(feed.active(kind)).toBe(false);
    const bystander = fakeConnection();
    feed.emit(tick(1));
    expect(bystander.sent).toEqual([]);
    expect(feed.count()).toBe(0);
  });

  it("answers a watch with its subscription and the feed's version, and is active for the kinds it takes", () => {
    const feed = hub();
    const tab = fakeConnection();
    expect(feed.watch({ connection: tab.connection, requestId: "r1", kinds: ["heartbeat.tick"] })).toEqual({
      subscriptionId: "inspect-1",
      v: INSPECT_FEED_VERSION,
    });
    expect(feed.active("heartbeat.tick")).toBe(true);
    expect(feed.active("model.call")).toBe(false);
    // A watch of every kind makes every kind active.
    feed.watch({ connection: tab.connection, requestId: "r2" });
    for (const kind of INSPECT_EVENT_KINDS) expect(feed.active(kind)).toBe(true);
    feed.unwatch(tab.connection, "inspect-2");
    expect(feed.active("model.call")).toBe(false);
    expect(feed.active("heartbeat.tick")).toBe(true);
  });

  it("sends each watch the kinds it asked for, of its task and of none, in order", () => {
    const feed = hub();
    const one = fakeConnection();
    const all = fakeConnection();
    feed.watch({ connection: one.connection, requestId: "r1", taskId: "task-a" });
    feed.watch({ connection: all.connection, requestId: "r2", kinds: ["label.changed"] });
    feed.emit(label("task-a"));
    feed.emit(label("task-b"));
    feed.emit(tick(1));
    expect(one.sent.map((frame) => [frame.seq, frame.event.kind, "taskId" in frame.event ? frame.event.taskId : undefined])).toEqual([
      [0, "label.changed", "task-a"],
      [1, "heartbeat.tick", undefined],
    ]);
    expect(all.sent.map((frame) => ["taskId" in frame.event ? frame.event.taskId : undefined, frame.at, frame.dropped])).toEqual([
      ["task-a", "2026-12-06T10:00:00.000Z", 0],
      ["task-b", "2026-12-06T10:00:00.000Z", 0],
    ]);
  });

  it("keeps a watch of one task to that task's model calls and proposals, by the task they name", () => {
    const feed = hub();
    const one = fakeConnection();
    feed.watch({ connection: one.connection, requestId: "r1", taskId: "task-a" });
    const call = (taskId: string): InspectEvent => ({
      kind: "model.call",
      taskId,
      callId: `call-${taskId}`,
      connectionId: "main",
      model: "m",
      purpose: "generation",
      state: "started",
      startedAt: "2026-12-06T10:00:00.000Z",
      local: true,
    });
    const proposed = (originTaskId: string): InspectEvent => ({
      kind: "memory.proposed",
      workspaceId: "default",
      recordId: `record-${originTaskId}`,
      revisionId: "rev-1",
      memoryKind: "fact",
      author: "model",
      origin: "tool",
      integrity: "trusted",
      originTaskId,
    });
    for (const event of [call("task-a"), call("task-b"), proposed("task-a"), proposed("task-b")]) feed.emit(event);
    expect(
      one.sent.map((frame) =>
        frame.event.kind === "model.call" ? frame.event.callId : frame.event.kind === "memory.proposed" ? frame.event.recordId : "",
      ),
    ).toEqual(["call-task-a", "record-task-a"]);
  });

  it("keeps a slow watcher's queue bounded, dropping the oldest and counting them in the next frame", () => {
    const feed = hub({ queueFrames: 4 });
    let backlog = 10 * 1024 * 1024;
    const slow = fakeConnection(() => backlog);
    feed.watch({ connection: slow.connection, requestId: "r1" });
    for (let n = 0; n < 10; n += 1) feed.emit(tick(n));
    expect(slow.sent).toEqual([]);
    backlog = 0;
    vi.advanceTimersByTime(10);
    expect(slow.sent.map((frame) => [frame.seq, frame.dropped, frame.event.kind === "heartbeat.tick" ? frame.event.outcome : ""])).toEqual([
      [0, 6, "tick 6"],
      [1, 0, "tick 7"],
      [2, 0, "tick 8"],
      [3, 0, "tick 9"],
    ]);
  });

  it("sends no event that is not strictly as its schema says, or that is too large", () => {
    const refused: unknown[] = [];
    const feed = hub({ onError: (error) => refused.push(error) });
    const tab = fakeConnection();
    feed.watch({ connection: tab.connection, requestId: "r1" });
    // An undeclared key (private state, say) fails the parse.
    feed.emit({ ...tick(1), reasoning: "secret" } as unknown as InspectEvent);
    // A text past its limit does too.
    feed.emit({ ...tick(2), outcome: "x".repeat(300) });
    // Within every field's limit, and still past the event's.
    const big: InspectEvent = {
      kind: "turn.context",
      workspaceId: "default",
      taskId: "task-a",
      runId: "run-a",
      step: 0,
      tokenEstimate: 0,
      budgetTokens: 0,
      sections: [],
      evidence: Array.from({ length: 64 }, (_, n) => ({
        recordId: `r${"x".repeat(100)}${String(n)}`,
        revisionId: `v${"x".repeat(100)}${String(n)}`,
        kind: "fact",
        conflict: false,
        superseded: false,
      })),
      preferences: [],
      tools: [],
      history: { messages: 0, tokens: 0, compacted: false },
      hidden: 0,
      memoryUnavailable: false,
    };
    expect(JSON.stringify(big).length).toBeGreaterThan(INSPECT_EVENT_MAX_BYTES);
    feed.emit(big);
    expect(tab.sent).toEqual([]);
    expect(refused).toHaveLength(3);
    feed.emit(tick(3));
    expect(tab.sent).toHaveLength(1);
  });

  it("ends a watch when its connection closes, when the transport drops it, and on close", () => {
    const feed = hub();
    const first = fakeConnection();
    const second = fakeConnection();
    feed.watch({ connection: first.connection, requestId: "r1", kinds: ["heartbeat.tick"] });
    feed.watch({ connection: second.connection, requestId: "r2", kinds: ["routine.run"] });
    expect(feed.owns(first.connection, "inspect-1")).toBe(true);
    expect(feed.owns(second.connection, "inspect-1")).toBe(false);
    first.close();
    expect(feed.count()).toBe(1);
    expect(feed.active("heartbeat.tick")).toBe(false);
    second.subscriptions.get("inspect-2")?.("BACKLOG");
    expect(feed.count()).toBe(0);
    expect(feed.active("routine.run")).toBe(false);
    const third = fakeConnection();
    feed.watch({ connection: third.connection, requestId: "r3" });
    feed.close();
    expect(feed.count()).toBe(0);
    expect(third.subscriptions.size).toBe(0);
  });

  it("does not let another connection unwatch a watch", () => {
    const feed = hub();
    const mine = fakeConnection();
    const theirs = fakeConnection();
    feed.watch({ connection: mine.connection, requestId: "r1" });
    feed.unwatch(theirs.connection, "inspect-1");
    expect(feed.count()).toBe(1);
  });

  it("keeps the newest turn contexts it sent, for a snapshot, and none it built for nobody", () => {
    const feed = hub();
    const context = (taskId: string, step: number): Extract<InspectEvent, { kind: "turn.context" }> => ({
      kind: "turn.context",
      workspaceId: "default",
      taskId,
      runId: taskId,
      step,
      tokenEstimate: 10,
      budgetTokens: 100,
      sections: [],
      evidence: [],
      preferences: [],
      tools: [],
      history: { messages: 1, tokens: 1, compacted: false },
      hidden: 0,
      memoryUnavailable: false,
    });
    // Nobody watches: it is not even taken.
    feed.emit(context("t0", 1));
    expect(feed.contexts()).toEqual([]);
    feed.watch({ connection: fakeConnection().connection, requestId: "r1", kinds: ["turn.context"] });
    for (let step = 1; step <= INSPECT_SNAPSHOT_LIMITS.contexts + 3; step += 1) feed.emit(context(step % 2 === 0 ? "t2" : "t1", step));
    const kept = feed.contexts();
    expect(kept).toHaveLength(INSPECT_SNAPSHOT_LIMITS.contexts);
    expect(kept[0]?.step).toBe(INSPECT_SNAPSHOT_LIMITS.contexts + 3);
    expect(kept.at(-1)?.step).toBe(4);
    expect(feed.contexts("t2").every((one) => one.taskId === "t2")).toBe(true);
    expect(feed.contexts("t2")[0]?.step).toBe(INSPECT_SNAPSHOT_LIMITS.contexts + 2);
  });
});

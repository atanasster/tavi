import type { ModelCallSite, ModelEvent, ModelOutcome, ModelPort, ModelRequest } from "@tavi/contracts";
import { delay } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { BackgroundCallPreempted, createModelScheduler, holdableTimeout, priorityOfSite } from "../src/models/scheduler.js";

/** A port whose calls finish only when the test says, recording when each started. */
function controllablePort() {
  const started: string[] = [];
  const finish = new Map<string, (outcome: ModelOutcome) => void>();
  const signals = new Map<string, AbortSignal>();
  const listeners = new Map<string, (event: ModelEvent) => void>();
  const port: ModelPort = {
    stream: (request, options) =>
      new Promise<ModelOutcome>((resolve) => {
        started.push(request.attemptId);
        signals.set(request.attemptId, options.signal);
        listeners.set(request.attemptId, options.onEvent);
        finish.set(request.attemptId, resolve);
        const aborted = () => resolve({ status: "aborted" } as unknown as ModelOutcome);
        if (options.signal.aborted) aborted();
        else options.signal.addEventListener("abort", aborted, { once: true });
      }),
  };
  return {
    port,
    started,
    signals,
    emit: (attemptId: string, event: ModelEvent) => listeners.get(attemptId)?.(event),
    end: (attemptId: string) => finish.get(attemptId)?.({ status: "completed" } as unknown as ModelOutcome),
  };
}

/** A manual clock and timer queue. */
function manualTime() {
  let at = 0;
  const timers: { due: number; callback: () => void; cancelled: boolean }[] = [];
  return {
    now: () => at,
    setTimeout: (callback: () => void, ms: number) => {
      const timer = { due: at + ms, callback, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (handle: unknown) => {
      (handle as { cancelled: boolean }).cancelled = true;
    },
    advance: (ms: number) => {
      at += ms;
      for (const timer of timers.filter((t) => !t.cancelled && t.due <= at)) {
        timer.cancelled = true;
        timer.callback();
      }
    },
  };
}

const request = (attemptId: string, connectionId = "local") => ({ attemptId, connectionId }) as unknown as ModelRequest;
const call = (port: ModelPort, attemptId: string, site?: ModelCallSite, signal = new AbortController().signal, connectionId?: string) =>
  port.stream(request(attemptId, connectionId), { signal, onEvent: () => {}, ...(site === undefined ? {} : { site }) });
const settle = () => delay(0);

describe("model call scheduler", () => {
  it("classes calls by site, and treats an unknown site as interactive", () => {
    expect(priorityOfSite("chat-step1")).toBe("interactive");
    expect(priorityOfSite(undefined)).toBe("interactive");
    expect(priorityOfSite("compaction")).toBe("turn-internal");
    expect(priorityOfSite("vision")).toBe("turn-internal");
    expect(priorityOfSite("prefill")).toBe("turn-internal");
    expect(priorityOfSite("memory-review")).toBe("background");
    expect(priorityOfSite("heartbeat")).toBe("background");
    // Awaited by the turn, or the person's own delegated work.
    expect(priorityOfSite("epoch-flush")).toBe("turn-internal");
    expect(priorityOfSite("worker")).toBe("turn-internal");
    expect(priorityOfSite("evaluation")).toBe("interactive");
  });

  it("holds a background call while a foreground one runs, then until the connection has been idle long enough", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const scheduler = createModelScheduler({ idleMs: 30_000, ...time });
    const port = scheduler.port(inner.port);
    const chat = call(port, "chat", "chat-step1");
    const review = call(port, "review", "memory-review");
    await settle();
    expect(inner.started).toEqual(["chat"]);
    expect(scheduler.status().waiting).toBe(1);

    inner.end("chat");
    await chat;
    await settle();
    time.advance(29_000);
    await settle();
    expect(inner.started).toEqual(["chat"]);
    time.advance(1_000);
    await settle();
    expect(inner.started).toEqual(["chat", "review"]);
    inner.end("review");
    expect(await review).toEqual({ status: "completed" });
  });

  it("takes the model back from a background call for a foreground one, then sends the background call again", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const scheduler = createModelScheduler({ idleMs: 0, ...time });
    const port = scheduler.port(inner.port);
    const events: unknown[] = [];
    const review = port.stream(request("review"), {
      signal: new AbortController().signal,
      onEvent: (event) => events.push(event),
      site: "memory-review",
    });
    await settle();
    expect(inner.started).toEqual(["review"]);
    const firstRun = inner.signals.get("review");

    const summary = call(port, "fold", "compaction");
    await settle();
    expect(inner.started).toEqual(["review", "fold"]);
    expect(firstRun?.reason).toBeInstanceOf(BackgroundCallPreempted);
    expect(scheduler.status()).toMatchObject({ preempted: 1, waiting: 1 });

    inner.end("fold");
    await summary;
    await settle();
    // Sent again from the start, and its caller sees only the run that finished.
    expect(inner.started).toEqual(["review", "fold", "review"]);
    inner.emit("review", { type: "text.delta", attemptId: "review", blockId: "b", text: "kept" });
    inner.end("review");
    expect(await review).toEqual({ status: "completed" });
    expect(events).toEqual([{ type: "text.delta", attemptId: "review", blockId: "b", text: "kept" }]);
  });

  it("tells the caller when its call is held and when it is sent", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const port = createModelScheduler({ idleMs: 10_000, ...time }).port(inner.port);
    const chat = call(port, "chat", "chat-step1");
    const holds: boolean[] = [];
    const review = port.stream(request("review"), {
      signal: new AbortController().signal,
      onEvent: () => {},
      site: "memory-review",
      onHold: (held) => holds.push(held),
    });
    await settle();
    expect(holds).toEqual([true]);
    inner.end("chat");
    await chat;
    time.advance(10_000);
    await settle();
    expect(holds).toEqual([true, false]);
    inner.end("review");
    await review;
  });

  it("stops a background call whose caller cancels as it is let through", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const port = createModelScheduler({ idleMs: 0, ...time }).port(inner.port);
    const stop = new AbortController();
    const review = port.stream(request("review"), {
      signal: stop.signal,
      onEvent: () => {},
      site: "memory-review",
      // Sent: the caller cancels before the scheduler has wired its signal to the call.
      onHold: (held) => {
        if (!held) stop.abort(new Error("owner stopping"));
      },
    });
    expect(await review).toEqual({ status: "aborted" });
    expect(inner.signals.get("review")?.aborted).toBe(true);
  });

  it("runs one background call at a time, in order", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const port = createModelScheduler({ idleMs: 0, ...time }).port(inner.port);
    const first = call(port, "a", "summarizer");
    const second = call(port, "b", "consolidation");
    await settle();
    expect(inner.started).toEqual(["a"]);
    inner.end("a");
    await first;
    await settle();
    expect(inner.started).toEqual(["a", "b"]);
    inner.end("b");
    await second;
  });

  it("lets two interactive calls through in the order they came, holding a background call behind both", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const port = createModelScheduler({ idleMs: 0, ...time }).port(inner.port);
    const first = call(port, "turn-1", "chat-step1");
    const review = call(port, "review", "memory-review");
    const second = call(port, "turn-2", "chat-step1");
    await settle();
    // Neither turn waits on the other, and they reach the model as they came; the background call waits.
    expect(inner.started).toEqual(["turn-1", "turn-2"]);
    inner.end("turn-1");
    await first;
    await settle();
    expect(inner.started).toEqual(["turn-1", "turn-2"]);
    inner.end("turn-2");
    await second;
    await settle();
    expect(inner.started).toEqual(["turn-1", "turn-2", "review"]);
    inner.end("review");
    await review;
  });

  it("runs a background call deferred past maxDeferMs at the next gap, however short", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const scheduler = createModelScheduler({ idleMs: 60_000, maxDeferMs: 10_000, ...time });
    const port = scheduler.port(inner.port);
    const chat = call(port, "chat", "chat-step1");
    const review = call(port, "review", "memory-review");
    time.advance(11_000);
    await settle();
    expect(inner.started).toEqual(["chat"]);
    inner.end("chat");
    await chat;
    await settle();
    expect(inner.started).toEqual(["chat", "review"]);
    expect(scheduler.status().forced).toBe(1);
    inner.end("review");
    await review;
  });

  it("lets a waiting background call be cancelled by its caller, and keeps connections apart", async () => {
    const time = manualTime();
    const inner = controllablePort();
    const scheduler = createModelScheduler({ idleMs: 60_000, ...time });
    const port = scheduler.port(inner.port);
    const chat = call(port, "chat", "chat-step1", undefined, "local");
    const stop = new AbortController();
    const review = call(port, "review", "memory-review", stop.signal, "local");
    const elsewhere = call(port, "other", "memory-review", undefined, "lan");
    await settle();
    expect(inner.started).toEqual(["chat", "other"]);
    stop.abort(new Error("owner stopping"));
    await expect(review).rejects.toThrow("owner stopping");
    expect(scheduler.status().waiting).toBe(0);
    inner.end("chat");
    inner.end("other");
    await Promise.all([chat, elsewhere]);
  });
});

describe("holdableTimeout", () => {
  it("does not count the time its call is held", async () => {
    const deadline = holdableTimeout(40);
    deadline.hold(true);
    await delay(80);
    expect(deadline.signal.aborted).toBe(false);
    deadline.hold(false);
    await delay(80);
    expect(deadline.signal.aborted).toBe(true);
    expect((deadline.signal.reason as Error).name).toBe("TimeoutError");
  });

  it("stays paused until every call held under it is let go, and never aborts once cleared", async () => {
    const deadline = holdableTimeout(40);
    deadline.hold(true);
    deadline.hold(true);
    deadline.hold(false);
    await delay(80);
    expect(deadline.signal.aborted).toBe(false);
    deadline.hold(false);
    await delay(80);
    expect(deadline.signal.aborted).toBe(true);
    const cleared = holdableTimeout(20);
    cleared.clear();
    cleared.hold(true);
    cleared.hold(false);
    await delay(60);
    expect(cleared.signal.aborted).toBe(false);
  });
});

import { InspectEventSchema, type InspectEvent, type InspectEventKind, type ModelPort, type ModelRequest } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { ModelAccounting, accountedModelPort } from "../src/index.js";
import { DatabaseClient } from "../src/persistence/client.js";

const stores: DatabaseClient[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

const at = "2026-12-06T10:00:00.000Z";
const CANARY = "canary-7f3a-do-not-show";
const request: ModelRequest = {
  connectionId: "main",
  model: "m",
  runId: "task-1",
  attemptId: "attempt-1",
  attemptNumber: 1,
  messages: [
    { id: "sys", role: "system", text: `You are helpful. ${CANARY}`, createdAt: at },
    { id: "msg-1", role: "user", text: `hello ${CANARY}`, createdAt: at },
  ],
  tools: [],
};
const streamOptions = () => ({ signal: new AbortController().signal, onEvent: () => {} });
const models: ModelPort = {
  async stream(input) {
    return {
      attemptId: input.attemptId,
      status: "completed",
      text: `the reply ${CANARY}`,
      toolCalls: [],
      usage: { inputTokens: 120, outputTokens: 8, inputCacheReadTokens: 100, outputReasoningTokens: 2 },
    };
  },
};

/** A feed with a watcher on `kinds`, that keeps what it is sent. */
function feed(kinds: readonly InspectEventKind[] = ["model.call"]) {
  const sent: InspectEvent[] = [];
  let reads = 0;
  return {
    sent,
    reads: () => reads,
    port: {
      active: (kind: InspectEventKind) => kinds.includes(kind),
      emit: (event: InspectEvent) => {
        sent.push(InspectEventSchema.parse(event));
      },
    },
    local: async (connectionId: string) => {
      reads += 1;
      return connectionId === "main";
    },
  };
}

/** A ledger on a fresh store, telling `inspect`; `slowReads` holds each read back until the call has settled. */
async function ledgerWith(
  inspect: ReturnType<typeof feed>,
  options: {
    readonly local?: (connectionId: string) => Promise<boolean>;
    readonly slowReads?: Promise<void>;
    readonly errors?: unknown[];
  } = {},
) {
  const store = await DatabaseClient.open({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const port = store.asPort();
  let reads = 0;
  const accounting = port.services.accounting;
  const get = accounting.get.bind(accounting);
  const counted = {
    ...port,
    services: {
      ...port.services,
      accounting: Object.assign(Object.create(accounting) as typeof accounting, {
        get: async (callId: string) => {
          reads += 1;
          await options.slowReads;
          return await get(callId);
        },
      }),
    },
  };
  const ledger = new ModelAccounting(counted, {
    port: inspect.port,
    local: options.local ?? inspect.local,
    onError: (error) => options.errors?.push(error),
  });
  return { ledger, reads: () => reads };
}

describe("model calls on the inspector feed", () => {
  it("sends a started and a settled event per call, from the ledger's row and never its request", async () => {
    const watched = feed();
    const { ledger } = await ledgerWith(watched);
    await accountedModelPort(models, ledger, { ownerSession: "owner", now: () => at }).stream(request, streamOptions());
    await waitFor(() => watched.sent.length === 2);
    // The ledger kept the request; the feed did not carry it.
    const [row] = await ledger.list(request.runId);
    expect(JSON.stringify(row)).toContain(CANARY);
    expect(JSON.stringify(watched.sent)).not.toContain(CANARY);
    expect(watched.sent.map((event) => (event.kind === "model.call" ? event.state : event.kind))).toEqual(["started", "completed"]);
    expect(watched.sent[1]).toMatchObject({
      kind: "model.call",
      callId: row?.callId,
      attemptId: "attempt-1",
      runId: "task-1",
      connectionId: "main",
      model: "m",
      purpose: "generation",
      startedAt: at,
      finishedAt: at,
      durationMs: 0,
      usage: { inputTokens: 120, outputTokens: 8, cachedInputTokens: 100, reasoningTokens: 2 },
      local: true,
    });
    expect(row?.systemHash).toBeDefined();
    expect(watched.sent[1]).toMatchObject({ systemHash: row?.systemHash });
    for (const event of watched.sent) expect(Object.keys(event)).not.toContain("request");
  });

  it("reads nothing for the feed while nobody watches model calls", async () => {
    const unwatched = feed(["heartbeat.tick"]);
    const { ledger, reads } = await ledgerWith(unwatched);
    await accountedModelPort(models, ledger, { ownerSession: "owner", now: () => at }).stream(request, streamOptions());
    expect(unwatched.sent).toEqual([]);
    expect(unwatched.reads()).toBe(0);
    expect(reads()).toBe(0);
  });

  it("says a call that failed failed", async () => {
    const watched = feed();
    const { ledger } = await ledgerWith(watched);
    const failing: ModelPort = {
      async stream() {
        throw new Error(`the provider said ${CANARY}`);
      },
    };
    await expect(
      accountedModelPort(failing, ledger, { ownerSession: "owner", now: () => at }).stream(request, streamOptions()),
    ).rejects.toThrow();
    await waitFor(() => watched.sent.length === 2);
    expect(watched.sent.map((event) => (event.kind === "model.call" ? event.state : event.kind))).toEqual(["started", "uncertain"]);
    expect(JSON.stringify(watched.sent)).not.toContain(CANARY);
  });

  it("says started first even when the call settled before the feed read its row", async () => {
    const watched = feed();
    let release = (): void => {};
    const slowReads = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { ledger } = await ledgerWith(watched, { slowReads });
    await accountedModelPort(models, ledger, { ownerSession: "owner", now: () => at }).stream(request, streamOptions());
    release();
    await waitFor(() => watched.sent.length === 2);
    const [started, settled] = watched.sent;
    expect(started).toMatchObject({ kind: "model.call", state: "started" });
    expect(started).not.toHaveProperty("finishedAt");
    expect(started).not.toHaveProperty("usage");
    expect(settled).toMatchObject({ kind: "model.call", state: "completed", finishedAt: at });
  });

  it("says a call is not local when its locality cannot be told, and reports a row it could not read", async () => {
    const watched = feed();
    const errors: unknown[] = [];
    const { ledger } = await ledgerWith(watched, {
      local: async () => {
        throw new Error("unreadable");
      },
      errors,
    });
    await accountedModelPort(models, ledger, { ownerSession: "owner", now: () => at }).stream(request, streamOptions());
    await waitFor(() => watched.sent.length === 2);
    expect(watched.sent.map((event) => (event.kind === "model.call" ? event.local : undefined))).toEqual([false, false]);
    const gone = Promise.reject(new Error("the store is gone"));
    gone.catch(() => undefined);
    const failingReads = await ledgerWith(watched, { slowReads: gone, errors });
    await accountedModelPort(models, failingReads.ledger, { ownerSession: "owner", now: () => at }).stream(
      { ...request, attemptId: "attempt-2" },
      streamOptions(),
    );
    await waitFor(() => errors.length === 2);
    expect(watched.sent).toHaveLength(2);
  });
});

import { nodeScheduler, openConnection, openSocket, readOwner } from "@tavi/client/node";
import {
  INSPECT_FEED_VERSION,
  InspectEventSchema,
  UI_BRIDGE_COMMANDS,
  UI_BRIDGE_REFUSED,
  type IpcInspect,
  type ModelPort,
} from "@tavi/contracts";
import { createIpcClient, type IpcClient, type IpcClientInspectFrame } from "@tavi/runtime";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";

import { findLiveOwner, serve, type ServeHandle } from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * The inspector feed's plumbing on a real owner: who may open it, and that a frame reaches the watch that asked for it
 * and no other connection.
 */
const directories = temporaryDirectories({ prefix: "tavi-insp-" });
const running: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const PROPOSE = "remember that the boat is called Wilhelmina";

/** Proposes a fact when asked to remember one; otherwise says "done". */
const proposingModel: ModelPort = {
  async stream(request) {
    const done = { attemptId: request.attemptId, status: "completed" as const, toolCalls: [], usage: { inputTokens: 10, outputTokens: 2 } };
    if (request.purpose !== undefined && request.purpose !== "generation") return { ...done, text: "A chat" };
    const last = request.messages.at(-1);
    if (last?.toolResults === undefined && last?.text.includes(PROPOSE) === true)
      return {
        ...done,
        text: "",
        finishReason: "tool-calls" as const,
        toolCalls: [{ id: "p1", name: "memory.propose", input: { kind: "fact", body: "The boat is called Wilhelmina." } }],
      };
    return { ...done, text: "done" };
  },
};

async function startOwner(directory: string, model: ModelPort = createFixtureModel({ turns: [{ text: "done" }] })): Promise<ServeHandle> {
  const silent = { stdout: () => {}, stderr: () => {}, isTty: false };
  const handle = await serve(fixtureRuntimeOptions(directory), { dataDirectory: directory, drainDeadlineMs: 2_000 }, silent, {
    modelOverride: model,
  });
  running.push(() => handle.shutdown("test cleanup"));
  return handle;
}

async function attach(directory: string): Promise<IpcClient> {
  const owner = await findLiveOwner(directory);
  if (owner === undefined) throw new Error("no owner");
  const client = await createIpcClient({ ...owner, maxAttempts: 1 });
  running.push(async () => {
    client.close();
  });
  return client;
}

const tick = (n: number) => ({ kind: "heartbeat.tick" as const, at: "2026-12-06T10:00:00.000Z", outcome: `tick ${String(n)}` });

describe("the inspect command", () => {
  it("is advertised, opens a watch, and sends its frames to that watch alone", async () => {
    const directory = directories.create();
    const handle = await startOwner(directory);
    const watcher = await attach(directory);
    const bystander = await attach(directory);
    expect(watcher.features).toContain("inspect");
    const seen: IpcClientInspectFrame[] = [];
    const unseen: unknown[] = [];
    watcher.onInspect((frame) => seen.push(frame));
    bystander.onInspect((frame) => unseen.push(frame));
    bystander.onEvent((event) => unseen.push(event));

    // Nobody watches: nothing is built, nothing sent.
    expect(handle.runtime.inspectHub.active("heartbeat.tick")).toBe(false);
    handle.runtime.inspectHub.emit(tick(0));

    const answer = await watcher.request("inspect", { action: "watch", kinds: ["heartbeat.tick"] }, "watch-1");
    expect(answer).toMatchObject({ ok: true, result: { v: INSPECT_FEED_VERSION } });
    const { subscriptionId } = answer.result as { subscriptionId: string };
    expect(handle.runtime.inspectHub.active("heartbeat.tick")).toBe(true);
    expect(handle.runtime.inspectHub.active("model.call")).toBe(false);

    handle.runtime.inspectHub.emit(tick(1));
    handle.runtime.inspectHub.emit(tick(2));
    await waitFor(() => seen.length === 2);
    expect(seen.map((frame) => [frame.subscriptionId, frame.seq, frame.dropped, frame.event])).toEqual([
      [subscriptionId, 0, 0, tick(1)],
      [subscriptionId, 1, 0, tick(2)],
    ]);

    // An unsubscribe closes it: the hub has no watcher left.
    expect((await watcher.request("unsubscribe", { subscriptionId }, "unwatch-1")).ok).toBe(true);
    expect(handle.runtime.inspectHub.active("heartbeat.tick")).toBe(false);
    handle.runtime.inspectHub.emit(tick(3));
    // A round trip after the emit: anything sent would have come before this answer.
    expect((await bystander.request("tasks", {}, "tasks-1")).ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(unseen).toEqual([]);
  });

  it("shows a turn as it runs: the run, what its model call was given, and the call itself", async () => {
    const directory = directories.create();
    await startOwner(directory);
    const watcher = await attach(directory);
    const seen: IpcClientInspectFrame[] = [];
    watcher.onInspect((frame) => seen.push(frame));
    expect((await watcher.request("inspect", { action: "watch", kinds: ["task.seen", "turn.context", "model.call"] }, "watch-1")).ok).toBe(
      true,
    );
    const started = await watcher.request(
      "run",
      { prompt: "hello", workspaceId: "default", principal: "operator", operationKey: "inspect-turn", approval: "approve" },
      "run-1",
    );
    expect(started.ok).toBe(true);
    await waitFor(() => seen.some((frame) => frame.event.kind === "model.call" && frame.event.state === "completed"));
    for (const frame of seen) expect(InspectEventSchema.safeParse(frame.event).success).toBe(true);
    const kinds = seen.map((frame) => (frame.event.kind === "model.call" ? `model.call:${frame.event.state}` : frame.event.kind));
    // The run is seen before anything of its turn; what its call was given is built beside the call, in either order.
    expect(kinds[0]).toBe("task.seen");
    expect([...kinds].sort()).toEqual(["model.call:completed", "model.call:started", "task.seen", "turn.context"]);
    expect(kinds.indexOf("model.call:started")).toBeLessThan(kinds.indexOf("model.call:completed"));
    const seenTask = seen[0]?.event;
    const context = seen.find((frame) => frame.event.kind === "turn.context")?.event;
    expect(seenTask).toMatchObject({ kind: "task.seen", workspaceId: "default", admissionKind: "start" });
    expect(context).toMatchObject({ kind: "turn.context", workspaceId: "default", step: 1 });
    if (seenTask?.kind === "task.seen") expect(context).toMatchObject({ taskId: seenTask.taskId });
  });

  it("names the memory a turn answered with", async () => {
    const directory = directories.create();
    await startOwner(directory);
    const watcher = await attach(directory);
    const remembered = await watcher.request(
      "memory",
      { action: "remember", kind: "fact", scope: "personal", body: "The office plant is a fern called Gerald." },
      "remember-1",
    );
    expect(remembered.ok).toBe(true);
    const recordId = (remembered.result as { recordId: string }).recordId;
    const seen: IpcClientInspectFrame[] = [];
    watcher.onInspect((frame) => seen.push(frame));
    expect((await watcher.request("inspect", { action: "watch", kinds: ["memory.used", "turn.context"] }, "watch-1")).ok).toBe(true);
    const started = await watcher.request(
      "run",
      {
        prompt: "What is the office plant called, the fern?",
        workspaceId: "default",
        principal: "operator",
        operationKey: "inspect-memory",
        approval: "approve",
      },
      "run-1",
    );
    expect(started.ok).toBe(true);
    await waitFor(() => seen.some((frame) => frame.event.kind === "memory.used"));
    const used = seen.find((frame) => frame.event.kind === "memory.used")?.event;
    expect(used).toMatchObject({ kind: "memory.used", workspaceId: "default", hidden: 0, records: [{ recordId }] });
    const context = seen.find((frame) => frame.event.kind === "turn.context")?.event;
    expect(context).toMatchObject({ evidence: [{ recordId, kind: "fact" }], hidden: 0 });
    expect(JSON.stringify(seen)).not.toContain("Gerald");
  });

  it("names a proposal the model filed with its tool, by its ids and never its words", async () => {
    const directory = directories.create();
    await startOwner(directory, proposingModel);
    const watcher = await attach(directory);
    const seen: IpcClientInspectFrame[] = [];
    watcher.onInspect((frame) => seen.push(frame));
    expect((await watcher.request("inspect", { action: "watch", kinds: ["memory.proposed"] }, "watch-1")).ok).toBe(true);
    const started = await watcher.request(
      "run",
      { prompt: PROPOSE, workspaceId: "default", principal: "operator", operationKey: "inspect-propose", approval: "approve" },
      "run-1",
    );
    expect(started.ok).toBe(true);
    await waitFor(() => seen.length > 0);
    const proposed = seen[0]?.event;
    expect(proposed).toMatchObject({
      kind: "memory.proposed",
      workspaceId: "default",
      memoryKind: "fact",
      origin: "tool",
      author: "model",
    });
    if (proposed?.kind !== "memory.proposed") throw new Error("not a memory.proposed");
    const listed = await watcher.request("memory", { action: "list" }, "list-1");
    expect(JSON.stringify(listed.result)).toContain(proposed.recordId);
    expect(JSON.stringify(seen)).not.toContain("Wilhelmina");
  });

  it("ends a watch when its connection closes", async () => {
    const directory = directories.create();
    const handle = await startOwner(directory);
    const watcher = await attach(directory);
    expect((await watcher.request("inspect", { action: "watch" }, "watch-1")).ok).toBe(true);
    expect(handle.runtime.inspectHub.count()).toBe(1);
    watcher.close();
    await waitFor(() => handle.runtime.inspectHub.count() === 0);
    expect(handle.runtime.inspectHub.active("task.seen")).toBe(false);
  });

  it("is refused on a bridged connection, and the bridge does not forward it", async () => {
    // The bridge's own allowlist refuses it before the owner sees it...
    expect(UI_BRIDGE_COMMANDS).not.toContain("inspect");
    expect(UI_BRIDGE_REFUSED).toContain("inspect");
    // ...and the owner refuses it on a connection that says it is the bridge, were the list ever to let it by.
    const directory = directories.create();
    const handle = await startOwner(directory);
    const address = readOwner(directory);
    if (address === undefined) throw new Error("no owner published");
    const page = await openConnection(await openSocket(address.endpoint), address, { scheduler: nodeScheduler, client: "bridge" });
    try {
      const frames: IpcInspect[] = [];
      page.onInspect((frame) => frames.push({ type: "inspect", ...frame }));
      const answer = await page.request("inspect", { action: "watch" }, "bridged-watch");
      expect(answer).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
      expect(handle.runtime.inspectHub.count()).toBe(0);
      expect(frames).toEqual([]);
    } finally {
      page.close();
    }
  });
});

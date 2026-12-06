import { nodeScheduler, openConnection, openSocket, readOwner } from "@tavi/client/node";
import { INSPECT_FEED_VERSION, UI_BRIDGE_COMMANDS, UI_BRIDGE_REFUSED, type IpcInspect } from "@tavi/contracts";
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

async function startOwner(directory: string): Promise<ServeHandle> {
  const silent = { stdout: () => {}, stderr: () => {}, isTty: false };
  const handle = await serve(
    fixtureRuntimeOptions(directory),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    silent,
    { modelOverride: createFixtureModel({ turns: [{ text: "done" }] }) },
  );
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

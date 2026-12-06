import { InspectEventSchema, InspectSnapshotSchema } from "@tavi/contracts";
import { createIpcClient } from "@tavi/runtime";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs } from "../../src/cli/parse.js";
import { inspectCommand, inspectLine } from "../../src/features/inspect/client.js";
import { findLiveOwner, serve } from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

const directories = temporaryDirectories({ prefix: "tavi-inspcli-" });
const running: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (text: string) => void out.push(text), stderr: (text: string) => void err.push(text), isTty: false } };
}

describe("tavi inspect, parsed", () => {
  it("takes a task, kinds, a count and a format, and refuses a kind the feed does not name", () => {
    expect(
      parseArgs(["inspect", "--task", "task-1", "--kinds", "model.call,memory.used", "--count", "3", "--format", "json"]),
    ).toMatchObject({
      command: "inspect",
      inspect: { action: "watch", taskId: "task-1", kinds: ["model.call", "memory.used"], count: 3, format: "json" },
    });
    expect(parseArgs(["inspect", "snapshot"])).toMatchObject({ command: "inspect", inspect: { action: "snapshot", format: "text" } });
    expect(() => parseArgs(["inspect", "--kinds", "model.reply"])).toThrow(/names no event "model.reply"/);
    expect(() => parseArgs(["inspect", "--format", "yaml"])).toThrow(/--format takes text or json/);
    expect(() => parseArgs(["inspect", "snapshot", "--count", "2"])).toThrow(/takes no --kinds or --count/);
    expect(() => parseArgs(["inspect", "everything"])).toThrow(/Unexpected argument/);
  });

  it("writes an event as a line of its fields, never a control character", () => {
    expect(
      inspectLine(
        { kind: "heartbeat.tick", at: "2026-12-06T10:00:00.000Z", outcome: "nothing\u001b[31m due\nnow" },
        "2026-12-06T10:00:01.250Z",
      ),
    ).toBe("10:00:01.250 heartbeat.tick at=2026-12-06T10:00:00.000Z outcome=nothing[31m due now");
  });
});

describe("tavi inspect, on an owner", () => {
  it("says there is no owner to watch", async () => {
    const { io, err } = capture();
    expect(await inspectCommand({ action: "watch", format: "text", dataDirectory: directories.create() }, io)).toBe(4);
    expect(err.join("")).toMatch(/No owner is serving/);
  });

  it("follows a turn's model calls as JSON lines, and stops after --count", async () => {
    const directory = directories.create();
    const silent = { stdout: () => {}, stderr: () => {}, isTty: false };
    const handle = await serve(fixtureRuntimeOptions(directory), { dataDirectory: directory, drainDeadlineMs: 2_000 }, silent, {
      modelOverride: createFixtureModel({ turns: [{ text: "done" }] }),
    });
    running.push(() => handle.shutdown("test cleanup"));
    const { io, out } = capture();
    const watching = inspectCommand({ action: "watch", format: "json", kinds: ["model.call"], count: 2, dataDirectory: directory }, io);
    // A turn, once the watch is open.
    await waitFor(() => handle.runtime.inspectHub.count() > 0);
    const owner = await findLiveOwner(directory);
    if (owner === undefined) throw new Error("no owner");
    const client = await createIpcClient({ ...owner, maxAttempts: 1 });
    running.push(async () => client.close());
    const started = await client.request(
      "run",
      { prompt: "hello", workspaceId: "default", principal: "operator", operationKey: "inspect-cli", approval: "approve" },
      "run-1",
    );
    expect(started.ok).toBe(true);
    expect(await watching).toBe(0);
    const lines = out.join("").trim().split("\n");
    expect(lines).toHaveLength(2);
    const events = lines.map((line) => InspectEventSchema.parse((JSON.parse(line) as { event: unknown }).event));
    expect(events.map((event) => (event.kind === "model.call" ? event.state : event.kind))).toEqual(["started", "completed"]);
  });

  it("prints a snapshot: the task asked for with its label, and its model calls from the ledger", async () => {
    const directory = directories.create();
    const silent = { stdout: () => {}, stderr: () => {}, isTty: false };
    const handle = await serve(fixtureRuntimeOptions(directory), { dataDirectory: directory, drainDeadlineMs: 2_000 }, silent, {
      modelOverride: createFixtureModel({ turns: [{ text: "done" }] }),
    });
    running.push(() => handle.shutdown("test cleanup"));
    const owner = await findLiveOwner(directory);
    if (owner === undefined) throw new Error("no owner");
    const client = await createIpcClient({ ...owner, maxAttempts: 1 });
    running.push(async () => client.close());
    const started = await client.request(
      "run",
      { prompt: "hello", workspaceId: "default", principal: "operator", operationKey: "inspect-snapshot", approval: "approve" },
      "run-1",
    );
    const { taskId } = started.result as { taskId: string };
    await waitFor(async () => (await handle.runtime.modelAccounting.list(taskId)).some((row) => row.state === "completed"));
    const { io, out } = capture();
    expect(await inspectCommand({ action: "snapshot", format: "json", taskId, dataDirectory: directory }, io)).toBe(0);
    const taken = InspectSnapshotSchema.parse(JSON.parse(out.join("")));
    expect(taken.tasks).toEqual([
      expect.objectContaining({ taskId, workspaceId: "default", label: expect.objectContaining({ integrity: "trusted" }) }),
    ]);
    expect(taken.modelCalls).toEqual([expect.objectContaining({ kind: "model.call", runId: taskId, state: "completed" })]);
    expect(taken.plugins.length).toBeGreaterThan(0);
    const text = capture();
    expect(await inspectCommand({ action: "snapshot", format: "text", dataDirectory: directory }, text.io)).toBe(0);
    expect(text.out.join("")).toMatch(/^tasks: \d+ live/);
  });
});

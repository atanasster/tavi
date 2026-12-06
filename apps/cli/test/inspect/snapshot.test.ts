import { InspectSnapshotSchema, type ProviderAttempt, type TaskRecord } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { inspectSnapshot, type InspectSnapshotDependencies } from "../../src/features/inspect/snapshot.js";

const task = (taskId: string, status: TaskRecord["status"]): TaskRecord => ({ taskId, workspaceId: "default", status }) as TaskRecord;
const row = (callId: string, runId: string, startedAt: string): ProviderAttempt => ({ callId, runId, startedAt }) as ProviderAttempt;

function deps(overrides: Partial<InspectSnapshotDependencies> = {}): InspectSnapshotDependencies {
  const rows: Record<string, ProviderAttempt[]> = {
    live: Array.from({ length: 40 }, (_, index) =>
      row(`a${String(index)}`, "live", `2026-12-06T10:00:${String(index).padStart(2, "0")}.000Z`),
    ),
    waiting: Array.from({ length: 20 }, (_, index) =>
      row(`b${String(index)}`, "waiting", `2026-12-06T11:00:${String(index).padStart(2, "0")}.000Z`),
    ),
    done: [row("c0", "done", "2026-12-06T12:00:00.000Z")],
  };
  return {
    tasks: async () => [task("live", "running"), task("done", "completed"), task("waiting", "waiting")],
    // "old" is past the newest tasks the list gives: only a read by id finds it.
    task: async (taskId) =>
      ["live", "done", "waiting", "old"].includes(taskId) ? task(taskId, taskId === "old" ? "failed" : "completed") : undefined,
    label: async (record) =>
      record.taskId === "waiting" ? null : { integrity: "trusted", sources: [], principals: [], confidentiality: "public", refs: [] },
    plugins: async () => [{ pluginId: "tavi.memory", state: "ready" }],
    modelCalls: async (runId) => rows[runId] ?? [],
    modelCallEvent: async (attempt) => ({
      kind: "model.call",
      callId: attempt.callId,
      runId: attempt.runId,
      connectionId: "main",
      model: "m",
      purpose: "generation",
      state: "completed",
      startedAt: attempt.startedAt,
      usage: {},
      local: true,
    }),
    lastTick: async () => undefined,
    tickEvent: () => {
      throw new Error("no tick to tell");
    },
    device: () => undefined,
    ...overrides,
  };
}

describe("inspect snapshot", () => {
  it("lists the live tasks with their labels, and their newest 50 model calls, newest first", async () => {
    const taken = InspectSnapshotSchema.parse(await inspectSnapshot(deps()));
    expect(taken.tasks.map((entry) => [entry.taskId, entry.status, entry.label?.integrity ?? null])).toEqual([
      ["live", "running", "trusted"],
      ["waiting", "waiting", null],
    ]);
    expect(taken.modelCalls).toHaveLength(50);
    expect(taken.modelCalls[0]?.callId).toBe("b19");
    expect(taken.modelCalls.map((call) => call.callId)).not.toContain("c0");
    expect(taken).not.toHaveProperty("heartbeat");
    expect(taken).not.toHaveProperty("device");
  });

  it("gives the task asked for, whatever its state, with the last tick and the device's load", async () => {
    const taken = InspectSnapshotSchema.parse(
      await inspectSnapshot(
        deps({
          lastTick: async () => ({ workspaceId: "default" }) as never,
          tickEvent: () => ({ kind: "heartbeat.tick", at: "2026-12-06T09:00:00.000Z", outcome: "nothing due" }),
          device: () => ({ kind: "device.state", qos: { level: "conserve", reasons: ["memory"] } }),
        }),
        "done",
      ),
    );
    expect(taken.tasks.map((entry) => entry.taskId)).toEqual(["done"]);
    expect(taken.modelCalls.map((call) => call.callId)).toEqual(["c0"]);
    expect(taken.heartbeat).toMatchObject({ outcome: "nothing due" });
    expect(taken.device).toMatchObject({ qos: { level: "conserve" } });
  });

  it("finds a task older than the newest by its id, and gives nothing for one that is not there", async () => {
    const old = InspectSnapshotSchema.parse(
      await inspectSnapshot(
        deps({ modelCalls: async (runId) => (runId === "old" ? [row("o0", "old", "2025-01-01T00:00:00.000Z")] : []) }),
        "old",
      ),
    );
    expect(old.tasks.map((entry) => [entry.taskId, entry.status])).toEqual([["old", "failed"]]);
    expect(old.modelCalls.map((call) => call.callId)).toEqual(["o0"]);
    const missing = InspectSnapshotSchema.parse(await inspectSnapshot(deps(), "nope"));
    expect(missing.tasks).toEqual([]);
    expect(missing.modelCalls).toEqual([]);
  });
});

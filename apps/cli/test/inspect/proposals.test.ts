import type { InspectEvent, MemoryRecord, MemoryRevision, MemoryServicePort } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { inspectedProposals, operatorShownRecords, type ProposalOrigin } from "../../src/features/inspect/memory.js";

const at = "2026-12-06T10:00:00.000Z";
const CANARY = "canary-proposal-93c";

const recordOf = (recordId: string, scope: MemoryRecord["scope"]): MemoryRecord => ({
  recordId,
  kind: "fact",
  scope,
  scopeKey: "k",
  status: "proposed",
  sensitivity: "normal",
  revocationGeneration: 0,
  recordedAt: at,
  updatedAt: at,
  originTaskId: "task-1",
});
const revisionOf = (recordId: string, integrity?: "trusted" | "untrusted"): MemoryRevision =>
  ({
    revisionId: `${recordId}-rev`,
    recordId,
    title: CANARY,
    body: CANARY,
    contentHash: "h",
    author: "model",
    sourceIds: [],
    recordedAt: at,
    sensitivity: "normal",
    status: "proposed",
    ...(integrity === undefined ? {} : { provenance: { integrity, sources: ["web"], refs: [] } }),
  }) as unknown as MemoryRevision;

/** A memory service with a private field, as the real one has, that files each proposal as `next` says. */
class FakeMemory {
  readonly #records = new Map<string, MemoryRecord>();
  next: MemoryRecord & { known?: "exact" | "near" } = recordOf("rec-1", {
    kind: "personal_workspace",
    principalId: "operator",
    workspaceId: "default",
  });
  async propose(): Promise<MemoryRecord & { known?: "exact" | "near" }> {
    this.#records.set(this.next.recordId, this.next);
    return this.next;
  }
  count(): number {
    return this.#records.size;
  }
  record(recordId: string): MemoryRecord | undefined {
    return this.#records.get(recordId);
  }
}

function setup(active = true) {
  const sent: InspectEvent[] = [];
  const service = new FakeMemory();
  const revisions = new Map<string, MemoryRevision>();
  const wrap = (origin: ProposalOrigin) =>
    inspectedProposals(service as unknown as Pick<MemoryServicePort, "propose"> & FakeMemory, origin, {
      port: { active: () => active, emit: (event) => sent.push(event) },
      records: {
        getRecord: async (recordId: string) => service.record(recordId),
        listRevisions: async (recordId: string) => {
          // Newest first, as the store answers: a correction already followed the proposal's own revision.
          const revision = revisions.get(recordId);
          return revision === undefined
            ? []
            : [{ ...revision, revisionId: `${revision.revisionId}-correction`, provenance: undefined }, revision];
        },
      } as never,
      operatorOf: (workspaceId) => (workspaceId === "default" ? "operator" : undefined),
    });
  return { sent, service, revisions, wrap };
}

const actor = (authority: "operator" | "model") => ({ principalId: "operator", workspaceId: "default", caller: "test", authority });
const input = (authority: "operator" | "model" = "model") => ({ actor: actor(authority), kind: "fact", body: CANARY }) as never;

describe("memory.proposed", () => {
  it("tells each origin's proposal once, with who proposed it and its integrity, never its words", async () => {
    const { sent, service, revisions, wrap } = setup();
    const origins: ProposalOrigin[] = ["tool", "capture", "idle-review", "consolidation"];
    for (const [index, origin] of origins.entries()) {
      const recordId = `rec-${origin}`;
      service.next = recordOf(recordId, { kind: "personal_workspace", principalId: "operator", workspaceId: "default" });
      revisions.set(recordId, revisionOf(recordId, index === 1 ? "untrusted" : undefined));
      await wrap(origin).propose(input(index === 3 ? "operator" : "model"));
    }
    await waitFor(() => sent.length === 4);
    expect(JSON.stringify(sent)).not.toContain(CANARY);
    expect(sent.map((event) => (event.kind === "memory.proposed" ? [event.origin, event.author, event.integrity] : []))).toEqual([
      ["tool", "model", "trusted"],
      ["capture", "model", "untrusted"],
      ["idle-review", "model", "trusted"],
      ["consolidation", "operator", "trusted"],
    ]);
    expect(sent[0]).toEqual({
      kind: "memory.proposed",
      workspaceId: "default",
      recordId: "rec-tool",
      revisionId: "rec-tool-rev",
      memoryKind: "fact",
      author: "model",
      origin: "tool",
      integrity: "trusted",
      originTaskId: "task-1",
    });
  });

  it("tells nothing of words already known, of a chat's own memory, or while nobody watches", async () => {
    const { sent, service, revisions, wrap } = setup();
    service.next = {
      ...recordOf("rec-known", { kind: "personal_workspace", principalId: "operator", workspaceId: "default" }),
      known: "exact",
    };
    revisions.set("rec-known", revisionOf("rec-known"));
    await wrap("tool").propose(input());
    service.next = recordOf("rec-scratch", {
      kind: "run_local",
      principalId: "operator",
      workspaceId: "default",
      runId: "task-1",
    } as never);
    revisions.set("rec-scratch", revisionOf("rec-scratch"));
    await wrap("capture").propose(input());
    const quiet = setup(false);
    quiet.revisions.set("rec-1", revisionOf("rec-1"));
    await quiet.wrap("tool").propose(input());
    // A round trip for anything queued.
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual([]);
    expect(quiet.sent).toEqual([]);
  });

  it("leaves every other member of the service its own", async () => {
    const { service, wrap } = setup();
    const wrapped = wrap("tool");
    await wrapped.propose(input());
    expect(wrapped.count()).toBe(1);
    expect(service.count()).toBe(1);
  });
});

describe("operatorShownRecords", () => {
  it("shows what the operator's memory page shows, and nothing for a workspace with no operator", async () => {
    const records = new Map<string, MemoryRecord>([
      ["mine", recordOf("mine", { kind: "personal_workspace", principalId: "operator", workspaceId: "default" })],
      ["shared", recordOf("shared", { kind: "shared_workspace", workspaceId: "default" } as never)],
      ["scratch", recordOf("scratch", { kind: "run_local", principalId: "operator", workspaceId: "default", runId: "t" } as never)],
      ["theirs", recordOf("theirs", { kind: "personal_workspace", principalId: "someone", workspaceId: "default" })],
      ["gone", { ...recordOf("gone", { kind: "personal_workspace", principalId: "operator", workspaceId: "default" }), status: "deleted" }],
    ]);
    const deps = {
      memory: { getRecord: async (id: string) => records.get(id) } as never,
      operatorOf: (id: string) => (id === "default" ? "operator" : undefined),
    };
    expect([...(await operatorShownRecords(deps, "default", [...records.keys(), "missing"]))].sort()).toEqual(["mine", "shared"]);
    expect([...(await operatorShownRecords(deps, "elsewhere", ["mine"]))]).toEqual([]);
  });
});

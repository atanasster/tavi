import {
  operatorSeesMemory,
  type InspectEvent,
  type InspectPort,
  type MemoryRecord,
  type MemoryServicePort,
  type AsyncPersistencePort,
} from "@tavi/contracts";

import { withMember } from "../../shared/with-member.js";

/**
 * Of `recordIds`, those the workspace's operator would see on the memory page (`operatorSeesMemory`): what the
 * inspector feed may list by id. Any other, a chat's scratch memory or another person's, is counted as hidden.
 * A record that is gone, or a workspace with no operator, shows nothing.
 */
export async function operatorShownRecords(
  deps: {
    readonly memory: Pick<AsyncPersistencePort["repositories"]["memory"], "getRecord">;
    readonly operatorOf: (workspaceId: string) => string | undefined;
  },
  workspaceId: string,
  recordIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const principalId = deps.operatorOf(workspaceId);
  if (principalId === undefined) return new Set();
  const records = await Promise.all(recordIds.map((recordId) => deps.memory.getRecord(recordId)));
  return new Set(
    records.flatMap((record) =>
      record !== undefined && record.status !== "deleted" && operatorSeesMemory(record.scope, { workspaceId, principalId })
        ? [record.recordId]
        : [],
    ),
  );
}

/** Of `revisionIds`, those of records the operator would see (`operatorShownRecords`); an unknown revision shows nothing. */
export async function operatorShownRevisions(
  deps: {
    readonly memory: Pick<AsyncPersistencePort["repositories"]["memory"], "getRecord" | "getRevision">;
    readonly operatorOf: (workspaceId: string) => string | undefined;
  },
  workspaceId: string,
  revisionIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const revisions = await Promise.all(revisionIds.map((revisionId) => deps.memory.getRevision(revisionId)));
  const recordOf = new Map(
    revisions.flatMap((revision) => (revision === undefined ? [] : [[revision.revisionId, revision.recordId] as const])),
  );
  const shown = await operatorShownRecords(deps, workspaceId, [...new Set(recordOf.values())]);
  return new Set([...recordOf].flatMap(([revisionId, recordId]) => (shown.has(recordId) ? [revisionId] : [])));
}

/** Where a proposal came from, as `memory.proposed` says it. */
export type ProposalOrigin = Extract<InspectEvent, { kind: "memory.proposed" }>["origin"];

/**
 * `memory` with each proposal it files told to the inspector feed (`memory.proposed`) as from `origin`: its ids, kind,
 * who proposed it and its integrity, never its words. A proposal that wrote nothing (words already known), or a record
 * the operator's view of memory hides, is not shown. Everything else passes through untouched.
 */
export function inspectedProposals<M extends Pick<MemoryServicePort, "propose">>(
  memory: M,
  origin: ProposalOrigin,
  deps: {
    readonly port: InspectPort;
    readonly records: Pick<AsyncPersistencePort["repositories"]["memory"], "getRecord" | "listRevisions">;
    readonly operatorOf: (workspaceId: string) => string | undefined;
    readonly onError?: (error: unknown) => void;
  },
): M {
  const propose: MemoryServicePort["propose"] = async (input) => {
    const outcome = await memory.propose(input);
    if (outcome.known === undefined && deps.port.active("memory.proposed"))
      void proposedEvent(outcome, input, origin, deps)
        .then((event) => {
          if (event !== undefined) deps.port.emit(event);
        })
        .catch((error: unknown) => deps.onError?.(error));
    return outcome;
  };
  return withMember(memory, "propose", propose as M["propose"]);
}

async function proposedEvent(
  record: MemoryRecord,
  input: Parameters<MemoryServicePort["propose"]>[0],
  origin: ProposalOrigin,
  deps: Parameters<typeof inspectedProposals>[2],
): Promise<InspectEvent | undefined> {
  const { workspaceId } = input.actor;
  if (
    !(await operatorShownRecords({ memory: deps.records, operatorOf: deps.operatorOf }, workspaceId, [record.recordId])).has(
      record.recordId,
    )
  )
    return undefined;
  // The proposal's own: the record's first revision (`listRevisions` is newest first), even if one followed already.
  const revision = (await deps.records.listRevisions(record.recordId)).at(-1);
  if (revision === undefined) return undefined;
  return {
    kind: "memory.proposed",
    workspaceId,
    recordId: record.recordId,
    revisionId: revision.revisionId,
    memoryKind: record.kind,
    author: input.actor.authority === "operator" ? "operator" : "model",
    origin,
    integrity: revision.provenance?.integrity ?? input.provenance?.integrity ?? "trusted",
    ...(record.originTaskId === undefined ? {} : { originTaskId: record.originTaskId }),
  };
}

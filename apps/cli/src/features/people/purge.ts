import { PERSON_KEEP_DAYS, TaviError, type MemoryServicePort, type PeopleRepositoryPort, type PersonRef } from "@tavi/contracts";
import type { DatabaseClient } from "@tavi/runtime";

export interface PersonPurgeDependencies {
  readonly people: Pick<PeopleRepositoryPort, "list" | "forgetUnknown">;
  readonly store: Pick<DatabaseClient, "personBelongings" | "purgePerson">;
  readonly memory: Pick<MemoryServicePort, "forget">;
  readonly workspaceIds: () => readonly string[];
  /** Forgets a chat as a removed channel's purge does: its turns, what it taught, and its checkpoints. */
  readonly forgetTask: (taskId: string) => Promise<unknown>;
  /** Deletes what is kept of theirs beside the database: their chats' folders, their browser profile, their page's settings. */
  readonly deleteFiles: (person: PersonRef, taskIds: readonly string[]) => Promise<void>;
  readonly now: () => string;
  readonly log: (level: "info" | "error", message: string, fields: Record<string, unknown>) => void;
}

/**
 * Erases everybody taken out `PERSON_KEEP_DAYS` ago or longer: their chats and memory each as forgetting one does, so
 * nothing kept elsewhere brings them back, then their files, and last every row of theirs, in one go. Stopped midway,
 * the next sweep does what is left: they are here until their last row goes. One that fails holds up nobody else's.
 * Somebody a channel knew once, with no sender left and no invite still good, is forgotten here too.
 */
export async function purgeRemovedPeople(deps: PersonPurgeDependencies): Promise<number> {
  const before = new Date(Date.parse(deps.now()) - PERSON_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let purged = 0;
  for (const workspaceId of deps.workspaceIds()) {
    // Whom only an invite kept here, and it ran out.
    await deps.people.forgetUnknown(workspaceId, deps.now());
    for (const { principalId, removedAt } of await deps.people.list(workspaceId, { removed: true })) {
      if (removedAt === null || removedAt > before) continue;
      const person = { workspaceId, principalId };
      try {
        const { taskIds } = await deps.store.personBelongings(person);
        for (const taskId of taskIds) await deps.forgetTask(taskId);
        await forgetMemory(deps, person);
        await deps.deleteFiles(person, taskIds);
        if (await deps.store.purgePerson(person, before)) purged += 1;
      } catch (error) {
        deps.log("error", "a removed person's data could not be erased", { principalId, error });
      }
    }
  }
  if (purged > 0) deps.log("info", "removed people's data erased", { purged });
  return purged;
}

/** Forgets the memory no chat of theirs taught, or none forgotten by now did. */
async function forgetMemory({ store, memory }: PersonPurgeDependencies, person: PersonRef): Promise<void> {
  for (const { recordId, agentId, runId } of (await store.personBelongings(person)).memory) {
    try {
      await memory.forget({
        actor: {
          ...person,
          caller: "retention",
          authority: "operator",
          ...(agentId === null ? {} : { agentId }),
          ...(runId === null ? {} : { runId }),
        },
        recordId,
        reason: "its person was removed",
      });
    } catch (error) {
      if (TaviError.from(error).code !== "NOT_FOUND") throw error;
    }
  }
}

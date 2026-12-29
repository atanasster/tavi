import {
  isPlumbingOrigin,
  TaviError,
  type ChatDeleteAnswer,
  type MemoryServicePort,
  type ModelTarget,
  type PersistencePort,
  type TaskRecord,
  type TasksPayload,
} from "@tavi/contracts";
import { sleep } from "@tavi/node-kit";
import type { DatabaseClient } from "@tavi/runtime";

import { refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import type { ChatViewer } from "./access.js";
import { forgetChatHistory, type ChatHistoryForgetDependencies } from "./history-owner.js";

/** How long a turn that was told to stop has to do so before the delete gives up. */
const CHAT_STOP_MAX_MS = 10_000;
const CHAT_STOP_POLL_MS = 50;

export interface ChatDeleteDependencies {
  readonly viewer: ChatViewer;
  readonly repositories: ChatHistoryForgetDependencies["repositories"] & Pick<PersistencePort["repositories"], "agentDelegations">;
  readonly store: Pick<DatabaseClient, "chatBelongings" | "chatGoesOn" | "deleteChat">;
  readonly memory: Pick<MemoryServicePort, "forget">;
  readonly dropRetainedEvents: NonNullable<ChatHistoryForgetDependencies["dropRetainedEvents"]>;
  /** Cancels a task for good, and stops the turn it has now. */
  readonly stop: (taskId: string) => Promise<void>;
  /** The model a local chat goes on with, or null when there is none; undefined for a chat that is not local. */
  readonly localModelOf: (workspaceId: string, taskId: string) => Promise<ModelTarget | null | undefined>;
  /** Closes the browser pages these tasks have open. */
  readonly closePages: (taskIds: readonly string[]) => Promise<void>;
  /** Deletes the folders kept of these tasks. */
  readonly deleteFiles: (taskIds: readonly string[]) => void;
  /** The tasks are gone: nobody follows them any more, or has them marked in a list. */
  readonly onDeleted: (taskIds: readonly string[]) => Promise<void>;
  /** Who asked, for the memory's record of what was forgotten. */
  readonly author: string;
  readonly now: () => string;
  readonly stopMaxMs?: number;
}

/**
 * `tasks { action: "delete" }`: a chat erased for good, with its workers, its files and what it taught. It is stopped
 * first, and nothing is erased until nothing of it is going on. Its rows go last, so a delete that was cut short is
 * asked for again and does what is left.
 */
export async function deleteChatCommand(
  deps: ChatDeleteDependencies,
  payload: Extract<TasksPayload, { readonly action: "delete" }>,
  workspaceId: string,
): Promise<IpcAnswer<ChatDeleteAnswer>> {
  const { repositories, store, viewer } = deps;
  const { taskId } = payload;
  const asking = viewer.principalOf(workspaceId);
  if (asking === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  const task = await repositories.tasks.get(taskId);
  // What Tavi keeps for its own work is no chat, and no list shows it.
  if (task === undefined || task.workspaceId !== workspaceId || isPlumbingOrigin(task.origin))
    return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId });
  if (task.chatKind === "home") return refuseKeyed("CONFLICT", "error.task.homeNeverDeleted");
  const delegation = await repositories.agentDelegations.getByWorkerTaskId(taskId);
  const worksFor = delegation?.rootTaskId ?? delegation?.parentTaskId;
  if (task.chatKind === "worker" || worksFor !== undefined)
    return refuseKeyed("CONFLICT", "error.task.workerNotDeleted", { taskId: worksFor ?? taskId });
  // The host's terminal reaches every chat, and still ends none that others are in for its person.
  if (task.members !== undefined && task.principalId !== asking) return refuseKeyed("NOT_AUTHORIZED", "error.task.onlyItsPerson");

  // Read while the chat can still say it: its reminders stay, and hold to it.
  const localModel = await deps.localModelOf(workspaceId, taskId);
  if (!(await stopped(deps, taskId))) return refuseKeyed("CONFLICT", "error.task.stillStopping");
  const { taskIds } = await store.chatBelongings(taskId);
  await deps.closePages(taskIds);
  const now = deps.now();
  for (const id of taskIds) await forgetChatHistory({ repositories, dropRetainedEvents: deps.dropRetainedEvents }, id, now);
  const memory = await forgetMemory(deps, task, asking, payload.keepMemory === true);
  deps.deleteFiles(taskIds);
  const deleted = await store.deleteChat(taskId, localModel);
  // It is cancelled, so only a run that was on its way in can be here; its history and files are gone by now.
  if (deleted.outcome === "busy") return refuseKeyed("CONFLICT", "error.task.partlyDeleted");
  await deps.onDeleted(taskIds);
  return { ok: true, result: { taskId, ...memory } };
}

/** Stops the chat and every worker of it, and waits until nothing of them goes on; false when something still does. */
async function stopped({ store, stop, stopMaxMs = CHAT_STOP_MAX_MS }: ChatDeleteDependencies, taskId: string): Promise<boolean> {
  const until = Date.now() + stopMaxMs;
  const told = new Set<string>();
  for (;;) {
    // Asked first: a turn that is over by now has set every worker of its own to work, and the read after it names them.
    const going = await store.chatGoesOn(taskId);
    const untold = (await store.chatBelongings(taskId)).taskIds.filter((id) => !told.has(id));
    for (const id of untold) {
      told.add(id);
      await stop(id);
    }
    if (!going && untold.length === 0) return true;
    if (Date.now() >= until) return false;
    if (going) await sleep(CHAT_STOP_POLL_MS);
  }
}

/**
 * Forgets the chat's own notes, which nothing else can read, what it proposed that still waits, and, unless it is to be
 * kept, what it taught. Nobody decides another person's memory: theirs stays, as with a chat's history.
 */
async function forgetMemory(
  { store, memory, author }: ChatDeleteDependencies,
  { taskId, principalId, workspaceId }: TaskRecord,
  asking: string,
  keep: boolean,
): Promise<Omit<ChatDeleteAnswer, "taskId">> {
  const { notes, taught } = await store.chatBelongings(taskId);
  const theirs = principalId !== asking;
  const going = theirs ? [] : taught.filter(({ waits }) => waits || !keep);
  const waitsFor = new Set<string>();
  let memories = 0;
  for (const { recordId, principalId: writer, agentId, runId, waits } of [...notes, ...going]) {
    try {
      const receipt = await memory.forget({
        actor: {
          // A note is its writer's: somebody else in the chat, or whoever had it before.
          principalId: writer,
          workspaceId,
          caller: author,
          authority: "operator",
          ...(agentId === null ? {} : { agentId }),
          ...(runId === null ? {} : { runId }),
        },
        recordId,
        reason: "its chat was deleted",
      });
      for (const provider of receipt.pendingProviders ?? []) waitsFor.add(provider);
    } catch (error) {
      // Forgotten elsewhere since it was read: nothing left to do.
      if (TaviError.from(error).code === "NOT_FOUND") continue;
      throw error;
    }
    if (runId === null && !waits) memories += 1;
  }
  const kept = theirs || keep ? taught.filter(({ waits }) => !waits).length : 0;
  return {
    memories,
    ...(kept === 0 ? {} : { memoriesKept: kept }),
    ...(waitsFor.size === 0 ? {} : { memoryWaitsFor: [...waitsFor].sort().slice(0, 16) }),
  };
}

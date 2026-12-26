import { HOME_HANDLE, mayTakeTurn, type AsyncPersistenceRepositories, type TaskRecord } from "@tavi/contracts";

import { isOpenedChat } from "../tasks/sharing.js";

export type ChatNameRepositories = Pick<AsyncPersistenceRepositories, "tasks" | "chatReach">;

/**
 * Whether what a chat's agent writes may go to another: from somebody's Home, or a chat they opened. A private chat
 * keeps what is said in it, and in one that others are in too, a group's among them, no one person can answer for it.
 */
export const mayWrite = (task: Pick<TaskRecord, "chatKind" | "origin" | "memoryMode" | "members">): boolean =>
  (task.chatKind === "home" || isOpenedChat(task)) && task.memoryMode !== "private" && task.members === undefined;

/** A chat somebody can reach by its name. */
export interface NamedChat {
  readonly handle: string;
  readonly task: TaskRecord;
  /** Whether it is their own, and not one that was shared with them. */
  readonly own: boolean;
}

/**
 * The chats `principalId` can name: their Home, those they named, and those shared with them that their own person
 * named. Of two that are called the same their own is meant, and of two shared ones the one first in line.
 */
export async function namedChats(
  { tasks, chatReach }: ChatNameRepositories,
  workspaceId: string,
  principalId: string,
): Promise<readonly NamedChat[]> {
  const found = new Map<string, NamedChat>();
  const add = async (handle: string, taskId: string | undefined, own: boolean): Promise<void> => {
    if (taskId === undefined || found.has(handle)) return;
    const task = await tasks.get(taskId);
    if (task?.workspaceId === workspaceId && (own ? task.principalId === principalId : mayTakeTurn(task, principalId)))
      found.set(handle, { handle, task, own });
  };
  const names = await chatReach.names();
  await add(HOME_HANDLE, await tasks.homeOf(workspaceId, principalId), true);
  for (const own of [true, false])
    for (const name of names) if ((name.principalId === principalId) === own) await add(name.handle, name.taskId, own);
  return [...found.values()];
}

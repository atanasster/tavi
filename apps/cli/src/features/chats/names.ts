import { HOME_HANDLE, isDeviceChat, mayTakeTurn, type AsyncPersistenceRepositories, type TaskRecord } from "@tavi/contracts";

import { isOpenedChat } from "../tasks/sharing.js";

export type ChatNameRepositories = Pick<AsyncPersistenceRepositories, "tasks" | "chatReach">;

/** Whether it is a chat a person opened and talks in. A device's own is the device's, which has a name already. */
export const isPersonsChat = (task: Pick<TaskRecord, "chatKind" | "origin" | "creationOperationKey">): boolean =>
  isOpenedChat(task) && !isDeviceChat(task);

/**
 * Whether what a chat's agent writes may go to another: from somebody's Home, or a chat they opened. A private chat
 * keeps what is said in it, and in one that others are in too, a group's among them, no one person can answer for it.
 */
export const mayWrite = (task: Pick<TaskRecord, "chatKind" | "origin" | "creationOperationKey" | "memoryMode" | "members">): boolean =>
  (task.chatKind === "home" || isPersonsChat(task)) && !isPrivate(task);

/** Whether what is said in it stays there: so its person set it, or others are in it. */
export const isPrivate = ({ memoryMode, members }: Pick<TaskRecord, "memoryMode" | "members">): boolean =>
  memoryMode === "private" || members !== undefined;

/** What a chat with no name is shown as: its title, else its id. */
export const titled = ({ title, taskId }: Pick<TaskRecord, "title" | "taskId">): string =>
  title === null || title === undefined || title === "" ? taskId : title;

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
  const [names, home] = await Promise.all([chatReach.names(), tasks.homeOf(workspaceId, principalId)]);
  const inLine = [
    ...(home === undefined ? [] : [{ handle: HOME_HANDLE, taskId: home, own: true }]),
    ...names.filter((name) => name.principalId === principalId).map((name) => ({ ...name, own: true })),
    ...names.filter((name) => name.principalId !== principalId).map((name) => ({ ...name, own: false })),
  ];
  const found = new Map<string, NamedChat>();
  for (const { handle, own, task } of await Promise.all(
    inLine.map(async ({ handle, taskId, own }) => ({ handle, own, task: await tasks.get(taskId) })),
  ))
    if (
      !found.has(handle) &&
      task?.workspaceId === workspaceId &&
      (own ? task.principalId === principalId : mayTakeTurn(task, principalId))
    )
      found.set(handle, { handle, task, own });
  return [...found.values()];
}

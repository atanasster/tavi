import {
  CHAT_SENDER_NAME_MAX,
  HOME_HANDLE,
  isAttendedOrigin,
  type ChatEnd,
  type ChatPermitName,
  type ChatSender,
  type TaskRecord,
} from "@tavi/contracts";
import { clip, definedOnly } from "@tavi/contracts/util";

import { mayWrite, namedChats, type ChatNameRepositories, type NamedChat } from "./names.js";

/** A chat that another can write to, and what it was let do there without anybody being asked. */
export interface ReachedChat extends NamedChat {
  readonly can: readonly ChatPermitName[];
}

/** A chat that may write to others, and how it is known to them. */
export interface WritingChat {
  readonly task: TaskRecord;
  readonly end: ChatEnd;
  readonly handle: string | undefined;
  readonly reaches: readonly ReachedChat[];
}

export const chatEnd = (taskId: string): ChatEnd => ({ kind: "chat", id: taskId });

/**
 * What the chat of `taskId` can write to: the named chats of the person it is of, and those shared with them. Undefined
 * for one that writes to none, whose person is not there to be asked, or who named no chat and let this one do nothing.
 */
export async function writingChat(repositories: ChatNameRepositories, taskId: string): Promise<WritingChat | undefined> {
  const task = await repositories.tasks.get(taskId);
  if (task === undefined || !mayWrite(task)) return undefined;
  if (task.executionPolicy.mode !== "attended" || !isAttendedOrigin(task.origin)) return undefined;
  const end = chatEnd(taskId);
  const [permits, named] = await Promise.all([
    repositories.chatReach.permits(end),
    namedChats(repositories, task.workspaceId, task.principalId),
  ]);
  const reaches = named
    .filter((chat) => chat.task.taskId !== taskId && chat.task.status !== "cancelled")
    .map((chat) => ({ ...chat, can: permits.find(({ to }) => to.kind === "chat" && to.id === chat.task.taskId)?.can ?? [] }));
  // Everybody has a Home: until somebody names a chat or lets one write there, no chat is told of others.
  if (!named.some(({ handle }) => handle !== HOME_HANDLE) && !reaches.some(({ can }) => can.length > 0)) return undefined;
  const handle = named.find((chat) => chat.own && chat.task.taskId === taskId)?.handle;
  return { task, end, handle, reaches };
}

/** Whether `chat` may be written to with nobody asked. Never one that others are in: what is let is one person's to read. */
export const isLet = ({ can, task }: ReachedChat, permit: ChatPermitName): boolean => task.members === undefined && can.includes(permit);

/** What the chat `from` is called to whoever reads `to`: others are told the name it was given, and never its title. */
export const calledIn = ({ handle, task }: WritingChat, to: ReachedChat): Pick<ChatSender, "name" | "handle"> => {
  const title = to.task.members === undefined ? clip(task.title ?? "", CHAT_SENDER_NAME_MAX, { squeeze: true }) : "";
  return definedOnly({ handle, name: handle ?? (title === "" ? undefined : title) });
};

/** The one of `reaches` that was meant by `said`: people write a name as they please. */
export const reachedChat = (reaches: readonly ReachedChat[], said: string): ReachedChat | undefined => {
  const handle = said
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  return reaches.find((one) => one.handle === handle);
};

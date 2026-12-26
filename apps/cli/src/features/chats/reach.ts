import {
  CHAT_HOPS_MAX,
  CHAT_SENDER_NAME_MAX,
  HOME_HANDLE,
  isAttendedOrigin,
  sameChatEnd,
  type ChatEnd,
  type ChatPermitName,
  type ChatSender,
  type ReadChain,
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

/** A chat that may write to others, in the turn it takes now, and the line of messages that the turn answers, if any. */
export interface WritingTurn {
  readonly chat: WritingChat;
  readonly chain: ReadChain | undefined;
}

/** Why nothing is written to `target` in this turn, whoever allows it: what the turn answers came from there, or far enough. */
export function whyNotNow({ chain }: WritingTurn, target: ReachedChat): string | undefined {
  if (chain === undefined) return undefined;
  if (chain.origins.some((origin) => sameChatEnd(origin, chatEnd(target.task.taskId))))
    return `what this turn answers began in ${target.handle}: write nothing back there; say it in your reply, which the person reads in this chat`;
  return chain.hops < CHAT_HOPS_MAX
    ? undefined
    : `this came through ${String(CHAT_HOPS_MAX)} chats already: say it in your reply instead of passing it on`;
}

/** What each chat can write to in the turn it takes. */
export interface ChatsReach {
  readonly now: (taskId: string) => Promise<WritingTurn | undefined>;
  /** As the tools of a model call are listed: one reading serves all who ask meanwhile, and is remembered. */
  readonly listing: (taskId: string) => Promise<WritingTurn | undefined>;
  /** What it was when the tools were last listed: a call is judged, and its card drawn, without I/O. */
  readonly listed: (taskId: string) => WritingTurn | undefined;
}

/** How many chats' reaches are remembered between the listing of a turn's tools and the calls made of them. */
const REMEMBERED_MAX = 256;

export function chatsReach(repositories: ChatNameRepositories, chatChain: (taskId: string) => Promise<ReadChain | undefined>): ChatsReach {
  const remembered = new Map<string, WritingTurn>();
  const reading = new Map<string, Promise<WritingTurn | undefined>>();
  const now = async (taskId: string): Promise<WritingTurn | undefined> => {
    const chat = await writingChat(repositories, taskId);
    const turn = chat === undefined ? undefined : { chat, chain: await chatChain(taskId) };
    remembered.delete(taskId);
    if (turn === undefined) return undefined;
    remembered.set(taskId, turn);
    if (remembered.size > REMEMBERED_MAX) remembered.delete(remembered.keys().next().value ?? "");
    return turn;
  };
  return {
    now,
    listing: async (taskId) => {
      const read = reading.get(taskId) ?? now(taskId).finally(() => reading.delete(taskId));
      reading.set(taskId, read);
      return await read;
    },
    listed: (taskId) => remembered.get(taskId),
  };
}

/** The chats that can be written to in this turn. */
export const openChats = (turn: WritingTurn | undefined): readonly ReachedChat[] =>
  turn?.chat.reaches.filter((one) => whyNotNow(turn, one) === undefined) ?? [];

/** The chats that one can write to, as a turn is told of them: `home (the person's Home)`, `garden`, `trip (others read it)`. */
export const chatsTold = (reaches: readonly ReachedChat[]): readonly string[] =>
  reaches.map(({ handle, task }) => {
    if (handle === HOME_HANDLE) return `${handle} (the person's Home)`;
    return task.members === undefined ? handle : `${handle} (others read it)`;
  });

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

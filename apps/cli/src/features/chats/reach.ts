import {
  CHAT_HOPS_MAX,
  CHAT_SENDER_NAME_MAX,
  deviceOfChat,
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

import { isPrivate, mayWrite, namedChats, type ChatNameRepositories } from "./names.js";

/** A device served by name that has a chat of its own. */
export interface ChatDevice {
  readonly id: string;
  readonly handle: string;
  /** Tells it from one that is added under its id later. */
  readonly addedAt: string;
  /** It says or shows its answer where it stands: another answers in its chat alone. */
  readonly answersThere: boolean;
  /** The chat it speaks in now, if anything was said to it yet. */
  readonly taskId: string | undefined;
}

/** The devices served by name, for an owner that serves them. */
export interface DeviceChats {
  /** Those that `task` might write to: for an admin's chat the household's and their own that they may use, for a device's own every other one. */
  readonly reached: (task: TaskRecord) => Promise<readonly ChatDevice[]>;
  /** The chat a device speaks in, begun where it has none, and begun afresh where it was quiet for a while. */
  readonly open: (deviceId: string) => Promise<string>;
  /**
   * Has the chat of a device be there, by the name it has now, once a person approved a device that has one: it is among
   * the chats before anything was said in it. One that was erased is begun by the next thing said, and not by this.
   */
  readonly settle: (deviceId: string) => Promise<void>;
  /** What a device is called now, while it is there. */
  readonly handleOf: (deviceId: string) => string | undefined;
  /** The turn of a chat that `admissionId` belonged to ended: what a device answered another chat is said aloud where it stands. */
  readonly ended: (taskId: string, admissionId: string) => Promise<void>;
}

/** A chat that another can write to, and what it was let do there without anybody being asked. */
export interface ReachedChat {
  readonly handle: string;
  readonly end: ChatEnd;
  /** Undefined for a device that nothing was said to yet. */
  readonly task: TaskRecord | undefined;
  /** The device whose own chat it is. */
  readonly device?: ChatDevice;
  readonly can: readonly ChatPermitName[];
}

/** Whether others than one person read it. */
export const othersRead = ({ task }: ReachedChat): boolean => task?.members !== undefined;

/** A chat that may write to others, and how it is known to them. */
export interface WritingChat {
  readonly task: TaskRecord;
  readonly end: ChatEnd;
  readonly handle: string | undefined;
  readonly reaches: readonly ReachedChat[];
}

const chatEnd = (id: string): ChatEnd => ({ kind: "chat", id });
const deviceEnd = (id: string): ChatEnd => ({ kind: "device", id });

/**
 * What the chat of `taskId` can write to: the named chats of the person it is of, those shared with them, and the devices
 * they may use; a device's own chat, only what it was let write to, since nobody stands there to be asked. Undefined
 * for one that writes to none, whose person is not there to be asked, or who named no chat and let this one do nothing.
 */
export async function writingChat(
  repositories: ChatNameRepositories,
  taskId: string,
  devices: DeviceChats | undefined,
  known?: TaskRecord,
): Promise<WritingChat | undefined> {
  const task = known ?? (await repositories.tasks.get(taskId));
  if (task === undefined) return undefined;
  const itself = deviceOfChat(task);
  if (itself === undefined ? !mayWrite(task) : devices === undefined || isPrivate(task)) return undefined;
  if (task.executionPolicy.mode !== "attended" || !isAttendedOrigin(task.origin)) return undefined;
  const end = itself === undefined ? chatEnd(taskId) : deviceEnd(itself);
  const [permits, named, served] = await Promise.all([
    repositories.chatReach.permits(end),
    namedChats(repositories, task.workspaceId, task.principalId),
    devices?.reached(task) ?? [],
  ]);
  const can = (to: ChatEnd): readonly ChatPermitName[] => permits.find((one) => sameChatEnd(one.to, to))?.can ?? [];
  const reaches = [
    ...named
      .filter((chat) => chat.task.taskId !== taskId && chat.task.status !== "cancelled")
      .map(
        (chat): ReachedChat => ({
          handle: chat.handle,
          task: chat.task,
          end: chatEnd(chat.task.taskId),
          can: can(chatEnd(chat.task.taskId)),
        }),
      ),
    ...(await Promise.all(
      served.map(async (device): Promise<ReachedChat> => {
        const chat = device.taskId === undefined ? undefined : await repositories.tasks.get(device.taskId);
        return { handle: device.handle, task: chat, device, end: deviceEnd(device.id), can: can(deviceEnd(device.id)) };
      }),
    )),
  ].filter((one) => itself === undefined || (one.can.length > 0 && !othersRead(one)));
  if (itself !== undefined) {
    const handle = devices?.handleOf(itself);
    return reaches.length === 0 || handle === undefined ? undefined : { task, end, handle, reaches };
  }
  // Everybody has a Home: until somebody names a chat or lets one write there, or a device has a chat, no chat is told of others.
  if (served.length === 0 && !named.some((one) => one.handle !== HOME_HANDLE) && !reaches.some((one) => one.can.length > 0))
    return undefined;
  const handle = named.find((chat) => chat.own && chat.task.taskId === taskId)?.handle;
  return { task, end, handle, reaches };
}

/** Whether `chat` may be written to with nobody asked. Never one that others are in: what is let is one person's to read. */
export const isLet = (chat: ReachedChat, permit: ChatPermitName): boolean => !othersRead(chat) && chat.can.includes(permit);
/** Whether a message left there begins a turn. A device has no next turn until somebody speaks to it, so there each does. */
export const isWoken = (chat: ReachedChat): boolean => chat.device !== undefined || isLet(chat, "wake");

/** A chat that may write to others, in the turn it takes now, and the line of messages that the turn answers, if any. */
export interface WritingTurn {
  readonly chat: WritingChat;
  readonly chain: ReadChain | undefined;
}

/** Why nothing is written to `target` in this turn, whoever allows it: what the turn answers came from there, or far enough. */
export function whyNotNow({ chain }: WritingTurn, target: ReachedChat): string | undefined {
  if (chain === undefined) return undefined;
  if (chain.origins.some((origin) => sameChatEnd(origin, target.end)))
    return `what this turn answers began in ${target.handle}: write nothing back there; say it in your reply, which the person reads in this chat`;
  return chain.hops < CHAT_HOPS_MAX
    ? undefined
    : `this came through ${String(CHAT_HOPS_MAX)} chats already: say it in your reply instead of passing it on`;
}

/** What each chat can write to in the turn it takes. */
export interface ChatsReach {
  readonly now: (taskId: string) => Promise<WritingTurn | undefined>;
  /** As the tools of a model call are listed: one reading serves all who ask meanwhile, and is remembered. `task`: as it was just read. */
  readonly listing: (taskId: string, task?: TaskRecord) => Promise<WritingTurn | undefined>;
  /** What it was when the tools were last listed: a call is judged, and its card drawn, without I/O. */
  readonly listed: (taskId: string) => WritingTurn | undefined;
}

/** How many chats' reaches are remembered between the listing of a turn's tools and the calls made of them. */
const REMEMBERED_MAX = 256;

export function chatsReach(
  repositories: ChatNameRepositories,
  chatChain: (taskId: string) => Promise<ReadChain | undefined>,
  devices: () => DeviceChats | undefined,
): ChatsReach {
  const remembered = new Map<string, WritingTurn>();
  const reading = new Map<string, Promise<WritingTurn | undefined>>();
  const now = async (taskId: string, task?: TaskRecord): Promise<WritingTurn | undefined> => {
    const chat = await writingChat(repositories, taskId, devices(), task);
    const turn = chat === undefined ? undefined : { chat, chain: await chatChain(taskId) };
    remembered.delete(taskId);
    if (turn === undefined) return undefined;
    remembered.set(taskId, turn);
    if (remembered.size > REMEMBERED_MAX) remembered.delete(remembered.keys().next().value ?? "");
    return turn;
  };
  return {
    now: async (taskId) => await now(taskId),
    listing: async (taskId, task) => {
      const read = reading.get(taskId) ?? now(taskId, task).finally(() => reading.delete(taskId));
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
  reaches.map((chat) => {
    if (chat.handle === HOME_HANDLE) return `${chat.handle} (the person's Home)`;
    if (chat.device !== undefined)
      return `${chat.handle} (a device, which ${chat.device.answersThere ? "says or shows its answer there" : "answers in writing"})`;
    return othersRead(chat) ? `${chat.handle} (others read it)` : chat.handle;
  });

/** What the chat `from` is called to whoever reads `to`: others are told the name it was given, and never its title. */
export const calledIn = ({ handle, task }: WritingChat, to: ReachedChat): Pick<ChatSender, "name" | "handle"> => {
  const title = !othersRead(to) ? clip(task.title ?? "", CHAT_SENDER_NAME_MAX, { squeeze: true }) : "";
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

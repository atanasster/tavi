import {
  DEFAULT_WORKSPACE_ID,
  keyedError,
  type AsyncPersistenceRepositories,
  type ChatEnd,
  type ChatsAnswer,
  type ChatsPayload,
  type TaskRecord,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import type { ChatViewer } from "../tasks/access.js";
import { isOpenedChat } from "../tasks/sharing.js";
import { mayWrite, namedChats } from "./names.js";

export interface ChatsDependencies {
  readonly viewer: ChatViewer;
  readonly repositories: Pick<AsyncPersistenceRepositories, "tasks" | "chatReach" | "people">;
  readonly now: () => string;
}

/** What a chat with no name is shown as: its title, else its id. */
const titled = ({ title, taskId }: TaskRecord): string => (title === null || title === undefined || title === "" ? taskId : title);

/** `chats`: what a person's own chats are called, and which of them may write to which chat. */
export async function chatsCommand(deps: ChatsDependencies, payload: ChatsPayload): Promise<IpcAnswer<ChatsAnswer>> {
  const { tasks, chatReach, people } = deps.repositories;
  const workspaceId = payload.workspaceId ?? DEFAULT_WORKSPACE_ID;
  const asking = deps.viewer.principalOf(workspaceId);
  if (asking === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  /** A chat of the person's own, by its id: another's is no more there than one that never was. */
  const theirs = async (taskId: string): Promise<TaskRecord | undefined> => {
    const task = await tasks.get(taskId);
    return task?.workspaceId === workspaceId && task.principalId === asking ? task : undefined;
  };
  /** The same, by its name too. */
  const ownChat = async (chat: string): Promise<TaskRecord> => {
    const chats = await namedChats(deps.repositories, workspaceId, asking);
    const task = chats.find(({ handle, own }) => own && handle === chat)?.task ?? (await theirs(chat));
    if (task === undefined) throw keyedError("NOT_FOUND", "error.chats.nobodyCalled", { name: chat });
    return task;
  };
  try {
    if (payload.action === "name") {
      const task = await ownChat(payload.chat);
      // A private chat is kept from everything else that is said here, and a cancelled one takes no more turns.
      if (payload.handle !== null && (!isOpenedChat(task) || task.memoryMode === "private" || task.status === "cancelled"))
        return refuseKeyed("CONFLICT", "error.chats.cannotBeNamed");
      await chatReach.name({ taskId: task.taskId, handle: payload.handle }, deps.now());
    }
    if (payload.action === "permit") {
      const { to: reader, can } = payload;
      const from = await ownChat(payload.from);
      if (can.length > 0 && !mayWrite(from)) throw keyedError("CONFLICT", "error.chats.mayNotWrite");
      const chats = await namedChats(deps.repositories, workspaceId, asking);
      const to = chats.find(({ handle, task }) => handle === reader || task.taskId === reader)?.task.taskId;
      // What was let is taken back from one that has no name any more, by its id: of any other nothing is said.
      const wasLet = async (): Promise<boolean> =>
        (await chatReach.permits({ kind: "chat", id: from.taskId })).some((one) => one.to.kind === "chat" && one.to.id === reader);
      const id = to ?? (can.length === 0 && (await wasLet()) ? reader : undefined);
      if (id === undefined) throw keyedError("NOT_FOUND", "error.chats.nobodyCalled", { name: reader });
      await chatReach.permit({ from: { kind: "chat", id: from.taskId }, to: { kind: "chat", id }, can }, deps.now());
    }
    const chats = await namedChats(deps.repositories, workspaceId, asking);
    const persons = chats.every(({ own }) => own) ? [] : await people.list(workspaceId, { removed: true });
    const permits: ChatsAnswer["permits"] = [];
    const called = async ({ id }: ChatEnd): Promise<string> => {
      const named = chats.find(({ task }) => task.taskId === id)?.handle;
      const task = named === undefined ? await theirs(id) : undefined;
      return named ?? (task === undefined ? id : titled(task));
    };
    for (const { from, to, can } of await chatReach.permits()) {
      const writer = from.kind === "chat" && to.kind === "chat" ? await theirs(from.id) : undefined;
      if (writer === undefined) continue;
      const inForce = mayWrite(writer) && chats.some(({ task }) => task.taskId === to.id);
      permits.push({ from, fromName: await called(from), to, toName: await called(to), can: [...can], inForce });
    }
    return {
      ok: true,
      result: {
        chats: chats.map(({ handle, task, own }) => ({
          taskId: task.taskId,
          handle,
          ...definedOnly({
            title: task.title ?? undefined,
            of: own ? undefined : persons.find(({ principalId }) => principalId === task.principalId)?.name,
          }),
        })),
        permits,
      },
    };
  } catch (error) {
    return refusalFrom(error);
  }
}

import {
  DEFAULT_WORKSPACE_ID,
  keyedError,
  type AsyncPersistenceRepositories,
  type ChatEnd,
  type ReachableDevice,
  type ChatsAnswer,
  type ChatsPayload,
  type DeviceRecord,
  type TaskRecord,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import type { ChatViewer } from "../tasks/access.js";
import { turnDeviceIn } from "../device/declared.js";
import { reachesDevices } from "../device/permits.js";
import { isPersonsChat, mayWrite, namedChats, titled } from "./names.js";

export interface ChatsDependencies {
  readonly viewer: ChatViewer;
  readonly repositories: Pick<AsyncPersistenceRepositories, "tasks" | "chatReach" | "people" | "devices">;
  readonly now: () => string;
}

/** `chats`: what a person's own chats are called, and which of them, and of an admin's devices, may write to which. */
export async function chatsCommand(deps: ChatsDependencies, payload: ChatsPayload): Promise<IpcAnswer<ChatsAnswer>> {
  const { tasks, chatReach, people, devices: served } = deps.repositories;
  const workspaceId = payload.workspaceId ?? DEFAULT_WORKSPACE_ID;
  const asking = deps.viewer.principalOf(workspaceId);
  if (asking === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  // The chats of the devices are the main admin's: only theirs write to those, and are written to by them.
  const person = await people.get(workspaceId, asking);
  const all = workspaceId === DEFAULT_WORKSPACE_ID && reachesDevices(person) ? await served.list() : [];
  const known = person?.primary === true ? all : [];
  const devices: ReachableDevice[] = [];
  for (const device of known) {
    const { id, handle, name } = device;
    // One that says it neither speaks nor shows what it answers has no chat.
    if ((await turnDeviceIn(served, device))?.channel !== "none") devices.push({ id, handle, name });
  }
  /** A chat of the person's own, by its id: another's is no more there than one that never was. */
  const theirs = async (taskId: string): Promise<TaskRecord | undefined> => {
    const task = await tasks.get(taskId);
    return task?.workspaceId === workspaceId && task.principalId === asking ? task : undefined;
  };
  const nobody = (name: string) => keyedError("NOT_FOUND", "error.chats.nobodyCalled", { name });
  /** The same, by its name too. */
  const ownChat = async (chat: string): Promise<TaskRecord> => {
    const chats = await namedChats(deps.repositories, workspaceId, asking);
    const task = chats.find(({ handle, own }) => own && handle === chat)?.task ?? (await theirs(chat));
    if (task === undefined) throw nobody(chat);
    return task;
  };
  /**
   * The device that is meant, if it is one: by its handle, which no chat has for a name, or by its id, which one may
   * have, and is then meant.
   */
  const deviceCalled = async (said: string): Promise<DeviceRecord | undefined> => {
    const device =
      all.find(({ handle }) => handle === said) ??
      ((await namedChats(deps.repositories, workspaceId, asking)).some(({ handle }) => handle === said)
        ? undefined
        : all.find(({ id }) => id === said));
    if (device !== undefined && person?.primary !== true) throw keyedError("CONFLICT", "error.chats.notTheDevices");
    return device;
  };
  /** Refuses to let anything be done with a device that has no chat; what was let is taken back all the same. */
  const conversing = (device: DeviceRecord): ChatEnd => {
    if (payload.action === "permit" && payload.can.length > 0 && !devices.some(({ id }) => id === device.id))
      throw keyedError("CONFLICT", "error.chats.noChat", { name: device.handle });
    return { kind: "device", id: device.id };
  };
  const listed = async (): Promise<IpcAnswer<ChatsAnswer>> => {
    const chats = await namedChats(deps.repositories, workspaceId, asking);
    const persons = chats.every(({ own }) => own) ? [] : await people.list(workspaceId, { removed: true });
    const permits: ChatsAnswer["permits"] = [];
    const called = async ({ kind, id }: ChatEnd): Promise<string> => {
      if (kind === "device") return known.find((device) => device.id === id)?.handle ?? id;
      const named = chats.find(({ task }) => task.taskId === id)?.handle;
      const task = named === undefined ? await theirs(id) : undefined;
      return named ?? (task === undefined ? id : titled(task));
    };
    for (const { from, to, can } of await chatReach.permits()) {
      const isTheirs = (end: ChatEnd): boolean => end.kind === "device" && known.some(({ id }) => id === end.id);
      const converses = (end: ChatEnd): boolean => devices.some(({ id }) => id === end.id);
      const writer = from.kind === "chat" ? await theirs(from.id) : undefined;
      // Of what a device was let do with a chat of somebody else's, nothing is said.
      const isKnown = to.kind === "device" ? isTheirs(to) : from.kind === "chat" || (await theirs(to.id)) !== undefined;
      if ((from.kind === "chat" ? writer === undefined : !isTheirs(from)) || !isKnown) continue;
      const inForce =
        (writer === undefined ? converses(from) : mayWrite(writer)) &&
        (to.kind === "device" ? converses(to) : chats.some(({ task }) => task.taskId === to.id && task.members === undefined));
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
        devices,
        permits,
      },
    };
  };
  try {
    if (payload.action === "name") {
      const task = await ownChat(payload.chat);
      // A private chat is kept from everything else that is said here, and a cancelled one takes no more turns.
      if (payload.handle !== null && (!isPersonsChat(task) || task.memoryMode === "private" || task.status === "cancelled"))
        return refuseKeyed("CONFLICT", "error.chats.cannotBeNamed");
      await chatReach.name({ taskId: task.taskId, handle: payload.handle }, deps.now());
    }
    if (payload.action === "permit") {
      const { to: reader, can } = payload;
      const writer = async (): Promise<ChatEnd> => {
        const device = await deviceCalled(payload.from);
        if (device !== undefined) return conversing(device);
        const own = await ownChat(payload.from);
        if (can.length > 0 && !mayWrite(own)) throw keyedError("CONFLICT", "error.chats.mayNotWrite");
        return { kind: "chat", id: own.taskId };
      };
      const from = await writer();
      const target = await deviceCalled(reader);
      if (target !== undefined) {
        await chatReach.permit({ from, to: conversing(target), can }, deps.now());
        return await listed();
      }
      const chats = await namedChats(deps.repositories, workspaceId, asking);
      const to = chats.find(({ handle, task }) => handle === reader || task.taskId === reader)?.task.taskId;
      // What was let is taken back from one that has no name any more, by its id: of any other nothing is said.
      const wasLet = async (): Promise<boolean> =>
        (await chatReach.permits(from)).some((one) => one.to.kind === "chat" && one.to.id === reader);
      const id = to ?? (can.length === 0 && (await wasLet()) ? reader : undefined);
      if (id === undefined) throw nobody(reader);
      await chatReach.permit({ from, to: { kind: "chat", id }, can }, deps.now());
    }
    return await listed();
  } catch (error) {
    return refusalFrom(error);
  }
}

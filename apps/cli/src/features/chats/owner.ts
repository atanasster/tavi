import {
  DEFAULT_WORKSPACE_ID,
  isHousehold,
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
import { hasChat } from "../device/declared.js";
import { reachesDevices } from "../device/permits.js";
import { permittedOn } from "../device/permits.js";
import { isPersonsChat, mayWrite, namedChats, titled } from "./names.js";

export interface ChatsDependencies {
  readonly viewer: ChatViewer;
  readonly repositories: Pick<AsyncPersistenceRepositories, "tasks" | "chatReach" | "people" | "devices" | "permits">;
  /** Whom a device answers as (`features/device/holder.ts`). */
  readonly holderOf: (device: DeviceRecord) => string;
  readonly now: () => string;
}

/** `chats`: what a person's own chats are called, and which of them, and of an admin's devices, may write to which. */
export async function chatsCommand(deps: ChatsDependencies, payload: ChatsPayload): Promise<IpcAnswer<ChatsAnswer>> {
  const { tasks, chatReach, people, devices: served } = deps.repositories;
  const workspaceId = payload.workspaceId ?? DEFAULT_WORKSPACE_ID;
  const asking = deps.viewer.principalOf(workspaceId);
  if (asking === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  // An admin's chats write to the household's devices and to their own. Another person's is written to by that person alone.
  const all = workspaceId === DEFAULT_WORKSPACE_ID && reachesDevices(await people.get(workspaceId, asking)) ? await served.list() : [];
  const isShared = (device: DeviceRecord): boolean => isHousehold(deps.holderOf(device));
  const known = all.filter((device) => isShared(device) || deps.holderOf(device) === asking);
  /**
   * Whether anything one end writes reaches the other at all: a person's chat any device they know of, a device only
   * what is of whoever it answers as. The household has no chats that a person could name.
   */
  const reaches = (from: ChatEnd, to: ChatEnd): boolean => {
    if (from.kind === "chat") return to.kind === "chat" || known.some(({ id }) => id === to.id);
    const writer = known.find(({ id }) => id === from.id);
    const reader = known.find(({ id }) => id === to.id);
    if (writer === undefined) return false;
    return to.kind === "chat" ? !isShared(writer) : reader !== undefined && isShared(writer) === isShared(reader);
  };
  const asker = { kind: "person", id: asking } as const;
  const held = known.length === 0 ? [] : await deps.repositories.permits.list(asker);
  /** Whether the asker may use a device at all, which their chats need besides. */
  const mayUse = (id: string): boolean => permittedOn(asker, id, held.find(({ device }) => device === id)?.can ?? []).includes("see");
  const devices: ReachableDevice[] = [];
  for (const device of known) {
    const { id, handle, name } = device;
    if (await hasChat(served, device)) devices.push({ id, handle, name, ...(isShared(device) ? { household: true as const } : {}) });
  }
  /** A chat of the person's own, by its id: another's is no more there than one that never was. */
  const theirs = async (taskId: string): Promise<TaskRecord | undefined> => {
    const task = await tasks.get(taskId);
    return task?.workspaceId === workspaceId && task.principalId === asking ? task : undefined;
  };
  /** Whether what is let is between a device and a chat of the asker's own: theirs to see and to take back, whoever has the device now. */
  const isBetween = async ({ from, to }: { readonly from: ChatEnd; readonly to: ChatEnd }, device: string): Promise<boolean> => {
    const chat = from.kind === "chat" ? from : to;
    const other = from.kind === "chat" ? to : from;
    return other.kind === "device" && other.id === device && chat.kind === "chat" && (await theirs(chat.id)) !== undefined;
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
    if (device === undefined || known.includes(device)) return device;
    if (payload.action === "permit" && payload.can.length === 0)
      for (const permit of await chatReach.permits()) if (await isBetween(permit, device.id)) return device;
    throw keyedError("CONFLICT", "error.chats.anothersDevice", { name: device.handle });
  };
  /** Refuses to let anything be done with a device that has no chat; what was let is taken back all the same. */
  const conversing = (device: DeviceRecord): ChatEnd => {
    if (payload.action === "permit" && payload.can.length > 0 && !devices.some(({ id }) => id === device.id))
      throw keyedError("CONFLICT", "error.chats.noChat", { name: device.handle });
    return { kind: "device", id: device.id };
  };
  const permit = async (from: ChatEnd, to: ChatEnd): Promise<void> => {
    if (payload.action !== "permit") return;
    // What was let before a device changed hands is taken back all the same.
    if (payload.can.length > 0) {
      const handleOf = (end: ChatEnd): string => known.find(({ id }) => id === end.id)?.handle ?? end.id;
      if (!reaches(from, to)) throw keyedError("CONFLICT", "error.chats.notOfTheSame", { name: handleOf(from) });
      if (from.kind === "chat" && to.kind === "device" && !mayUse(to.id))
        throw keyedError("CONFLICT", "error.chats.notYetYours", { name: handleOf(to) });
    }
    await chatReach.permit({ from, to, can: payload.can }, deps.now());
  };
  const listed = async (): Promise<IpcAnswer<ChatsAnswer>> => {
    const chats = await namedChats(deps.repositories, workspaceId, asking);
    const persons = chats.every(({ own }) => own) ? [] : await people.list(workspaceId, { removed: true });
    const permits: ChatsAnswer["permits"] = [];
    const called = async ({ kind, id }: ChatEnd): Promise<string> => {
      if (kind === "device") return all.find((device) => device.id === id)?.handle ?? id;
      const named = chats.find(({ task }) => task.taskId === id)?.handle;
      const task = named === undefined ? await theirs(id) : undefined;
      return named ?? (task === undefined ? id : titled(task));
    };
    for (const { from, to, can } of await chatReach.permits()) {
      const isTheirs = (end: ChatEnd): boolean => end.kind === "device" && known.some(({ id }) => id === end.id);
      const converses = (end: ChatEnd): boolean => devices.some(({ id }) => id === end.id);
      const writer = from.kind === "chat" ? await theirs(from.id) : undefined;
      // Of what a device was let do with a chat of somebody else's, nothing is said, nor of two devices that are not both known.
      const device = from.kind === "device" ? from : to;
      const isShown =
        device.kind === "chat"
          ? writer !== undefined
          : from.kind === to.kind
            ? isTheirs(from) && isTheirs(to)
            : all.some(({ id }) => id === device.id) && (await isBetween({ from, to }, device.id));
      if (!isShown) continue;
      const inForce =
        reaches(from, to) &&
        (writer === undefined ? converses(from) : mayWrite(writer)) &&
        (to.kind === "device"
          ? converses(to) && (writer === undefined || mayUse(to.id))
          : chats.some(({ task }) => task.taskId === to.id && task.members === undefined));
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
        await permit(from, conversing(target));
        return await listed();
      }
      const chats = await namedChats(deps.repositories, workspaceId, asking);
      const to = chats.find(({ handle, task }) => handle === reader || task.taskId === reader)?.task.taskId;
      // What was let is taken back from one that has no name any more, by its id: of any other nothing is said.
      const wasLet = async (): Promise<boolean> =>
        (await chatReach.permits(from)).some((one) => one.to.kind === "chat" && one.to.id === reader);
      const id = to ?? (can.length === 0 && (await wasLet()) ? reader : undefined);
      if (id === undefined) throw nobody(reader);
      await permit(from, { kind: "chat", id });
    }
    return await listed();
  } catch (error) {
    return refusalFrom(error);
  }
}

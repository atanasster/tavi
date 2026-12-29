import {
  DEFAULT_WORKSPACE_ID,
  deviceOfChat,
  isHousehold,
  type AsyncPersistenceRepositories,
  type DeviceRecord,
  type ReadChain,
} from "@tavi/contracts";
import { clip, errorMessage } from "@tavi/contracts/util";

import type { ChatDevice, DeviceChats } from "../chats/reach.js";
import { withoutMoodTag, type DeviceCallEnd, type DeviceCalls } from "./calls.js";
import { answersThere, hasChat, hasChatFromTheStart, turnDeviceOf } from "./declared.js";
import { permittedOn, reachesDevices } from "./permits.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * The devices served by name among the chats: each is known by its handle, not by the chat it speaks in. What it
 * answers another chat is said aloud where it stands, since nobody there began that turn and nobody hears it otherwise.
 */

/** The most of a reply that is said unasked, and the less that is tried where its figures, written as words, are too long to say. */
const SAID_AT_ONCE = [1_200, 500] as const;
/** What begins the key of all that a rule of a device sets off (`rules.ts`). */
export const RULE_KEY = "rule:";
/** What a small screen shows of one. */
const SHOWN_AT_ONCE = 40;

/** What the chat begun for a device before anything was said to it is known by. No colon: that parts an operation key. */
export const firstChatOf = ({ addedAt }: Pick<DeviceRecord, "addedAt">): string => `first-${String(Date.parse(addedAt))}`;

export interface DeviceChatsDependencies {
  readonly registry: Pick<DeviceRegistry, "list" | "get" | "manifests">;
  readonly repositories: Pick<AsyncPersistenceRepositories, "people" | "permits" | "tasks">;
  /** Whom a device answers as (`holder.ts`). */
  readonly holderOf: (deviceId: string) => string | undefined;
  /** The chat a device speaks in now, if it has one. */
  readonly chatOf: (deviceId: string) => Promise<string | undefined>;
  /** Whether one can be begun for a device that never had one: not again for one whose chat was erased. */
  readonly mayBegin: (deviceId: string) => boolean;
  /**
   * The same, begun with no turn in it where it has none. With `first`, the same words for the same device each time, one
   * that was begun and not kept as the device's is found and not begun again.
   */
  readonly openChat: (deviceId: string, first?: string) => Promise<string>;
  readonly calls: Pick<DeviceCalls, "say" | "show">;
  /** The line of messages between chats that the turn which `admissionId` belonged to was part of, if any. */
  readonly chatChain: (taskId: string, admissionId: string) => Promise<ReadChain | undefined>;
  readonly log: (message: string, fields: Record<string, unknown>) => void;
}

export function deviceChats(deps: DeviceChatsDependencies): DeviceChats {
  const { registry, repositories, calls } = deps;
  /** Says it there, or shows it, once the room is quiet: nothing waits for that. */
  const tell = async (deviceId: string, workspaceId: string, said: string, key: string): Promise<void> => {
    const device = await turnDeviceOf(registry, deviceId);
    // Its answer is in its chat, and nobody is told it there.
    if (!answersThere(device)) return;
    let end: DeviceCallEnd | undefined;
    if (device === undefined || device.speaks) {
      for (const most of SAID_AT_ONCE) {
        end = await calls.say({ deviceId, workspaceId, text: clip(said, most), key });
        if (end.how !== "long") break;
      }
    } else if (device.shows) {
      // Another chat had a part in it, and what that had read is not told here.
      end = await calls.show({ deviceId, text: clip(said, SHOWN_AT_ONCE, { squeeze: true }), key, tainted: true });
    }
    if (end?.how !== "ended" || end.outcome !== "done")
      deps.log("what a device answered another chat was not said or shown there to its end", { device: deviceId, how: end?.how ?? "text" });
  };
  const failed = (taskId: string) => (error: unknown) =>
    deps.log("what a device answered another chat could not be said there", { taskId, reason: errorMessage(error) });
  const ended = async (taskId: string, admissionId: string): Promise<void> => {
    const chat = await repositories.tasks.get(taskId);
    const deviceId = chat === undefined ? undefined : deviceOfChat(chat);
    if (chat === undefined || deviceId === undefined || registry.get(deviceId) === undefined) return;
    const admissions = await repositories.tasks.listAdmissions(taskId);
    const at = admissions.findIndex((one) => one.admissionId === admissionId);
    // What goes on after an approval is still the turn that waited.
    const began = admissions.slice(0, at + 1).findLast(({ kind }) => kind === "start" || kind === "reply");
    // Nobody waits there for what a rule asked, as nobody does for what another chat did.
    if (began?.operationKey.startsWith(RULE_KEY) !== true && (await deps.chatChain(taskId, admissionId)) === undefined) return;
    // That turn's own answer: somebody may have spoken to the device meanwhile, and wait for theirs.
    const result = admissions[at]?.result;
    const said = result?.status === "completed" ? withoutMoodTag(result.finalText).trim() : "";
    // A chat of its own from before it kept to one, or that an erased one replaced: it speaks there no more.
    if (said === "" || (await deps.chatOf(deviceId)) !== taskId) return;
    void tell(deviceId, chat.workspaceId, said, `answer:${admissionId}`).catch(failed(taskId));
  };

  const settled = async (id: string): Promise<void> => {
    const device = registry.get(id);
    if (device === undefined || (await deps.chatOf(id)) !== undefined || !deps.mayBegin(id)) return;
    if (await hasChatFromTheStart(registry, device)) await deps.openChat(id, firstChatOf(device));
  };

  return {
    settle: async (id) =>
      await settled(id).catch((error: unknown) =>
        deps.log("a device's chat could not be begun: the first thing said to it does", { device: id, reason: errorMessage(error) }),
      ),
    reached: async (task) => {
      if (task.workspaceId !== DEFAULT_WORKSPACE_ID) return [];
      const itself = deviceOfChat(task);
      const devices = registry.list().filter(({ id }) => id !== itself);
      if (devices.length === 0) return [];
      // A chat that a device spoke in for somebody it answers no more is not written from as that device.
      if (itself !== undefined && deps.holderOf(itself) !== task.principalId) return [];
      const person = await repositories.people.get(task.workspaceId, task.principalId);
      // Of the chats of people, the main admin's alone write to devices.
      if (itself === undefined && (!reachesDevices(person) || person?.primary !== true)) return [];
      const holder = { kind: "person", id: task.principalId } as const;
      // A device's own chat reaches those it was let write to, which its permits say; a person's, those they may use.
      const held = itself === undefined ? await repositories.permits.list(holder) : [];
      const found = await Promise.all(
        devices.map(async (device): Promise<readonly ChatDevice[]> => {
          const { id, handle, addedAt } = device;
          // A turn there is its holder's, with their memory: no other person's words begin one, nor any device's but theirs.
          const theirs = deps.holderOf(id);
          if (theirs !== task.principalId && !(itself === undefined && isHousehold(theirs))) return [];
          const can = held.find(({ device }) => device === id)?.can ?? [];
          if ((itself === undefined && permittedOn(holder, id, can).length === 0) || !(await hasChat(registry, device))) return [];
          return [{ id, handle, addedAt, answersThere: answersThere(await turnDeviceOf(registry, id)), taskId: await deps.chatOf(id) }];
        }),
      );
      return found.flat();
    },
    open: async (id) => await deps.openChat(id),
    handleOf: (id) => registry.get(id)?.handle,
    ended: async (taskId, admissionId) => await ended(taskId, admissionId).catch(failed(taskId)),
  };
}

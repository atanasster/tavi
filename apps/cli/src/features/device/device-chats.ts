import { DEFAULT_WORKSPACE_ID, deviceOfChat, type AsyncPersistenceRepositories, type ReadChain } from "@tavi/contracts";
import { clip, errorMessage } from "@tavi/contracts/util";

import type { ChatDevice, DeviceChats } from "../chats/reach.js";
import { withoutMoodTag, type DeviceCallEnd, type DeviceCalls } from "./calls.js";
import { hasChat, turnDeviceOf } from "./declared.js";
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

export interface DeviceChatsDependencies {
  readonly registry: Pick<DeviceRegistry, "list" | "get" | "manifests">;
  readonly repositories: Pick<AsyncPersistenceRepositories, "people" | "permits" | "tasks">;
  /** The chat a device speaks in now, if it has one. */
  readonly chatOf: (deviceId: string) => Promise<string | undefined>;
  /** The same, begun with no turn in it where it has none. */
  readonly openChat: (deviceId: string) => Promise<string>;
  readonly calls: Pick<DeviceCalls, "say" | "show">;
  /** The line of messages between chats that the turn which `admissionId` belonged to was part of, if any. */
  readonly chatChain: (taskId: string, admissionId: string) => Promise<ReadChain | undefined>;
  readonly log: (message: string, fields: Record<string, unknown>) => void;
}

export function deviceChats(deps: DeviceChatsDependencies): DeviceChats {
  const { registry, repositories, calls } = deps;
  /** One whose approved manifest says that it neither speaks nor shows has no chat to answer in. */
  const answers = async (id: string): Promise<boolean> => hasChat(await turnDeviceOf(registry, id));

  /** Says it there, or shows it, once the room is quiet: nothing waits for that. */
  const tell = async (deviceId: string, workspaceId: string, said: string, key: string): Promise<void> => {
    const device = await turnDeviceOf(registry, deviceId);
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

  return {
    reached: async (task) => {
      if (task.workspaceId !== DEFAULT_WORKSPACE_ID) return [];
      const itself = deviceOfChat(task);
      const devices = registry.list().filter(({ id }) => id !== itself);
      if (devices.length === 0) return [];
      const person = await repositories.people.get(task.workspaceId, task.principalId);
      // The chats of the devices are the main admin's, whose memory they answer with: no other person's words begin a turn there.
      if (!reachesDevices(person) || person?.primary !== true) return [];
      const holder = { kind: "person", id: task.principalId } as const;
      // A device's own chat reaches those it was let write to, which its permits say; a person's, those they may use.
      const held = itself === undefined ? await repositories.permits.list(holder) : [];
      const found = await Promise.all(
        devices.map(async ({ id, handle, addedAt }): Promise<readonly ChatDevice[]> => {
          const can = held.find(({ device }) => device === id)?.can ?? [];
          if ((itself === undefined && permittedOn(holder, id, can).length === 0) || !(await answers(id))) return [];
          return [{ id, handle, addedAt, taskId: await deps.chatOf(id) }];
        }),
      );
      return found.flat();
    },
    open: deps.openChat,
    handleOf: (id) => registry.get(id)?.handle,
    ended: async (taskId, admissionId) => await ended(taskId, admissionId).catch(failed(taskId)),
  };
}

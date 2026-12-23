import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isDeviceChat, type DevicePayload, type PersistencePort } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeFileAtomicAsync } from "@tavi/node-kit";
import { z } from "zod";

import { createDeviceCamera } from "./camera.js";
import { namedDeviceStateFolder, readNamedDevices } from "./named.js";
import type { DeviceAnswer, DeviceCommandDependencies } from "./owner.js";
import { readSwitches, saveSwitches, sensorHubOf, sensorStateOf } from "./sensors.js";

/**
 * The owner's side of a named device (`named.ts`): what it may send, the chat that is its own, and the state no other
 * device shares. It has a voice and nothing else of the owner's: no camera, screen, motors or sensors.
 */

/** A named device the owner serves. It is also what the device's own state is kept under (`sensorStateOf`, `sensorHubOf`). */
export interface ServedDevice {
  readonly id: string;
  readonly dataDirectory: string;
  readonly stateFolder: string;
}

/** What a named device may send, `sensor` for its mute switch alone. */
const NAMED_DEVICE_ACTIONS: readonly DevicePayload["action"][] = [
  "settings",
  "watch",
  "utterance",
  "interrupt",
  "spoken",
  "timing",
  "brief",
  "notice",
  "card",
  "sensor",
];
const isMuteSwitch = (name: string | undefined): boolean => name === "mute.on" || name === "mute.off";

/** Takes up device `id`, muted when it was muted before the owner stopped. */
export function serveNamedDevice(dataDirectory: string, id: string, onUnreadable: (error: unknown) => void): ServedDevice {
  const device: ServedDevice = { id, dataDirectory, stateFolder: namedDeviceStateFolder(dataDirectory, id) };
  makePrivateDirectory(device.stateFolder);
  sensorStateOf(device).muted = readSwitches(device.stateFolder, onUnreadable).muted;
  return device;
}

/** Why the owner does not take `value` from `device`, if it does not: the device is no longer listed, or may not send it. */
export function namedDeviceRefusal(device: ServedDevice, value: DevicePayload): DeviceAnswer | undefined {
  const refused = (code: string, message: string): DeviceAnswer => ({ ok: false, error: { code, message } });
  if (!readNamedDevices(device.dataDirectory).some((one) => one.id === device.id))
    return refused("NOT_AUTHORIZED", `${device.id} is no longer a device of this tavi: add it again with tavi device add`);
  if (value.action === "decide")
    return refused("NOT_AUTHORIZED", "a named device answers what it is asked on its screen (device card): decide the rest in the web UI");
  if (
    !NAMED_DEVICE_ACTIONS.includes(value.action) ||
    (value.action === "sensor" && !isMuteSwitch(value.event ?? value.kind)) ||
    (value.action === "watch" && value.camera === true)
  )
    return refused(
      "UNSUPPORTED",
      `a named device has a voice only: it cannot send device ${value.action}${value.action === "sensor" ? " but for its mute switch" : value.action === "watch" ? " with a camera" : ""}`,
    );
  return undefined;
}

/** What is kept of a device's chat: which one it is, and the name it was last titled with. */
const DeviceChatSchema = z.object({ taskId: z.string().min(1), titled: z.string() });
type DeviceChat = z.infer<typeof DeviceChatSchema>;
const DEVICE_CHAT_FILE = "chat.json";

function readDeviceChat(device: ServedDevice): DeviceChat | undefined {
  try {
    return DeviceChatSchema.parse(JSON.parse(readFileSync(join(device.stateFolder, DEVICE_CHAT_FILE), "utf8")));
  } catch {
    // None yet, or one cut short: the next thing said begins a chat, and it is written again.
    return undefined;
  }
}

/** What finding, titling and keeping a device's chat needs of the owner. */
export interface DeviceChatDependencies {
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get">;
  readonly rename: (input: { readonly taskId: string; readonly title: string }) => Promise<unknown>;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** Titles the chat with the device's name now, and keeps it as the device's. A failure leaves the turn running. */
async function titleDeviceChat(deps: DeviceChatDependencies, device: ServedDevice, taskId: string): Promise<void> {
  try {
    const name = readNamedDevices(device.dataDirectory).find((one) => one.id === device.id)?.name ?? device.id;
    await deps.rename({ taskId, title: name });
    makePrivateDirectory(device.stateFolder);
    await writeFileAtomicAsync(join(device.stateFolder, DEVICE_CHAT_FILE), JSON.stringify({ taskId, titled: name } satisfies DeviceChat), {
      durable: true,
    });
  } catch (error) {
    deps.warn("a device's chat could not be titled and kept as its own", { device: device.id, taskId, reason: errorMessage(error) });
  }
}

/**
 * The chat `device` speaks in, found by its id and never by its title: undefined before the first thing said, and once
 * the person erased or cancelled it. Titled again when the device was renamed; a title the person gave it is left.
 */
export async function deviceChatOf(
  deps: DeviceChatDependencies,
  device: ServedDevice,
  workspaceId: string,
  principalId: string,
): Promise<string | undefined> {
  const kept = readDeviceChat(device);
  const chat = kept === undefined ? undefined : await deps.tasks.get(kept.taskId);
  if (
    kept === undefined ||
    chat === undefined ||
    chat.workspaceId !== workspaceId ||
    chat.principalId !== principalId ||
    chat.status === "cancelled" ||
    !isDeviceChat(chat)
  )
    return undefined;
  const name = readNamedDevices(device.dataDirectory).find((one) => one.id === device.id)?.name;
  if (name !== undefined && name !== kept.titled) await titleDeviceChat(deps, device, kept.taskId);
  return kept.taskId;
}

type StartTurn = DeviceCommandDependencies["startTurn"];
type TurnAnswer = Awaited<ReturnType<StartTurn>>;

/**
 * Starts a turn in the device's chat, which the first one begins. `alone` runs the search and the beginning one at a
 * time, so two things said close together begin one chat; `admit` names the chat a turn goes into, or none for a new one.
 */
export async function startDeviceTurn(
  deps: DeviceChatDependencies,
  device: ServedDevice,
  who: { readonly workspaceId: string; readonly principalId: string },
  admit: (intoChat?: string) => Promise<TurnAnswer>,
  alone: (work: () => Promise<TurnAnswer>) => Promise<TurnAnswer>,
): Promise<TurnAnswer> {
  const chat = await deviceChatOf(deps, device, who.workspaceId, who.principalId);
  if (chat !== undefined) return await admit(chat);
  return await alone(async () => {
    const begun = await deviceChatOf(deps, device, who.workspaceId, who.principalId);
    if (begun !== undefined) return await admit(begun);
    const answer = await admit();
    if (answer.ok) await titleDeviceChat(deps, device, answer.result.taskId);
    return answer;
  });
}

/**
 * What a named device's requests are given, from the main device's `base`: the parts named here and no other, so
 * nothing the owner's own device later gains reaches a named one unasked.
 */
export function namedDeviceDependencies(
  base: DeviceCommandDependencies,
  device: ServedDevice,
  own: Pick<DeviceCommandDependencies, "homeOf" | "startTurn" | "stopTurn" | "watchCamera" | "answerNotice" | "answerCard"> & {
    readonly warn: DeviceChatDependencies["warn"];
  },
): DeviceCommandDependencies {
  return {
    deviceId: device.id,
    workspaceId: base.workspaceId,
    principalId: base.principalId,
    protocolVersion: base.protocolVersion,
    localeOf: base.localeOf,
    turnTakingOf: base.turnTakingOf,
    ...(base.replyWithinMsOf === undefined ? {} : { replyWithinMsOf: base.replyWithinMsOf }),
    zoneOf: base.zoneOf,
    now: base.now,
    monotonicMs: base.monotonicMs,
    sensorRulesOf: base.sensorRulesOf,
    transcripts: base.transcripts,
    followTurn: base.followTurn,
    stopTurnOf: base.stopTurnOf,
    homeBusy: base.homeBusy,
    spokenReplies: base.spokenReplies,
    ...(base.briefs === undefined ? {} : { briefs: base.briefs }),
    markHeard: base.markHeard,
    homeOf: own.homeOf,
    startTurn: own.startTurn,
    stopTurn: own.stopTurn,
    watchCamera: own.watchCamera,
    ...(own.answerNotice === undefined ? {} : { answerNotice: own.answerNotice }),
    ...(own.answerCard === undefined ? {} : { answerCard: own.answerCard }),
    sensors: sensorStateOf(device),
    sensorHub: async () => await sensorHubOf(device),
    saveSwitches: async (switches) => {
      try {
        await saveSwitches(device.stateFolder, switches);
      } catch (error) {
        own.warn("a device's mute switch could not be saved", { device: device.id, reason: errorMessage(error) });
      }
    },
    camera: createDeviceCamera(),
    // The owner's motors, and what it asks when a sensor of its own speaks, are not this device's.
    stopMotion: () => false,
    sensorPromptOf: async () => undefined,
    prefill: async () => false,
    approvalOf: base.approvalOf,
    voiceApprovable: () => false,
    asked: () => false,
    decide: async () => ({ ok: false, error: { code: "NOT_AUTHORIZED", message: "a named device answers with device card" } }),
  };
}

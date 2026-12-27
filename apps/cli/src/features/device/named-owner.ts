import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isDeviceChat, TaviError, type DevicePayload, type DeviceRecord, type PersistencePort, type RunPayload } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeFileAtomicAsync } from "@tavi/node-kit";
import { z } from "zod";

import { reportRefusal } from "./declared.js";
import { namedDeviceStateFolder } from "./named.js";
import type { DeviceAnswer, DeviceCommandDependencies } from "./owner.js";
import type { DeviceRegistry } from "./registry.js";
import { sourceOf } from "./last-heard.js";
import { readSwitches, saveSwitches, sensorHubOf, sensorStateOf } from "./sensors.js";

/**
 * The owner's side of a named device (`named.ts`): what it may send, the chat that is its own, and the state no other
 * device shares. It has a voice, reports what a person approved it to and looks through the cameras they
 * approved, and shows itself on the screens they approved (`declared.ts`); of the owner's own camera, screen, motors and
 * sensors it has nothing.
 */

/** A named device the owner serves. It is also what the device's own state is kept under (`sensorStateOf`, `sensorHubOf`). */
export interface ServedDevice {
  readonly id: string;
  readonly stateFolder: string;
  /** The device as it is now: none once it was taken out, whatever is added under its id later. */
  readonly record: () => DeviceRecord | undefined;
}

/**
 * What a named device may send: of `sensor`, its mute switch and what it was approved to report; of its cameras, a
 * picture it was asked for, which it is only of one it was approved to have; and a screen, the same, and what is touched on it.
 */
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
  "chart",
  "accept",
  "progress",
  "result",
  "catalog",
  "applied",
  "manifest",
  "sensor",
  "frame",
  "display",
  "input",
];

/** Takes up device `id`, muted when it was muted before the owner stopped. */
export function serveNamedDevice(
  registry: Pick<DeviceRegistry, "follow">,
  dataDirectory: string,
  id: string,
  onUnreadable: (error: unknown) => void,
): ServedDevice {
  const device: ServedDevice = { id, stateFolder: namedDeviceStateFolder(dataDirectory, id), record: registry.follow(id) };
  makePrivateDirectory(device.stateFolder);
  sensorStateOf(device).muted = readSwitches(device.stateFolder, onUnreadable).muted;
  return device;
}

const takenOut = (device: ServedDevice) =>
  ({
    ok: false,
    error: { code: "NOT_AUTHORIZED", message: `${device.id} is no longer a device of this tavi: add it again with tavi device add` },
  }) as const;

/** Why the owner does not take `value` from `device`, if it does not: the device is no longer listed, or may not send it. */
export async function namedDeviceRefusal(
  registry: Pick<DeviceRegistry, "manifests">,
  device: ServedDevice,
  value: DevicePayload,
): Promise<DeviceAnswer | undefined> {
  const refused = (code: string, message: string): DeviceAnswer => ({ ok: false, error: { code, message } });
  const record = device.record();
  if (record === undefined) return takenOut(device);
  if (value.action === "sensor") return await reportRefusal(registry, record, value);
  if (value.action === "decide")
    return refused("NOT_AUTHORIZED", "a named device answers what it is asked on its screen (device card): decide the rest in the web UI");
  if (!NAMED_DEVICE_ACTIONS.includes(value.action)) return refused("UNSUPPORTED", `a named device cannot send device ${value.action}`);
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

/** The person's own settings of a chat: whether it uses their memory, the model they chose for it, and its instructions. */
export type CarriedSettings = Pick<RunPayload, "memory" | "model" | "chatInstructions">;

/** What finding, titling and keeping a device's chat needs of the owner. */
export interface DeviceChatDependencies {
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get" | "getAdmission">;
  readonly rename: (input: { readonly taskId: string; readonly title: string }) => Promise<unknown>;
  /** When the chat's last turn was over, once that is long enough ago for the next thing said to begin another (`voice.sessionIdleMs`). */
  readonly quietSince: (taskId: string) => Promise<string | undefined>;
  /** What a chat is set to, for the one that follows it; undefined where that cannot be kept, as when its model is gone. */
  readonly carried: (taskId: string) => Promise<CarriedSettings | undefined>;
  /** The title of a chat left at `since`, which is still called `title`; undefined once the person gave it another. */
  readonly leftTitle: (left: { readonly taskId: string; readonly title: string; readonly since: string }) => Promise<string | undefined>;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** Titles the chat with the device's name now, and keeps it as the device's. A failure leaves the turn running. */
async function titleDeviceChat(deps: DeviceChatDependencies, device: ServedDevice, taskId: string): Promise<void> {
  try {
    const name = device.record()?.name;
    if (name === undefined) return;
    await deps.rename({ taskId, title: name });
    // Taken out meanwhile: what is kept of it is another's, if one is added under its id.
    if (device.record() === undefined) return;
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
  const name = device.record()?.name;
  if (name !== undefined && name !== kept.titled && chat.title === kept.titled) await titleDeviceChat(deps, device, kept.taskId);
  return kept.taskId;
}

/** Dates the chat a device left, so its name alone is the title of the one it speaks in now. A failure leaves both as they are. */
async function dateLeftChat(deps: DeviceChatDependencies, device: ServedDevice, left: DeviceChat, since: string): Promise<void> {
  try {
    const title = await deps.leftTitle({ taskId: left.taskId, title: left.titled, since });
    if (title !== undefined) await deps.rename({ taskId: left.taskId, title });
  } catch (error) {
    deps.warn("the chat a device left could not be dated", { device: device.id, taskId: left.taskId, reason: errorMessage(error) });
  }
}

/**
 * The chat `device` speaks in, for what another chat has to say to it: begun with no turn in it where it has none, and
 * again after a quiet spell, as `startDeviceTurn` does it. One that was set to a model, a memory or instructions of its
 * own goes on, as only a turn carries those over. `alone` as there, so that what is said to it meanwhile begins no second one.
 */
export async function openDeviceChat(
  deps: DeviceChatDependencies,
  device: ServedDevice,
  who: { readonly workspaceId: string; readonly principalId: string },
  begin: () => Promise<string>,
  alone: (work: () => Promise<string>) => Promise<string>,
): Promise<string> {
  return await alone(async () => {
    if (device.record() === undefined) throw new TaviError("NOT_FOUND", `${device.id} is not a device of this home any more`);
    const there = await deviceChatOf(deps, device, who.workspaceId, who.principalId);
    const since = there === undefined ? undefined : await deps.quietSince(there);
    if (there !== undefined && (since === undefined || Object.keys((await deps.carried(there)) ?? { model: undefined }).length > 0))
      return there;
    const left = there === undefined ? undefined : readDeviceChat(device);
    const taskId = await begin();
    await titleDeviceChat(deps, device, taskId);
    if (left !== undefined && since !== undefined) await dateLeftChat(deps, device, left, since);
    return taskId;
  });
}

type StartTurn = DeviceCommandDependencies["startTurn"];
type TurnAnswer = Awaited<ReturnType<StartTurn>>;

/**
 * Starts a turn in the device's chat, which the first one begins, and the first after a quiet spell begins again: what
 * was read hours ago neither lengthens what the model reads now, nor makes it ask before it does things. `alone` runs the search and the beginning one at a
 * time, so two things said close together begin one chat; `start` names the chat a turn goes into, or none for a new
 * one, which begins with what the one it follows is set to.
 */
export async function startDeviceTurn(
  deps: DeviceChatDependencies,
  device: ServedDevice,
  who: { readonly workspaceId: string; readonly principalId: string; readonly operationKey: string },
  start: (intoChat?: string, begin?: CarriedSettings) => Promise<TurnAnswer>,
  alone: (work: () => Promise<TurnAnswer>) => Promise<TurnAnswer>,
): Promise<TurnAnswer> {
  const admit: typeof start = async (intoChat, begin) => (device.record() === undefined ? takenOut(device) : await start(intoChat, begin));
  const current = async () => {
    const taskId = await deviceChatOf(deps, device, who.workspaceId, who.principalId);
    return taskId === undefined ? undefined : { taskId, since: await deps.quietSince(taskId) };
  };
  const chat = await current();
  if (chat !== undefined && chat.since === undefined) return await admit(chat.taskId);
  return await alone(async () => {
    const begun = await current();
    if (begun !== undefined && begun.since === undefined) return await admit(begun.taskId);
    // A retry finds the turn it has, in the chat it was in.
    if (begun !== undefined && (await deps.tasks.getAdmission(begun.taskId, who.operationKey)) !== undefined)
      return await admit(begun.taskId);
    const left = begun === undefined ? undefined : readDeviceChat(device);
    const settings = begun === undefined ? {} : await deps.carried(begun.taskId);
    // A chat put on a local model never goes on, unasked, on the default: that may not be on this computer.
    if (settings === undefined) return await admit(begun?.taskId);
    const answer = await admit(undefined, settings);
    if (!answer.ok || answer.result.taskId === left?.taskId) return answer;
    await titleDeviceChat(deps, device, answer.result.taskId);
    if (left !== undefined && begun?.since !== undefined) await dateLeftChat(deps, device, left, begun.since);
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
  own: Pick<
    DeviceCommandDependencies,
    | "homeOf"
    | "startTurn"
    | "stopTurn"
    | "stopMotion"
    | "stopSpokenMove"
    | "spokenTo"
    | "camera"
    | "watchCamera"
    | "homeSeesFrames"
    | "answerNotice"
    | "answerCard"
    | "chart"
    | "answerCall"
    | "happened"
    | "takeCatalog"
    | "takeSetting"
    | "loudness"
    | "attachDisplay"
    | "screen"
    | "questions"
    | "embody"
    | "playback"
    | "captions"
    | "cards"
    | "heardOnce"
  > & {
    readonly warn: DeviceChatDependencies["warn"];
  },
): DeviceCommandDependencies {
  return {
    deviceId: device.id,
    sourceOf: (part) => sourceOf(device.record()?.handle ?? device.id, part),
    workspaceId: base.workspaceId,
    principalId: base.principalId,
    protocolVersion: base.protocolVersion,
    // Its own, where the household gave it one.
    localeOf: async (workspaceId) => device.record()?.language ?? (await base.localeOf(workspaceId)),
    voice: () => device.record()?.voice ?? undefined,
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
    ...definedOnly({
      stopSpokenMove: own.stopSpokenMove,
      spokenTo: own.spokenTo,
      answerNotice: own.answerNotice,
      answerCard: own.answerCard,
      answerCall: own.answerCall,
      happened: own.happened,
      takeCatalog: own.takeCatalog,
      takeSetting: own.takeSetting,
      chart: own.chart,
      loudness: own.loudness,
      attachDisplay: own.attachDisplay,
      screen: own.screen,
      questions: own.questions,
      embody: own.embody,
      playback: own.playback,
      captions: own.captions,
      cards: own.cards,
      heardOnce: own.heardOnce,
    }),
    sensors: sensorStateOf(device),
    sensorHub: async () => await sensorHubOf(device),
    saveSwitches: async (switches) => {
      try {
        await saveSwitches(device.stateFolder, switches);
      } catch (error) {
        own.warn("a device's mute switch could not be saved", { device: device.id, reason: errorMessage(error) });
      }
    },
    camera: own.camera,
    ...(own.homeSeesFrames === undefined ? {} : { homeSeesFrames: own.homeSeesFrames }),
    // Its own motors: the owner's, and what it asks when a sensor of its own speaks, are not this device's.
    stopMotion: own.stopMotion,
    sensorPromptOf: async () => undefined,
    prefill: async () => false,
    approvalOf: base.approvalOf,
    voiceApprovable: () => false,
    asked: () => false,
    decide: async () => ({ ok: false, error: { code: "NOT_AUTHORIZED", message: "a named device answers with device card" } }),
  };
}

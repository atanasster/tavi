import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isDeviceChat, TaviError, type DevicePayload, type DeviceRecord, type PersistencePort } from "@tavi/contracts";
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
  "switch",
  "seen",
  "arrange",
  "accept",
  "progress",
  "result",
  "catalog",
  "faults",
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
  registry: Pick<DeviceRegistry, "manifests" | "named">,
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

/** Whether `device` ever had a chat that was its own, which may have been erased since. */
export const hadDeviceChat = (device: ServedDevice): boolean => readDeviceChat(device) !== undefined;

/** What finding, titling and keeping a device's chat needs of the owner. */
export interface DeviceChatDependencies {
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get" | "getAdmission">;
  readonly rename: (input: { readonly taskId: string; readonly title: string }) => Promise<unknown>;
  /** The chat's last admission, once it was over long enough ago for the next thing said to begin afresh (`voice.sessionIdleMs`). */
  readonly quietAfter: (taskId: string) => Promise<string | undefined>;
  /** Has the chat, last admitted `after`, go on with nothing before given to the model; the chat itself keeps it all. */
  readonly beginAfresh: (taskId: string, after: string) => Promise<unknown>;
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

/**
 * Has the device's chat begin afresh after a quiet spell: what was read hours ago neither lengthens what the model reads
 * now, nor makes it ask before it does things. It stays the one chat of the device. One that could not goes on as it was.
 */
async function afreshOnceQuiet(deps: DeviceChatDependencies, device: ServedDevice, taskId: string): Promise<void> {
  try {
    const after = await deps.quietAfter(taskId);
    if (after !== undefined) await deps.beginAfresh(taskId, after);
  } catch (error) {
    deps.warn("a device's chat could not begin afresh, and goes on as it was", {
      device: device.id,
      taskId,
      reason: errorMessage(error),
    });
  }
}

/**
 * The chat `device` speaks in, for what another chat has to say to it: begun with no turn in it where it has none, and
 * afresh after a quiet spell, as `startDeviceTurn` does it. `alone` as there, so that what is said to it meanwhile
 * begins no second one.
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
    if (there !== undefined) {
      await afreshOnceQuiet(deps, device, there);
      return there;
    }
    const taskId = await begin();
    await titleDeviceChat(deps, device, taskId);
    return taskId;
  });
}

type StartTurn = DeviceCommandDependencies["startTurn"];
type TurnAnswer = Awaited<ReturnType<StartTurn>>;

/**
 * Starts a turn in the device's one chat, which the first thing said begins, and which begins afresh after a quiet spell
 * (`afreshOnceQuiet`). `alone` runs the search and the beginning one at a time, so two things said close together begin
 * one chat; `start` names the chat a turn goes into, or none for a new one.
 */
export async function startDeviceTurn(
  deps: DeviceChatDependencies,
  device: ServedDevice,
  who: { readonly workspaceId: string; readonly principalId: string; readonly operationKey: string },
  start: (intoChat?: string) => Promise<TurnAnswer>,
  alone: (work: () => Promise<TurnAnswer>) => Promise<TurnAnswer>,
): Promise<TurnAnswer> {
  const admit: typeof start = async (intoChat) => (device.record() === undefined ? takenOut(device) : await start(intoChat));
  /** Into the chat there is; undefined where there is none. */
  const goOn = async (): Promise<TurnAnswer | undefined> => {
    const taskId = await deviceChatOf(deps, device, who.workspaceId, who.principalId);
    if (taskId === undefined) return undefined;
    // A retry is the turn it was, and begins nothing.
    if ((await deps.tasks.getAdmission(taskId, who.operationKey)) === undefined) await afreshOnceQuiet(deps, device, taskId);
    return await admit(taskId);
  };
  return (
    (await goOn()) ??
    (await alone(async () => {
      const begun = await goOn();
      if (begun !== undefined) return begun;
      const answer = await admit();
      if (answer.ok) await titleDeviceChat(deps, device, answer.result.taskId);
      return answer;
    }))
  );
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
    // Whom it answers as (`holder.ts`), in whose language and time zone.
    | "principalId"
    | "localeOf"
    | "zoneOf"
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
    | "switchLight"
    | "seen"
    | "arrange"
    | "pageSaid"
    | "pagesHoldChanged"
    | "thingsTakenChanged"
    | "answerCall"
    | "happened"
    | "takeCatalog"
    | "takeFaults"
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
    | "homeSaid"
  > & {
    readonly warn: DeviceChatDependencies["warn"];
  },
): DeviceCommandDependencies {
  return {
    deviceId: device.id,
    sourceOf: (part) => sourceOf(device.record()?.handle ?? device.id, part),
    workspaceId: base.workspaceId,
    principalId: own.principalId,
    protocolVersion: base.protocolVersion,
    // Its own, where the household gave it one.
    localeOf: async (workspaceId) => device.record()?.language ?? (await own.localeOf(workspaceId)),
    voice: () => device.record()?.voice ?? undefined,
    turnTakingOf: base.turnTakingOf,
    ...(base.replyWithinMsOf === undefined ? {} : { replyWithinMsOf: base.replyWithinMsOf }),
    zoneOf: own.zoneOf,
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
      takeFaults: own.takeFaults,
      takeSetting: own.takeSetting,
      chart: own.chart,
      switchLight: own.switchLight,
      seen: own.seen,
      arrange: own.arrange,
      pageSaid: own.pageSaid,
      pagesHoldChanged: own.pagesHoldChanged,
      thingsTakenChanged: own.thingsTakenChanged,
      loudness: own.loudness,
      attachDisplay: own.attachDisplay,
      screen: own.screen,
      questions: own.questions,
      embody: own.embody,
      playback: own.playback,
      captions: own.captions,
      cards: own.cards,
      heardOnce: own.heardOnce,
      homeSaid: own.homeSaid,
      warn: own.warn,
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

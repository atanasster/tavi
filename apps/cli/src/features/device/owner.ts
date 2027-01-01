import {
  BARGE_IN_RESUME_MAX_MS,
  IPC_NOT_PENDING,
  type ApprovalRecord,
  type DeviceDecideResult,
  type DeviceEffect,
  type DeviceInterruptResult,
  type DevicePartialResult,
  type DeviceWakeResult,
  type DeviceSettingsResult,
  type DeviceSensorStatus,
  type DeviceSpokenResult,
  type DeviceTimingResult,
  type DeviceFrameResult,
  type DeviceQosLevel,
  type DeviceSimulateResult,
  type DeviceBriefResult,
  type DeviceCardAnswer,
  type DeviceNoticeAnswer,
  type HomeChart,
  type DeviceManifestResult,
  type DeviceNoticeResult,
  type DevicePagesResult,
  type DeviceClockResult,
  type DeviceWatchedCamera,
  type DisplayCapabilities,
  type DisplayTrust,
  type DeviceWatchResult,
  DEVICE_MAX_FRAME_BYTES,
  DEFAULT_SENSOR_DECIDE,
  type DeviceSensorResult,
  SENSOR_EVENT_KINDS,
  SENSOR_TURN_KINDS,
  inSensorQuietHours,
  isSensorKind,
  sensorDataProblem,
  isSafetyKind,
  localDateTime,
  type SensorDecideMode,
  type SensorIgnoredReason,
  sensorLimitsOf,
  type SensorQuietHours,
  type SensorTurnName,
  type VoiceTurnTaking,
  type DevicePayload,
  type DeviceUtteranceResult,
  type FirstCall,
  type TranscriptPage,
  type Shown,
  type TranscriptRepositoryPort,
  DEFAULT_VOICE_DIRECTION_MIN_CONFIDENCE,
  newerDeviceFieldMessage,
  newerDeviceFieldOf,
  deviceOperationKey,
  formatVoiceSector,
  type IgnoredSpeech,
  ignoredSpeechOf,
  type RecognitionHints,
  type SpeechSource,
  type VoiceDirectionRules,
  type VoiceSector,
  HEARD_ELSEWHERE,
  HEARD_ELSEWHERE_SINCE,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import type { CoreKey } from "@tavi/contracts/locales/core";
import { coreIn, loadCoreLocales } from "@tavi/contracts/locales/core-server";
import type { EmbodimentEvent } from "./embodiment.js";
import type { PlaybackClock } from "./playback.js";
import { definedOnly, errorMessage } from "@tavi/contracts/util";

import { bargeInRefusal, isBackchannel } from "./barge-in.js";
import type { DisplayCaptions } from "./display-captions.js";
import type { DisplayQuestions } from "./display-tools.js";
import type { DeviceCallAnswer } from "./calls.js";
import type { DisplayCards } from "./display-cards.js";
import type { DisplayInputGate } from "./display-input.js";
import type { DisplaySceneState } from "./display-scene.js";
import { deviceFillers, devicePhrasesIn } from "./fillers.js";
import type { DeviceStagesLine } from "./stages.js";
import { isFrameOf, type CameraFrame, type DeviceCamera } from "./camera.js";
import { CAMERA_LOOK_TOOL_ID } from "./camera-tool.js";
import type { SpokenBriefs } from "./brief.js";
import type { SpokenPosition, SpokenReplies } from "./heard.js";
import { type IgnoredSpeechCounts, sensorEffectOf, sensorOperationKey, type DeviceSwitches, type SensorState } from "./sensors.js";
import type { SensorDecisionLine, SensorOutcome } from "./decisions.js";
import type { SensorDecision, SensorEffect, SensorHub, SensorRule, SensorWeights, WorldSnapshot } from "@tavi/sensors";
import { matchPageCommand, type PageCommand } from "./page-words.js";
import type { PageSaid, PagesOwner } from "./pages.js";
import { answerFastIntent, matchFastIntent, recordFastIntentTurn, type FastIntent } from "./intents.js";
import { matchDeviceCommand, type DeviceCommand } from "./commands.js";
import { type deviceDirectionsLog, roundedAzimuth, sectorToLearn, VOICE_DISMISS_WINDOW_MS } from "./voice-learning.js";
import type { GoalRequest } from "./motion.js";
import type { HappenedThere } from "./rules.js";
import type { Loudness, LoudnessChange } from "./settings.js";
import type { Quick } from "../things/quick.js";

/**
 * A spoken device's `device` command, on the owner: an utterance is a fast
 * intent, answered at once (`intents.ts`), or a turn in the person's Home,
 * spoken back as it streams (`speech-stream.ts`). The device acts as the
 * workspace's owner, in Home only.
 */

/** What a turn's admission answers, as the `run` handler does: its result, or a refusal. */
type DeviceTurnAnswer =
  | {
      readonly ok: true;
      readonly result: { readonly taskId: string; readonly subscriptionId?: string; readonly created: boolean; readonly replay: boolean };
    }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/** The device protocol from which a device is told the voice it was given. */
const NAMED_VOICE_SINCE = 14;

export interface DeviceCommandDependencies {
  /**
   * The named device the request came from (`named-owner.ts`), which speaks in a chat of its own: `homeOf` answers
   * that chat, and what it says is keyed by it. Absent: the owner's own device, in Home.
   */
  readonly deviceId?: string;
  /** Who a reading is from, when `part` of the device took it. Absent: the owner's own device. */
  readonly sourceOf?: (part: string | undefined) => string;
  readonly workspaceId: string;
  /** Of what the devices of the home heard: whether another brought the words `key` first, and this one lets them go. */
  readonly heardOnce?: {
    elsewhere(key: string, text: string): Promise<boolean>;
    /** Whether no other device brings them too, which is waited for a moment where there is another. */
    alone(key: string): Promise<boolean>;
    letGo(key: string): void;
  };
  /** What a plain sentence asks of the home's lights and plugs, done or told with no large model (`things/quick.ts`). */
  readonly homeSaid?: {
    ask(
      said: { readonly text: string; readonly locales: readonly Locale[]; readonly principalId: string; readonly chat: string | undefined },
      alone: () => Promise<boolean>,
    ): Promise<Quick | undefined>;
    /** Says what came of it after the device was answered: a lamp did not do it after all. */
    late(text: string, locale: Locale, key: string): void;
  };
  readonly warn?: (message: string, fields: Readonly<Record<string, unknown>>) => void;
  /** The workspace's owner: who the device speaks for. Undefined when the workspace has none. */
  readonly principalId: string | undefined;
  readonly localeOf: (workspaceId: string) => Promise<Locale>;
  /** The voice a device served by name was given. */
  readonly voice?: () => string | undefined;
  /** The workspace's turn-taking settings (`voiceTurnTakingOf`). */
  readonly turnTakingOf: (workspaceId: string) => Promise<VoiceTurnTaking>;
  /** How long a reply may take to begin on the workspace's local chat model (`DeviceSettingsResult.replyWithinMs`). */
  readonly replyWithinMsOf?: (workspaceId: string) => Promise<number | undefined>;
  /** The model-call scheduler's state, when one runs (`DeviceSettingsResult.scheduler`). */
  readonly schedulerStatus?: () => NonNullable<DeviceSettingsResult["scheduler"]> | undefined;
  /** The motion controller's line, when the owner has one (`DeviceSettingsResult.motion`). */
  readonly motionStatus?: () => NonNullable<DeviceSettingsResult["motion"]>;
  readonly zoneOf: (workspaceId: string) => Promise<string>;
  readonly now: () => Date;
  /** The owner's monotonic clock, in milliseconds (`DeviceTime.monotonicMs`): what sensor debounce and caps are counted on. */
  readonly monotonicMs: () => number;
  /** The workspace's sensor rules: the quiet hours in force (`sensorQuietHoursOf`), and per-kind debounce and caps. */
  readonly sensorRulesOf: (workspaceId: string) => Promise<SensorRules>;
  readonly homeOf: (workspaceId: string, principalId: string) => Promise<string | undefined>;
  readonly transcripts: Pick<TranscriptRepositoryPort, "append"> & {
    readonly page: (taskId: string, options: { readonly limit: number }) => TranscriptPage | Promise<TranscriptPage>;
  };
  /**
   * Admits `prompt` as a turn in Home, its subscription spoken in `locale`; `firstCalls`, run before its first model
   * step (`AdmitInput.firstCalls`): a look the words already asked for. With `chat`, in Home's side chat of that
   * title instead (`sensor.chat`): the one `sensorChatOf` found, else found again or opened from Home.
   */
  readonly startTurn: (input: {
    readonly prompt: string;
    readonly workspaceId: string;
    readonly principalId: string;
    readonly operationKey: string;
    readonly locale: Locale;
    /** The language the device heard the person say it in: the reply follows it (a sensor's turn has none). */
    readonly heardIn?: Locale;
    readonly firstCalls?: readonly FirstCall[];
    readonly chat?: { readonly title: string; readonly taskId?: string };
  }) => Promise<DeviceTurnAnswer>;
  /**
   * The side chat a sensor's turns run in (`sensor.chat`): its title, and its task once it has been opened from the
   * person's Home. Undefined: they run in Home.
   */
  readonly sensorChatOf?: (
    workspaceId: string,
    principalId: string,
  ) => Promise<{ readonly title: string; readonly taskId?: string } | undefined>;
  /**
   * Whether Home's model sees the camera's frames: on a local connection, and one that reads images. Absent: it
   * does not, and a look is the model's own call.
   */
  readonly homeSeesFrames?: (workspaceId: string, principalId: string) => Promise<boolean>;
  /**
   * A retried utterance's turn, which Home already holds under `operationKey`:
   * followed from here on while it is queued or running, with no subscription
   * once it is over. Undefined when Home holds no such turn.
   */
  readonly followTurn: (input: {
    readonly home: string;
    readonly operationKey: string;
    readonly locale: Locale;
  }) => Promise<DeviceTurnAnswer | undefined>;
  /**
   * Stops Home's running turn as a barge-in (`bargeInStop`): a side-effecting
   * tool already running finishes. False when none is running.
   */
  readonly stopTurn: (home: string) => Promise<boolean>;
  /**
   * Tells the device's actuator controller to stop every motor, with no
   * model, tool or approval in the way. False when there is no controller,
   * or none connected (which has then stopped on its own).
   */
  readonly stopMotion: () => boolean;
  /** What happened, for the embodiment arbiter (`embodiment.ts`), which turns it into the agent's cues for its bodies. */
  readonly embody?: (event: EmbodimentEvent) => void;
  /** The screens' captions: the person's words, and what a barge-in leaves of the reply's (`display-captions.ts`). */
  readonly captions?: Pick<DisplayCaptions, "person" | "bargeIn">;
  /**
   * The screen this request came from, when it is one: how far it is trusted, the owner's input gate, the scene it
   * answers, and how to have the sidecar listen (false: no sidecar to tell).
   */
  readonly screen?: {
    readonly id: string;
    readonly trust: DisplayTrust;
    readonly gate: DisplayInputGate;
    readonly scene: () => DisplaySceneState;
    readonly now: () => number;
    readonly listen: (lang: Locale) => boolean;
    /** Ends what the device is saying: a stop on its screen says so, where nothing else tells the device. */
    readonly hush?: () => void;
  };
  /** The question the agent asked on the screens (`display-tools.ts`), answered by a tap or by voice, once. */
  readonly questions?: Pick<DisplayQuestions, "answerCard" | "answerByVoice">;
  /** The screens' marks: a timer the device was told to run (`display-cards.ts`). */
  readonly cards?: Pick<DisplayCards, "timer">;
  /** When each chunk began to sound (`device spoken`'s `started`), and its measured loudness, for the speech track. */
  readonly playback?: Pick<PlaybackClock, "started" | "measured"> & {
    /** Chunk `chunkIndex` of the turn in `taskId` was said to its end (`device spoken`'s `done`). */
    readonly ended?: (taskId: string, chunkIndex: number) => void;
  };
  /** Words were said or typed at the device, before anything is made of them: whoever did is there, and what moves holds still. */
  readonly spokenTo?: () => void;
  /** Stops a spoken move still under way (`motionCommand`), as talking over it does: false when none was. */
  readonly stopSpokenMove?: () => boolean;
  /** Whether Home has a turn running now. */
  readonly homeBusy: (home: string) => boolean;
  /**
   * Stops `home`'s running turn when it is the one `operationKey` admitted, and
   * no other: false when that turn is not the one running (finished, or not yet
   * started), so a person's own turn is never the one stopped.
   */
  readonly stopTurnOf: (home: string, operationKey: string) => Promise<boolean>;
  /** Hears of what a device served by name reported, once it was believed: its rules may wait for it. */
  readonly happened?: (event: HappenedThere) => void;
  /** What the workspace asks Home when `event` happens (`sensor.on*`); undefined: nothing. */
  readonly sensorPromptOf: (workspaceId: string, event: SensorTurnName) => Promise<string | undefined>;
  /** What the device said of each Home reply, and where the person talked over it. */
  readonly spokenReplies: Pick<SpokenReplies, "played" | "cut">;
  /** The short form of the reply a chat's last turn ended with, for a small screen (`brief.ts`). */
  readonly briefs?: Pick<SpokenBriefs, "make" | "stop">;
  /** What came of a notice the watch brought (`device notice`); absent for a device that is sent none. */
  readonly answerNotice?: (noticeId: string, answer: DeviceNoticeAnswer) => Promise<boolean>;
  /** What became of something the watch asked it to do (`device accept`, `device result`); absent for a device that is asked nothing. */
  readonly answerCall?: (answer: DeviceCallAnswer) => boolean;
  /** Keeps what a list of a named device's own holds; false for one that does not follow the last, or is of no board of its. */
  readonly takeCatalog?: (piece: Extract<DevicePayload, { readonly action: "catalog" }>) => boolean;
  /** Takes a piece of a list of a named device's faults; false for one that nobody approved of that board, or that could not be kept. */
  readonly takeFaults?: (piece: Extract<DevicePayload, { readonly action: "faults" }>) => Promise<boolean>;
  /** Keeps what is in force of a setting of a named device's; false for one that nobody approved of that board. */
  readonly takeSetting?: (said: Extract<DevicePayload, { readonly action: "applied" }>) => Promise<boolean>;
  /** Changes how loud a named device is, and answers how loud it is then; undefined where it has no setting for it, and is told to do it itself. */
  readonly loudness?: (change: LoudnessChange) => Promise<Loudness | undefined>;
  /** What the person made of a card the watch brought (`device card`); absent for a device that is sent none. */
  readonly answerCard?: (cardId: string, answer: DeviceCardAnswer) => Promise<boolean>;
  /** The chart of one of the home's readings that a named device's screen shows; absent for a device with no such screen. */
  readonly chart?: (ask: Extract<DevicePayload, { readonly action: "chart" }>) => Promise<HomeChart>;
  /** Switches a light that a named device's screen shows, as the person there wants it: false where it shows no such one. */
  readonly switchLight?: (wanted: Extract<DevicePayload, { readonly action: "switch" }>) => Promise<boolean>;
  /** What is looked at on its pages, and what the person did with these there: false where it has none such. */
  readonly seen?: (seen: Extract<DevicePayload, { readonly action: "seen" }>) => boolean;
  /** And that one has room for another number of things, or that it has pages, or none, from now on. */
  readonly pagesHoldChanged?: () => void;
  /** Or that it has the pages of what the home draws and of its room's lights, or has them no more. */
  readonly thingsTakenChanged?: () => void;
  readonly arrange?: (arrange: Extract<DevicePayload, { readonly action: "arrange" }>) => boolean;
  /** What somebody says of the pages there. */
  readonly pageSaid?: {
    readonly means: (command: PageCommand) => boolean;
    readonly do: (command: PageCommand, operationKey: string) => ReturnType<PagesOwner["said"]>;
    /** What was said is of something else: a turn begins on it. */
    readonly other: () => void;
  };
  /** Marks Home's saved turn that `operationKey` admitted as heard to `chars` (`TranscriptTurn.heard`), once it is saved. */
  readonly markHeard: (home: string, operationKey: string, chars: number) => Promise<void>;
  /**
   * Starts the model reading the prompt a partial transcript would make in `workspaceId`, when the workspace
   * allows it (`voice.speculativePrefill`) and one is not already running: whether it started.
   */
  readonly prefill: (workspaceId: string, text: string) => Promise<boolean>;
  /** The reflexes in force, for the sidecar's own body and a motion controller: `faceVoice` off while muted. */
  readonly reflexesOf?: () => Promise<NonNullable<DeviceSettingsResult["reflexes"]>>;
  /** The person's presence or microphone may have changed: what the heartbeat held for them may be told now. */
  readonly presenceChanged?: () => void;
  /** Tells the motion controller its reflexes again, after the mute switch moved. */
  readonly refreshReflexes?: () => Promise<void>;
  /** Keeps the mute switch and the sensor pause across a restart (`DEVICE_MUTE_FILE`); a failure is only reported. */
  readonly saveSwitches?: (switches: DeviceSwitches) => Promise<void>;
  /** The owner's log of spoken turns' stages (`stages.jsonl`), when it keeps one: fast intents and the device's own timings. */
  readonly logStages?: (line: DeviceStagesLine) => void;
  /**
   * The workspace's rule for where speech comes from (`voice.ignoreDirections`, `voice.ignoreBeams`,
   * `voice.directionMinConfidence`). Absent: every source is acted on.
   */
  readonly voiceDirectionsOf?: (workspaceId: string) => Promise<VoiceDirectionRules>;
  /**
   * The device's recognition hints as compiled now (`createDeviceHints`), with how many were cut for the bounds.
   * Absent: none are sent.
   */
  readonly hintsOf?: () => Promise<RecognitionHints & { readonly cut: number; readonly refused?: number }>;
  /** Speech was not acted on for its direction: a watcher of `device.state` sees the count move. */
  readonly speechIgnored?: () => void;
  /**
   * The owner's log of where requests came from and which the person dismissed (`deviceDirectionsLog`), and what
   * proposes a sector learned from it (`sectorToLearn`) as a memory for the person to approve. Absent: nothing is learned.
   */
  readonly voiceDirections?: Pick<ReturnType<typeof deviceDirectionsLog>, "append" | "read">;
  readonly proposeVoiceSector?: (sector: VoiceSector, dismissals: number) => Promise<void>;
  /** The device's mute switch, and the last turn a sensor started. */
  readonly sensors: SensorState;
  /**
   * Sends a motion command's goal to the controller when the workspace's permission rules allow its tool outright,
   * as they would the same call in a turn: true when it was sent. Absent, or false (a rule that asks or blocks, no
   * controller), the utterance goes to Home. A goal that then ends blocked, at its limit or failed is said in
   * `locale`, on its own; one stopped (by "stop", talking over it, or shutdown) is not.
   */
  readonly motionCommand?: (workspaceId: string, motion: MotionCommand, locale: Locale) => Promise<boolean>;
  /** The owner's log of sensor decisions (`decisions.jsonl`), when it keeps one. */
  readonly logDecision?: (line: SensorDecisionLine) => void;
  /** The decision model's weights with what it learned, at `localHour` (`sensor.learn`); undefined: the prior. */
  readonly learnedWeights?: (localHour: number, options?: { readonly relearn?: boolean }) => Promise<SensorWeights | undefined>;
  /**
   * Forces the board's load the watching sidecar is told (`device simulate`), or with null goes back to the board's
   * own reading. The owner acts on the forced level as on a reading (smaller glances, `closer` refused, the world
   * throttled). Present only on an owner started with `--simulate`, and only on its own endpoint.
   */
  readonly simulateQos?: (level: DeviceQosLevel | null) => Promise<DeviceSimulateResult>;
  /** The board's load in force and whether a test forced it (`DeviceSettingsResult.qos`), when the owner watches it. */
  readonly qosStatus?: () => NonNullable<DeviceSettingsResult["qos"]>;
  /**
   * Steps the owner's clock (`device clock`): sets it to a time, or moves it forward. Present only on an owner started
   * with `--simulate`, and only on its own endpoint.
   */
  readonly stepClock?: (step: {
    readonly setMs?: number;
    readonly advanceMs?: number;
    readonly reset?: true;
  }) => Promise<DeviceClockResult>;
  /**
   * The `device.sock` protocol version this connection agreed (`deviceProtocolVersionOf`): an answer kind, an event or
   * a payload field a later version added is used only with a connection at that version or later.
   */
  readonly protocolVersion: number;
  /** The owner's sensor hub (`@tavi/sensors`), loaded the first time it is asked for. */
  readonly sensorHub: () => Promise<SensorHub>;
  /**
   * Opens this connection's watch subscription (`device watch`): it is told the board's load (`device.qos`), and,
   * when `camera` is true, given its cameras (`cameras`; none named: the one, `DEFAULT_CAMERA_ID`).
   */
  readonly watchCamera: (camera: boolean, cameras?: readonly DeviceWatchedCamera[]) => DeviceWatchResult;
  /**
   * Attaches this connection as a screen (`device display`): a subscription carrying the scene, fitted to
   * `capabilities`. Refused when the owner holds as many screens as it may. Absent: the owner holds no screens. `part` is the
   * board that has it, of a device served by name; `holds`, how many things a page of it has room for, where it has pages.
   */
  readonly attachDisplay?: (
    capabilities: DisplayCapabilities,
    of: { readonly part?: string | undefined; readonly holds?: number | undefined },
  ) => DeviceAnswer | Promise<DeviceAnswer>;
  readonly camera: DeviceCamera;
  /** The approval row `device decide` names, to check it is Home's and pending. */
  readonly approvalOf: (approvalId: string) => Promise<ApprovalRecord | undefined>;
  /** Whether the call may be approved by voice (`isVoiceApprovableCall`). */
  readonly voiceApprovable: (toolId: string, input: unknown) => boolean;
  /** Whether the approval was sent on a device subscription: the button answers no other. */
  readonly asked: (approvalId: string) => boolean;
  /** Decides Home's pending round by one row (`decideRound`): refused unless the row is the round's only call. */
  readonly decide: (input: {
    readonly home: string;
    readonly row: ApprovalRecord;
    readonly approved: boolean;
    readonly decidedBy: string;
  }) => Promise<{ readonly ok: true } | DeviceRefusal>;
}

/** A motion command as the permission rules and the controller see it: the tool a turn would call, and the goal. */
interface MotionCommand {
  readonly toolId: "motion.look_at" | "motion.turn" | "motion.move";
  readonly input: Readonly<Record<string, number>>;
  readonly goal: GoalRequest;
}

/** A workspace's sensor rules, as the owner reads them for an observation. */
interface SensorRules {
  readonly quietHours: SensorQuietHours | undefined;
  /** `sensor.decide`; absent: `DEFAULT_SENSOR_DECIDE`. */
  readonly decide?: SensorDecideMode;
  readonly debounceMs?: Readonly<Record<string, number>>;
  readonly turnsPerHour?: Readonly<Record<string, number>>;
  /** `sensor.learn`: the decision model's prior moved by what it learned of the person's answers; `frozen` stops learning. */
  readonly learn?: "on" | "frozen";
}

type DeviceRefusal = { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export type DeviceAnswer =
  | {
      readonly ok: true;
      readonly result:
        | DeviceUtteranceResult
        | DeviceInterruptResult
        | DeviceDecideResult
        | DeviceSettingsResult
        | DeviceSensorResult
        | DeviceSpokenResult
        | DevicePartialResult
        | DeviceWakeResult
        | DeviceTimingResult
        | DeviceWatchResult
        | DeviceFrameResult
        | DeviceSimulateResult
        | DeviceClockResult
        | DeviceBriefResult
        | HomeChart
        | DeviceNoticeResult
        | DevicePagesResult
        | DeviceManifestResult;
    }
  | DeviceRefusal;

export async function deviceCommand(deps: DeviceCommandDependencies, input: DevicePayload): Promise<DeviceAnswer> {
  const { workspaceId, principalId } = deps;
  if (principalId === undefined) {
    return { ok: false, error: { code: "NOT_CONFIGURED", message: "the workspace has no owner for the device to speak for" } };
  }
  // A field a later device protocol added, from a connection that agreed an older one: a sidecar that mixes versions
  // fails here, in its own tests, not on a board.
  const newer = newerDeviceFieldOf(input, deps.protocolVersion);
  if (newer !== undefined)
    return { ok: false, error: { code: "INVALID_INPUT", message: newerDeviceFieldMessage(newer, deps.protocolVersion) } };
  const locale = await deps.localeOf(workspaceId);
  // The languages this payload may be answered in, loaded first: every one for the settings, whose fillers the
  // device synthesises in each language it may speak; else the workspace's and the one the device heard.
  await loadCoreLocales(
    input.action === "settings" ? SUPPORTED_LOCALES : [locale, ...("lang" in input && input.lang !== undefined ? [input.lang] : [])],
  );
  if (input.action === "settings") {
    if (input.capabilities !== undefined) {
      deps.sensors.capabilities = input.capabilities.kinds;
      deps.sensors.hintsTaken = input.capabilities.hints === true;
      deps.sensors.cardsTaken = input.capabilities.cards === true;
      deps.sensors.homeTaken = input.capabilities.home === true;
      const takesThings = input.capabilities.things === true;
      if (deps.sensors.thingsTaken !== takesThings) {
        deps.sensors.thingsTaken = takesThings;
        deps.thingsTakenChanged?.();
      }
      if (deps.sensors.pagesHold !== input.capabilities.pages) {
        deps.sensors.pagesHold = input.capabilities.pages;
        deps.pagesHoldChanged?.();
      }
    }
    const hints = await deps.hintsOf?.();
    const scheduler = deps.schedulerStatus?.();
    const replyWithinMs = await deps.replyWithinMsOf?.(workspaceId);
    return {
      ok: true,
      result: {
        language: locale,
        ...(deps.protocolVersion < NAMED_VOICE_SINCE ? {} : definedOnly({ voice: deps.voice?.() })),
        ...(await deps.turnTakingOf(workspaceId)),
        phrases: devicePhrasesIn(locale),
        fillers: deviceFillers(),
        resumeWithinMs: BARGE_IN_RESUME_MAX_MS,
        ...(scheduler === undefined ? {} : { scheduler }),
        sensors: await sensorStatus(deps),
        ...(deps.reflexesOf === undefined ? {} : { reflexes: await deps.reflexesOf() }),
        ...(deps.simulateQos === undefined ? {} : { simulated: true }),
        ...(replyWithinMs === undefined ? {} : { replyWithinMs }),
        ...(deps.qosStatus === undefined ? {} : { qos: deps.qosStatus() }),
        ...(deps.motionStatus === undefined ? {} : { motion: deps.motionStatus() }),
        // No hints, none sent: a sidecar takes an answer without them as an empty list.
        ...(hints === undefined || hints.phrases.length === 0 ? {} : { hints: { revision: hints.revision, phrases: hints.phrases } }),
        ...(hints === undefined || hints.cut === 0 ? {} : { hintsCut: hints.cut }),
        ...(hints?.refused === undefined || hints.refused === 0 ? {} : { hintsRefused: hints.refused }),
        ...(deps.sensors.hintsTaken === undefined ? {} : { hintsTaken: deps.sensors.hintsTaken }),
      },
    };
  }
  if (input.action === "spoken") {
    const { taskId, chunkIndex, chars, done } = input;
    const recorded = deps.spokenReplies.played(taskId, { chunkIndex, chars, done });
    // What the device measured of the chunk's loudness: bodies are sent it in place of the one derived from its words.
    if (input.track !== undefined && recorded) deps.playback?.measured(taskId, chunkIndex, input.track);
    // The chunk of the turn being said began to sound: a body moving with the voice is timed from now.
    if (input.started === true && recorded) {
      deps.playback?.started(taskId, chunkIndex, deps.monotonicMs());
      deps.embody?.({ kind: "playbackStarted" });
    }
    if (done && recorded) deps.playback?.ended?.(taskId, chunkIndex);
    return { ok: true, result: { recorded } };
  }
  if (input.action === "brief") {
    // The device's own chat only: another's is nothing it may show, and answers as a reply with nothing to show does.
    const own = await deps.homeOf(workspaceId, principalId);
    return { ok: true, result: own === input.taskId ? ((await deps.briefs?.make(own, { figures: input.figures })) ?? {}) : {} };
  }
  if (input.action === "notice")
    return { ok: true, result: { recorded: (await deps.answerNotice?.(input.noticeId, input.answer)) ?? false } };
  if (input.action === "card") return { ok: true, result: { recorded: (await deps.answerCard?.(input.cardId, input.answer)) ?? false } };
  if (input.action === "accept" || input.action === "progress" || input.action === "result")
    return { ok: true, result: { recorded: deps.answerCall?.(input) ?? false } };
  if (input.action === "chart") return { ok: true, result: (await deps.chart?.(input)) ?? {} };
  if (input.action === "switch") return { ok: true, result: { taken: (await deps.switchLight?.(input)) ?? false } };
  if (input.action === "seen") return { ok: true, result: { taken: deps.seen?.(input) ?? false } };
  if (input.action === "arrange") return { ok: true, result: { taken: deps.arrange?.(input) ?? false } };
  if (input.action === "catalog") return { ok: true, result: { recorded: deps.takeCatalog?.(input) ?? false } };
  if (input.action === "faults") return { ok: true, result: { recorded: (await deps.takeFaults?.(input)) ?? false } };
  if (input.action === "applied") return { ok: true, result: { recorded: (await deps.takeSetting?.(input)) ?? false } };
  if (input.action === "timing") {
    const { action: _action, utteranceId, ...measured } = input;
    // A report that measured nothing writes no line.
    if (Object.values(measured).some((value) => value !== undefined))
      deps.logStages?.({ at: deps.now().toISOString(), key: deviceOperationKey(utteranceId, deps.deviceId), engine: true, ...measured });
    return { ok: true, result: { recorded: deps.logStages !== undefined } };
  }
  if (input.action === "wake") {
    // The wake word: listening at once. Muted, the microphones are off and nothing was heard.
    if (deps.sensors.muted) return { ok: true, result: { listening: false } };
    // Said by the television, as the person marked its direction: the device does not wake.
    if ((await ignoredSpeech(deps, input.source, "wake")) !== undefined)
      return { ok: true, result: { listening: false, ignored: "direction" } };
    deps.embody?.({ kind: "wake" });
    return { ok: true, result: { listening: true } };
  }
  if (input.action === "partial") {
    // Words from a direction the person marked: nothing is made of them, not even that someone speaks.
    if (!deps.sensors.muted && (await ignoredSpeech(deps, input.source, "partial")) !== undefined)
      return { ok: true, result: { backchannel: false, prefilling: false, ignored: "direction" } };
    // Someone is speaking to the device: the world state knows it before their words are final.
    if (!deps.sensors.muted && input.text.trim() !== "") {
      (await deps.sensorHub()).world.note({ kind: "speaking", speaking: true });
      deps.embody?.({ kind: "partial" });
      deps.captions?.person(input.text, input.lang ?? locale, false);
    }
    return { ok: true, result: await partialOnDevice(deps, principalId, locale, input) };
  }
  if (input.action === "interrupt") {
    // The television talking over the device's reply is no barge-in: it goes on.
    if ((await ignoredSpeech(deps, input.source, "interrupt")) !== undefined)
      return { ok: true, result: { interrupted: false, reason: "direction" } };
    // The transcript's own language first, then the workspace's: "mm-hm" is a backchannel whichever was heard.
    const reason = bargeInRefusal(input, input.lang ?? locale) ?? (input.lang === undefined ? undefined : bargeInRefusal(input, locale));
    if (reason !== undefined) return { ok: true, result: { interrupted: false, reason } };
    const home = await deps.homeOf(workspaceId, principalId);
    // Cut before the turn is stopped, so the stopped turn is saved marked where it was cut.
    const heard = input.heard;
    if (home !== undefined) deps.briefs?.stop(home);
    if (home !== undefined)
      await cutReply(deps, home, heard?.taskId === home ? { chunkIndex: heard.chunkIndex, chars: heard.chars } : undefined);
    const turnStopped = home !== undefined && (await deps.stopTurn(home));
    // A spoken move has no turn behind it: talking over it stops it all the same.
    const stopped = turnStopped || (deps.stopSpokenMove?.() ?? false);
    // The person talked over the device: a barge-in when it stopped a turn or a move, else only someone speaking.
    // Muted, nothing.
    if (!deps.sensors.muted) (await deps.sensorHub()).world.note(stopped ? { kind: "bargeIn" } : { kind: "speaking", speaking: true });
    if (stopped) {
      deps.embody?.({ kind: "bargeIn" });
      deps.captions?.bargeIn(heard);
    }
    // A barge-in that stops the turn stops its motion too: a move already running would otherwise finish.
    if (turnStopped) deps.stopMotion();
    if (stopped) await noteDismissal(deps);
    return { ok: true, result: stopped ? { interrupted: true } : { interrupted: false, reason: "idle" } };
  }
  if (input.action === "decide") return await decideOnDevice(deps, principalId, input);
  if (input.action === "display")
    return (
      (await deps.attachDisplay?.(input.capabilities, { part: input.part, holds: input.pages })) ?? {
        ok: false,
        error: { code: "UNSUPPORTED", message: "this owner holds no screen" },
      }
    );
  if (input.action === "input") return await screenInput(deps, principalId, locale, input);
  if (input.action === "sensor") return await sensorOnDevice(deps, principalId, locale, input);
  if (input.action === "report") return await reportedByPerson(deps, input);
  if (input.action === "watch") return { ok: true, result: deps.watchCamera(input.camera !== false, input.cameras) };
  if (input.action === "frame") return frameFromDevice(deps.camera, input);
  if (input.action === "clock") {
    if (deps.stepClock === undefined)
      return { ok: false, error: { code: "NOT_AUTHORIZED", message: "the owner was not started with --simulate (or TAVI_SIMULATE=1)" } };
    const { set, advanceMs, reset } = input;
    const asked = [set, advanceMs, reset].filter((one) => one !== undefined).length;
    if (asked !== 1) return { ok: false, error: { code: "INVALID_INPUT", message: "device clock takes one of set, advanceMs and reset" } };
    if (set !== undefined) return { ok: true, result: await deps.stepClock({ setMs: Date.parse(set) }) };
    if (advanceMs !== undefined) return { ok: true, result: await deps.stepClock({ advanceMs }) };
    return { ok: true, result: await deps.stepClock({ reset: true }) };
  }
  if (input.action === "simulate")
    return deps.simulateQos === undefined
      ? { ok: false, error: { code: "NOT_AUTHORIZED", message: "the owner was not started with --simulate (or TAVI_SIMULATE=1)" } }
      : { ok: true, result: await deps.simulateQos(input.qos) };
  if (input.action === "codes")
    return {
      ok: true,
      result: {
        accepted: deps.camera.deliverCodes(input.captureId, {
          codes: input.codes,
          ...definedOnly({ cameraId: input.cameraId, ageMs: input.ageMs }),
        }),
      },
    };
  // A device served by name is taken at its own endpoint (`takeManifest`): what this one can do is in its settings.
  if (input.action === "manifest")
    return { ok: false, error: { code: "UNSUPPORTED", message: "only a device served by name has a manifest to approve" } };
  // The microphone is off: whatever reached the owner is not heard, not even "stop".
  if (deps.sensors.muted) return { ok: true, result: { kind: "muted" } };
  const operationKey = deviceOperationKey(input.utteranceId, deps.deviceId);
  // Words from a direction the person marked (the television's): nothing matched, started or kept, not even "stop".
  // A retry is answered alike, and counted once.
  const before = deps.sensors.commands.get(operationKey);
  if (before?.ok === true && "kind" in before.result && before.result.kind === "ignored") return before;
  if ((await ignoredSpeech(deps, input.source, "utterance", operationKey)) !== undefined) {
    const ignored: DeviceAnswer = { ok: true, result: { kind: "ignored", reason: "direction" } };
    remember(deps.sensors.commands, operationKey, ignored);
    return ignored;
  }
  const hub = await deps.sensorHub();
  // The person spoke to Tavi, and has finished speaking.
  hub.world.note({ kind: "spoke" });
  // Where they spoke from, when the device says: the agent turns to them, as for `audio.direction`.
  const heardFrom = await facedSource(deps, hub, input.source, input.utteranceId);
  // Heard in a language of its own: intents matched in it first, and answered in the language they matched in.
  const heardIn = input.lang ?? locale;
  // No word in it ("…", "?"): nothing to ask Home, and nothing saved. The device says it did not catch that.
  if (!/[\p{L}\p{N}]/u.test(input.text))
    return {
      ok: true,
      result: { kind: "intent", intent: "didNotCatch", text: devicePhrasesIn(heardIn).didNotCatch, lang: heardIn, effects: [] },
    };
  if (before === undefined) deps.spokenTo?.();
  const fast = matchedIntent(input.text, heardIn, locale);
  // Of the pages on its screen, where it has any: what names a thing that is on none of them is the model's.
  const paged = fast === undefined ? matchedPage(deps, input.text, heardIn, locale) : undefined;
  // Not a fast intent: perhaps a command said another way, read with no model (`commands.ts`).
  const command = fast === undefined && paged?.means !== true ? await matchedCommand(deps, input.text, heardIn, locale) : undefined;
  // A retry after a dropped connection: answered as the first time, and nothing moves again.
  const answered = deps.sensors.commands.get(operationKey);
  if (answered !== undefined) return answered;
  const matched = fast ?? (command?.command.kind === "intent" ? { intent: command.command.intent, locale: command.locale } : undefined);
  // A question waits on the screens (`display.ask`): a choice said, or "cancel", answers it and starts nothing. The
  // turn that asked goes on, and says what comes next; a retry is told the same, and answers nothing twice. Never a
  // stop, which holds still at once whatever the choices read.
  const halts = matched?.intent.kind === "stop" || matched?.intent.kind === "notYou";
  // Another device heard the same words first, and answers them. Only what a microphone heard, which names the
  // language it was heard in; and never a stop, or that it is to hear or sense no more, which each device that hears
  // it obeys. A question that waits here is this device's own: only its answer ends it.
  const obeyed = halts || ["mute", "sensors.pause", "sensors.resume"].includes(command?.command.kind ?? "");
  const elsewhere =
    !obeyed && input.typed !== true && input.lang !== undefined && (await deps.heardOnce?.elsewhere(operationKey, input.text)) === true;
  const answers = !halts && deps.questions?.answerByVoice(input.text) === true;
  if (elsewhere && !answers) {
    deps.embody?.({ kind: "letGo" });
    // A program older than that reason is given no words to say, as when a choice on the screen was answered.
    const ignored: DeviceAnswer = {
      ok: true,
      result:
        deps.protocolVersion >= HEARD_ELSEWHERE_SINCE
          ? { kind: "ignored", reason: HEARD_ELSEWHERE }
          : { kind: "intent", intent: "answer", text: "", lang: heardIn, effects: [] },
    };
    remember(deps.sensors.commands, operationKey, ignored);
    return ignored;
  }
  deps.captions?.person(input.text, heardIn, true);
  if (answers) {
    const done: DeviceAnswer = { ok: true, result: { kind: "intent", intent: "answer", text: "", lang: heardIn, effects: [] } };
    remember(deps.sensors.commands, operationKey, done);
    return done;
  }
  // A turn starts on it, or a fast intent or command answers it at once (said as `spoken` once answered). Not on a
  // stop, which holds still at once, nor on a retry, which was told already.
  if (!halts) {
    deps.embody?.({ kind: "utterance", atMs: deps.monotonicMs() });
    await noteVoiceActed(deps, heardFrom);
  }
  if (paged !== undefined) {
    const said = deps.pageSaid?.do(paged.command, operationKey);
    if (said !== undefined)
      return await answeredAtOnce(
        deps,
        principalId,
        operationKey,
        input.text,
        "page",
        { text: pageWords(said, paged.locale), effects: [] },
        paged.locale,
      );
  }
  if (command !== undefined && command.command.kind !== "intent" && command.command.kind !== "camera.look") {
    const done = await commandOnDevice(deps, principalId, operationKey, input.text, command.command, command.locale);
    if (done !== undefined) return done;
  }
  if (matched === undefined) {
    const looksOnly = command?.command.kind === "camera.look";
    const quick = looksOnly
      ? undefined
      : await onceAtATime(
          deps.sensors,
          operationKey,
          async () => await homeSaidOnDevice(deps, principalId, operationKey, input, [heardIn, locale]),
        );
    if (quick !== undefined && "ok" in quick) return quick;
    deps.pageSaid?.other();
    await yieldSensorTurn(deps);
    // "What do you see?", said and finished: the turn starts with the look, so the model is asked once, with the
    // picture. Only with a camera attached, the mute switch off and Home on a local model that reads images; else
    // the model looks itself, or says it cannot, as before.
    const looks =
      looksOnly && deps.camera.attached && !deps.sensors.muted && (await deps.homeSeesFrames?.(workspaceId, principalId)) === true;
    let answer = await deps.startTurn({
      prompt: input.text,
      workspaceId,
      principalId,
      operationKey,
      locale: heardIn,
      ...(input.lang === undefined ? {} : { heardIn: input.lang }),
      ...(looks
        ? { firstCalls: [{ tool: CAMERA_LOOK_TOOL_ID, input: {} }] }
        : quick === undefined
          ? {}
          : { firstCalls: [quick.firstCall] }),
    });
    // A retry after a dropped connection: Home refuses the key again, and the turn it already holds is followed.
    if (!answer.ok && answer.error.code === "CONFLICT") {
      const home = await deps.homeOf(workspaceId, principalId);
      answer = (home === undefined ? undefined : await deps.followTurn({ home, operationKey, locale: heardIn })) ?? answer;
    }
    // It answers nothing: another device that brings the words does.
    if (!answer.ok) deps.heardOnce?.letGo(operationKey);
    return turnAnswer(answer);
  }
  const { intent } = matched;
  const asked = deps.now();
  const home = await deps.homeOf(workspaceId, principalId);
  // "Stop" stops the motors first, then ends the turn the device is saying: the sidecar flushes its speech. "Not you"
  // does the same, and so does "stop" soon after a request: either dismisses that request, for learning where it came from.
  if (halts) {
    await noteVoiceDismissal(deps);
    await stopAll(deps, home);
  }
  const now = deps.now();
  const plain = answerFastIntent(intent, {
    locale: matched.locale,
    now,
    timeZone: await deps.zoneOf(workspaceId),
    ...(intent.kind === "repeat" && home !== undefined ? definedReply(await lastReply(deps, home)) : {}),
  });
  // One served by name keeps how loud it is as a setting, which is changed for it.
  const loudness = intent.kind === "volume" ? await deps.loudness?.({ step: intent.step }) : undefined;
  const isSet = loudness !== undefined;
  const effects = isSet ? plain.effects.filter(({ kind }) => kind !== "volume") : plain.effects;
  // The figure that the device says is in force, where it said one.
  const answer =
    loudness?.level === undefined
      ? plain
      : { ...plain, text: coreIn(matched.locale)("command.volumeSet", { level: String(loudness.level) }) };
  // Saved in Home's history when there is a Home; before the first turn there is none to save it in.
  if (home !== undefined) {
    await recordFastIntentTurn(deps.transcripts, {
      taskId: home,
      admissionId: operationKey,
      prompt: input.text,
      answer,
      createdAt: now.toISOString(),
    });
  }
  // Timed too, so the device's own timings of it have a line to join.
  deps.logStages?.({
    at: asked.toISOString(),
    key: operationKey,
    intent: true,
    doneMs: deps.now().getTime() - asked.getTime(),
    end: "intent",
  });
  if (!halts) deps.embody?.({ kind: "spoken" });
  // A timer the device now runs, or no longer does: a mark beside the face.
  for (const effect of effects) {
    if (effect.kind === "timer.set") deps.cards?.timer(effect.seconds);
    else if (effect.kind === "timer.cancel") deps.cards?.timer(undefined);
  }
  const done: DeviceAnswer = {
    ok: true,
    result: { kind: "intent", intent: intent.kind, text: answer.text, lang: matched.locale, effects },
  };
  // Said again after a dropped connection, it makes nothing louder a second time.
  if (isSet) remember(deps.sensors.commands, operationKey, done);
  return done;
}

type HomeSaid = DeviceAnswer | { readonly firstCall: FirstCall } | undefined;

/** Does `work` once for `key`: a retry that comes meanwhile is told what the first is, and one after it what was remembered. */
async function onceAtATime({ commands, saying }: SensorState, key: string, work: () => Promise<HomeSaid>): Promise<HomeSaid> {
  const [remembered, running] = [commands.get(key), saying.get(key)];
  if (remembered !== undefined) return remembered;
  if (running !== undefined) return await running;
  const said = work();
  saying.set(key, said);
  try {
    return await said;
  } finally {
    saying.delete(key);
  }
}

/**
 * A plain sentence about the home's lights and plugs: done at once, with a tone and no words, or told in a line. The call a
 * turn begins with, where a person has to be asked first; undefined where it is no such sentence.
 */
async function homeSaidOnDevice(
  deps: DeviceCommandDependencies,
  principalId: string,
  operationKey: string,
  { text, typed, lang }: Extract<DevicePayload, { readonly action: "utterance" }>,
  locales: readonly Locale[],
): Promise<HomeSaid> {
  const { homeSaid } = deps;
  if (homeSaid === undefined) return undefined;
  const chat = await deps.homeOf(deps.workspaceId, principalId);
  // Only what a microphone heard may another have heard.
  const isHeard = typed !== true && lang !== undefined;
  const quick = await homeSaid.ask(
    { text, locales, principalId, chat },
    async () => !isHeard || (await deps.heardOnce?.alone(operationKey)) !== false,
  );
  if (quick === undefined || "firstCall" in quick) return quick;
  const { answer } = quick;
  // Who typed it reads what came of it, and hears nothing.
  const isTone = answer.isDone && typed !== true;
  const said = isTone || !answer.isDone ? answer.text : await answer.line;
  if (isTone)
    void answer.late.then((words) => {
      if (words !== undefined) homeSaid.late(words, answer.locale, `${operationKey}:late`);
    });
  return await answeredAtOnce(
    deps,
    principalId,
    operationKey,
    text,
    "home",
    { text: said, effects: isTone ? [{ kind: "chime", name: "done" }] : [], line: answer.line, shows: answer.shows },
    answer.locale,
  );
}

/** A device command in `first`, else in `then`, and the language it was read in: none while nothing is known of the model. */
async function matchedCommand(
  deps: DeviceCommandDependencies,
  text: string,
  first: Locale,
  then: Locale,
): Promise<{ readonly command: DeviceCommand; readonly locale: Locale } | undefined> {
  const azimuthDeg = (await deps.sensorHub()).world.ambient().azimuthDeg;
  for (const locale of first === then ? [first] : [first, then]) {
    const command = await matchDeviceCommand(text, locale, definedOnly({ azimuthDeg }));
    if (command !== undefined) return { command, locale };
  }
  return undefined;
}

/** A motion command's tool, its input, and what it asks the controller for. */
function motionOf(command: Extract<DeviceCommand, { kind: "look" | "turn" | "move" }>): MotionCommand {
  switch (command.kind) {
    case "look":
      return {
        toolId: "motion.look_at",
        input: { panDeg: command.panDeg, tiltDeg: command.tiltDeg },
        goal: { goal: "look_at", panDeg: command.panDeg, tiltDeg: command.tiltDeg },
      };
    case "turn":
      return { toolId: "motion.turn", input: { degrees: command.degrees }, goal: { goal: "turn", degrees: command.degrees } };
    case "move":
      return { toolId: "motion.move", input: { distanceCm: command.distanceCm }, goal: { goal: "move", distanceCm: command.distanceCm } };
  }
}

/** What a motion command says as it starts. */
function motionWords(command: Extract<DeviceCommand, { kind: "look" | "turn" | "move" }>): CoreKey {
  if (command.kind === "turn") return command.degrees < 0 ? "command.turn.left" : "command.turn.right";
  if (command.kind === "move") return command.distanceCm < 0 ? "command.move.back" : "command.move.forward";
  if (command.toward === "me") return "command.look.me";
  if (command.panDeg !== 0) return command.panDeg < 0 ? "command.look.left" : "command.look.right";
  if (command.tiltDeg !== 0) return command.tiltDeg < 0 ? "command.look.down" : "command.look.up";
  return "command.look.ahead";
}

/**
 * A command read with no model, done as a fast intent is: said, its effects done, and saved in Home's history. A move
 * is sent to the controller only when the workspace's permission rules allow its tool outright (`motionCommand`);
 * anything else — a rule that asks, no controller — answers undefined, and the utterance goes to Home unchanged,
 * which raises the approval as before. No approval is made outside a turn.
 */
async function commandOnDevice(
  deps: DeviceCommandDependencies,
  principalId: string,
  operationKey: string,
  prompt: string,
  command: Exclude<DeviceCommand, { kind: "intent" | "camera.look" }>,
  locale: Locale,
): Promise<DeviceAnswer | undefined> {
  const t = coreIn(locale);
  let answer: { readonly text: string; readonly effects: readonly DeviceEffect[] };
  switch (command.kind) {
    case "volume.set": {
      const loudness = await deps.loudness?.({ level: command.level });
      answer = {
        text: t("command.volumeSet", { level: String(loudness?.level ?? command.level) }),
        effects: loudness === undefined ? [{ kind: "volume.set", level: command.level }] : [],
      };
      break;
    }
    case "mute": {
      // The owner mutes itself as the switch does, so the next utterance is refused whether or not the sidecar acts
      // on the effect and reports `mute.on` (SER8 DEV-3).
      deps.sensors.muted = true;
      deps.embody?.({ kind: "mute", on: true });
      // As the switch does: what a sensor just said is dismissed.
      await noteDismissal(deps);
      await deps.saveSwitches?.({ muted: true, paused: deps.sensors.paused });
      await deps.refreshReflexes?.();
      answer = { text: devicePhrasesIn(locale).muted, effects: [{ kind: "mute", on: true }] };
      break;
    }
    case "unmute":
      // Heard, so the microphone is on: nothing to switch, and nothing is claimed to have changed (a muted device
      // refuses the utterance before it is read).
      answer = { text: t("command.alreadyListening"), effects: [] };
      break;
    case "sensors.pause":
    case "sensors.resume":
      deps.sensors.paused = command.kind === "sensors.pause";
      await deps.saveSwitches?.({ muted: deps.sensors.muted, paused: deps.sensors.paused });
      answer = { text: t(deps.sensors.paused ? "command.sensorsPaused" : "command.sensorsResumed"), effects: [] };
      break;
    case "world.presence":
    case "world.door": {
      // Of a device served by name, whether somebody is there is told to nobody, and would be kept in its chat.
      if (deps.deviceId !== undefined) return undefined;
      // From what the sensors say now; what they do not know is Home's to answer, as before.
      const key = worldAnswer(command.kind, (await deps.sensorHub()).world.snapshot());
      if (key === undefined) return undefined;
      answer = { text: t(key), effects: [] };
      break;
    }
    default: {
      const sent = await deps.motionCommand?.(deps.workspaceId, motionOf(command), locale);
      if (sent !== true) return undefined;
      answer = { text: t(motionWords(command)), effects: [] };
    }
  }
  return await answeredAtOnce(deps, principalId, operationKey, prompt, command.kind, answer, locale);
}

/** What was said of a page, in words. */
function pageWords({ done, page = "" }: PageSaid, locale: Locale): string {
  const t = coreIn(locale);
  switch (done) {
    case "removed":
      return t("page.removed", { page });
    case "back":
      return t("page.back", { page });
    case "stays":
      return t("page.stays", { page });
    case "clock":
      return t("page.clock");
    case "none is up":
      return t("page.noneIsUp");
    case "no room":
      return t("page.noRoom", { page });
    case "called":
      return t("page.called", { page });
    case "no name":
      return t("page.noName");
    case "goes on a new page":
      return t("page.new");
    case "no new page":
      return t("page.noNew");
  }
}

/** Something was done with no model: its answer is saved in Home's history, and a retry is told the same. */
async function answeredAtOnce(
  deps: DeviceCommandDependencies,
  principalId: string,
  operationKey: string,
  prompt: string,
  intent: string,
  /**
   * `line`: what the chat keeps, where that is known only later, or is not what is said. `shows`: what of the home it was
   * about, which is waited for where the line is, after the device was answered, and never before.
   */
  answer: {
    readonly text: string;
    readonly effects: readonly DeviceEffect[];
    readonly line?: Promise<string>;
    readonly shows?: Promise<readonly Shown[]>;
  },
  locale: Locale,
): Promise<DeviceAnswer> {
  const asked = deps.now();
  const home = await deps.homeOf(deps.workspaceId, principalId);
  const createdAt = deps.now().toISOString();
  const keep = async (text: string): Promise<void> => {
    if (home !== undefined)
      await recordFastIntentTurn(deps.transcripts, {
        ...{ taskId: home, admissionId: operationKey, prompt, answer: { text }, createdAt },
        shows: (await answer.shows) ?? [],
      });
  };
  if (answer.line === undefined) await keep(answer.text);
  else
    void answer.line
      .then(keep)
      .catch((error: unknown) => deps.warn?.("what a device was told could not be written to its chat", { reason: errorMessage(error) }));
  deps.logStages?.({
    at: asked.toISOString(),
    key: operationKey,
    intent: true,
    doneMs: deps.now().getTime() - asked.getTime(),
    end: "intent",
  });
  const done: DeviceAnswer = {
    ok: true,
    result: { kind: "intent", intent, text: answer.text, lang: locale, effects: answer.effects },
  };
  remember(deps.sensors.commands, operationKey, done);
  deps.embody?.({ kind: "spoken" });
  return done;
}

/**
 * What "is anyone there?" or "is the door open?" is answered with, from the world state: presence while a sensor
 * says someone is here, and the doors and windows while one reports. Undefined when nothing knows: the question goes to Home.
 */
export function worldAnswer(kind: "world.presence" | "world.door", world: WorldSnapshot): CoreKey | undefined {
  if (kind === "world.presence") {
    // Asked aloud, so someone is at the device: "nobody" would be wrong whatever a sensor says. Away goes to Home.
    if (world.presence.state !== "present") return undefined;
    return world.presence.count !== undefined && world.presence.count > 1 ? "command.world.several" : "command.world.someone";
  }
  if (world.ambient.open.length > 0) return world.ambient.open.length > 1 ? "command.world.openSeveral" : "command.world.open";
  // One of them that is not heard may be open: then that they are closed is not known.
  const isKnown = !world.ambient.unheard.some(({ is }) => is === "contact");
  return isKnown && world.ambient.closed.length > 0 ? "command.world.closed" : undefined;
}

/** What `tavi device status` shows of the sensors: each source's counts, the quiet hours in force, the sidecar's kinds. */
async function sensorStatus(deps: DeviceCommandDependencies): Promise<DeviceSensorStatus> {
  const { quietHours } = await deps.sensorRulesOf(deps.workspaceId);
  const capabilities = deps.sensors.capabilities;
  return {
    sources: (await deps.sensorHub()).ingress.sources(),
    ...(quietHours === undefined ? {} : { quietHours }),
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(deps.sensors.paused ? { paused: true } : {}),
    ...(deps.sensors.muted ? { muted: true } : {}),
    ...(deps.sensors.ignoredSpeech.total === 0 ? {} : { ignoredSpeech: ignoredSpeechStatus(deps.sensors.ignoredSpeech) }),
  };
}

/** The counts of speech not acted on for its direction, as `tavi device status` shows them. */
function ignoredSpeechStatus(counts: IgnoredSpeechCounts): NonNullable<DeviceSensorStatus["ignoredSpeech"]> {
  return {
    total: counts.total,
    sectors: [...counts.sectors.values()].map(({ sector, count }) => ({ ...sector, count })),
    beams: counts.beams,
  };
}

/**
 * Whether speech from `source` is not acted on (`ignoredSpeechOf`): counted, and logged as numbers only, when it is
 * not. An utterance or an interruption is counted, one for each thing said; its wake, which comes before the same
 * words, is logged only (SER8 DEV-14). Partials, many to an utterance, are neither counted nor logged.
 */
async function ignoredSpeech(
  deps: DeviceCommandDependencies,
  source: SpeechSource | undefined,
  speech: "wake" | "utterance" | "interrupt" | "partial",
  key?: string,
): Promise<IgnoredSpeech | undefined> {
  if (source === undefined || deps.voiceDirectionsOf === undefined) return undefined;
  const ignored = ignoredSpeechOf(source, await deps.voiceDirectionsOf(deps.workspaceId));
  if (ignored === undefined || speech === "partial") return ignored;
  if (speech !== "wake") {
    const counts = deps.sensors.ignoredSpeech;
    counts.total += 1;
    if (ignored.by === "beam") counts.beams += 1;
    else {
      const name = formatVoiceSector(ignored.sector);
      const known = counts.sectors.get(name);
      if (known === undefined) counts.sectors.set(name, { sector: ignored.sector, count: 1 });
      else known.count += 1;
    }
  }
  deps.logStages?.({
    at: deps.now().toISOString(),
    ...(key === undefined ? {} : { key }),
    ignored: "direction",
    speech,
    ...(ignored.by === "beam"
      ? { beam: ignored.beam }
      : { azimuthDeg: Math.round(ignored.azimuthDeg / 5) * 5, sector: formatVoiceSector(ignored.sector) }),
  });
  deps.speechIgnored?.();
  return ignored;
}

/**
 * Speech acted on, from a direction the array is sure enough of: the agent turns toward it, and the world knows where
 * the voice came from, as an `audio.direction` observation would tell it.
 */
async function facedSource(
  deps: DeviceCommandDependencies,
  hub: SensorHub,
  source: SpeechSource | undefined,
  utteranceId: string,
): Promise<number | undefined> {
  const azimuthDeg = source?.azimuthDeg;
  if (source === undefined || azimuthDeg === undefined) return undefined;
  const rules = await deps.voiceDirectionsOf?.(deps.workspaceId);
  if (source.confidence !== undefined && source.confidence < (rules?.minConfidence ?? DEFAULT_VOICE_DIRECTION_MIN_CONFIDENCE))
    return undefined;
  const data = { azimuthDeg, ...definedOnly({ elevationDeg: source.elevationDeg }) };
  const accepted = hub.ingress.accept(
    {
      eventId: `source-${utteranceId}`,
      source: "device",
      kind: "audio.direction",
      trust: "device",
      data,
      ...definedOnly({ confidence: source.confidence }),
    },
    deps.now().toISOString(),
  );
  if (accepted.ok) hub.world.observe(accepted.observation);
  deps.embody?.({ kind: "voiceDirection", ...data });
  return azimuthDeg;
}

/** A request acted on from `azimuthDeg`: logged, and kept as the one a "stop" or "not you" soon after dismisses. */
async function noteVoiceActed(deps: DeviceCommandDependencies, azimuthDeg: number | undefined): Promise<void> {
  if (deps.voiceDirections === undefined) return;
  if (azimuthDeg === undefined) {
    deps.sensors.lastVoice = undefined;
    return;
  }
  const rounded = roundedAzimuth(azimuthDeg);
  deps.sensors.lastVoice = { azimuthDeg: rounded, atMs: deps.monotonicMs() };
  await deps.voiceDirections.append({ at: deps.now().toISOString(), azimuthDeg: rounded, outcome: "acted" });
}

/**
 * The person said "stop" or "not you" within `VOICE_DISMISS_WINDOW_MS` of a request acted on from a direction: that
 * request is logged as dismissed, and a sector the dismissals now gather in is proposed (`sectorToLearn`).
 */
async function noteVoiceDismissal(deps: DeviceCommandDependencies): Promise<void> {
  const last = deps.sensors.lastVoice;
  deps.sensors.lastVoice = undefined;
  if (last === undefined || deps.voiceDirections === undefined) return;
  if (deps.monotonicMs() - last.atMs > VOICE_DISMISS_WINDOW_MS) return;
  await deps.voiceDirections.append({ at: deps.now().toISOString(), azimuthDeg: last.azimuthDeg, outcome: "dismissed" });
  const learned = sectorToLearn(await deps.voiceDirections.read(), deps.now().getTime());
  if (learned !== undefined) await deps.proposeVoiceSector?.(learned.sector, learned.dismissals);
}

/** A fast intent in `first`, else in `then`, and the language it matched in. */
function matchedIntent(text: string, first: Locale, then: Locale): { readonly intent: FastIntent; readonly locale: Locale } | undefined {
  for (const locale of first === then ? [first] : [first, then]) {
    const intent = matchFastIntent(text, locale);
    if (intent !== undefined) return { intent, locale };
  }
  return undefined;
}

/** What `text` says of the pages on the device's screen, in `first`, else in `then`; and whether it means something there. */
function matchedPage(
  { pageSaid }: Pick<DeviceCommandDependencies, "pageSaid">,
  text: string,
  first: Locale,
  then: Locale,
): { readonly command: PageCommand; readonly locale: Locale; readonly means: boolean } | undefined {
  if (pageSaid === undefined) return undefined;
  for (const locale of first === then ? [first] : [first, then]) {
    const command = matchPageCommand(text, locale);
    if (command !== undefined) return { command, locale, means: pageSaid.means(command) };
  }
  return undefined;
}

/**
 * Words heard so far of an utterance: whether they are only a backchannel, and on stable ones, a prefill of the
 * prompt they would make. Not for a backchannel or a fast intent, which never reach the model, nor while Home's
 * turn runs: speech over it is an interruption, and the reply the prefill would repeat is not written yet.
 */
async function partialOnDevice(
  deps: DeviceCommandDependencies,
  principalId: string,
  locale: Locale,
  input: Extract<DevicePayload, { action: "partial" }>,
): Promise<DevicePartialResult> {
  const text = input.text.trim();
  const heardIn = input.lang ?? locale;
  const backchannel = isBackchannel(text, heardIn) || (heardIn !== locale && isBackchannel(text, locale));
  if (deps.sensors.muted || !input.stable || text === "" || backchannel || matchedIntent(text, heardIn, locale) !== undefined)
    return { backchannel, prefilling: false };
  if (matchedPage(deps, text, heardIn, locale)?.means === true) return { backchannel, prefilling: false };
  // A command the device may do itself is not read ahead either; "what do you see" is a turn, and is.
  const command = await matchedCommand(deps, text, heardIn, locale);
  if (command !== undefined && command.command.kind !== "camera.look") return { backchannel, prefilling: false };
  const home = await deps.homeOf(deps.workspaceId, principalId);
  if (home !== undefined && deps.homeBusy(home)) return { backchannel, prefilling: false };
  return { backchannel, prefilling: await deps.prefill(deps.workspaceId, text) };
}

/** The longest anything a device served by name reports is held. */
const NAMED_REPORT_HOLDS_MS = 30 * 60_000;

/** How long an observation is true: what it says itself, else as its kind is; from a device served by name, never longer than that. */
function holdsFor({ deviceId }: Pick<DeviceCommandDependencies, "deviceId">, kind: string, ttlMs: number | undefined): number | undefined {
  // Presence has no end of its own: a radar that stopped would leave somebody there for good.
  if (deviceId === undefined || (ttlMs === undefined && !isArrivalOrLeaving(kind))) return ttlMs;
  return Math.min(ttlMs ?? NAMED_REPORT_HOLDS_MS, NAMED_REPORT_HOLDS_MS);
}

/**
 * A sensor observation: one of a kind the owner does not know is counted and
 * dropped (`unknown-kind`, or `bad-data` for data its kind does not carry); the mute switch is noted, and so is a kind that only
 * informs. A kind that answers (`sensorResponseOf`) is put to the hard rules —
 * muted, quiet hours, Home busy (a sensor never talks over a person), too soon
 * or too often — and to the decision model (`decideSensor`, `sensor.decide`): a
 * turn kind (arrived, left, waved) starts the turn the workspace's rule for it
 * asks for, in Home; an alarm or a doorbell answers with an effect and no turn,
 * or is held until the person is free. A retried event follows the turn it
 * started.
 */
async function sensorOnDevice(
  deps: DeviceCommandDependencies,
  principalId: string,
  locale: Locale,
  input: Extract<DevicePayload, { action: "sensor" }>,
): Promise<DeviceAnswer> {
  const { workspaceId, sensors } = deps;
  const hub = await deps.sensorHub();
  const { ingress, world } = hub;
  const source = deps.sourceOf?.(input.source) ?? (input.source === undefined ? "device" : `device:${input.source}`);
  const nowMs = deps.monotonicMs();
  const kind = input.event === undefined ? (input.kind ?? "") : SENSOR_EVENT_KINDS[input.event];
  // Counted, limited (never the mute switch or an alarm), checked against the registry and stamped on arrival.
  const accepted = ingress.accept(
    {
      eventId: input.eventId,
      source,
      kind,
      trust: "device",
      ...definedOnly({ ageMs: input.ageMs, confidence: input.confidence, ttlMs: holdsFor(deps, kind, input.ttlMs), data: input.data }),
    },
    deps.now().toISOString(),
  );
  const { eventId, data, ageMs } = input;
  // What a person had it set off by itself is done beside, with nothing waiting for it. A stop is sent whatever else is so.
  const happened = (stopsOnly: boolean): void => deps.happened?.({ eventId, kind, data, ageMs, stopsOnly });
  if (!accepted.ok) {
    if (accepted.reason === "flooded" && isSensorKind(kind) && sensorDataProblem(kind, data) === undefined) happened(true);
    return ignored(accepted.reason);
  }
  world.observe(accepted.observation);
  happened(sensors.muted || (sensors.paused && kind !== "button.pressed"));
  // Where the voice came from: what the agent attends to.
  const azimuthDeg = input.data?.["azimuthDeg"];
  const elevationDeg = input.data?.["elevationDeg"];
  if (kind === "audio.direction" && typeof azimuthDeg === "number")
    deps.embody?.({ kind: "voiceDirection", azimuthDeg, ...(typeof elevationDeg === "number" ? { elevationDeg } : {}) });
  // Who is here, or a call: what the heartbeat held for the person may be told now.
  if (isArrivalOrLeaving(kind) || kind === "os.mic") deps.presenceChanged?.();
  if (kind === "mute.on" || kind === "mute.off") {
    // Muting the device right after a sensor spoke dismisses what it said.
    if (kind === "mute.on") await noteDismissal(deps);
    sensors.muted = kind === "mute.on";
    deps.embody?.({ kind: "mute", on: sensors.muted });
    await deps.saveSwitches?.({ muted: sensors.muted, paused: sensors.paused });
    // A muted device turns toward no voice.
    await deps.refreshReflexes?.();
    return { ok: true, result: { kind: "noted", muted: sensors.muted } };
  }
  const response = await sensorResponseOf(deps, kind, input.data, locale);
  // A kind that only informs (a direction, a reading) starts nothing, but may free the person for what was held.
  if (response === undefined)
    return (
      (releasesHeld(kind) ? await releaseHeld(deps, hub, nowMs) : undefined) ?? {
        ok: true,
        result: { kind: "noted", muted: sensors.muted },
      }
    );
  // A retry follows the turn the event started, whatever changed since.
  const operationKey = sensorOperationKey(input.eventId);
  const home = await deps.homeOf(workspaceId, principalId);
  // Where a sensor's turns run: Home, or its side chat for them (`sensor.chat`).
  const chat = response.kind === "turn" ? await deps.sensorChatOf?.(workspaceId, principalId) : undefined;
  const turnsIn = chat === undefined ? home : chat.taskId;
  if (response.kind === "turn") {
    const followed = turnsIn === undefined ? undefined : await deps.followTurn({ home: turnsIn, operationKey, locale });
    if (followed !== undefined) return turnAnswer(followed);
  }
  if (response.kind === "none") return ignored(sensors.muted ? "muted" : "no-rule");
  // A retried effect is said again: the device may not have said it the first time.
  const answered = response.kind === "effect" ? sensors.effects.get(input.eventId) : undefined;
  if (answered !== undefined) return { ok: true, result: answered };
  const rules = await deps.sensorRulesOf(workspaceId);
  const zone = await deps.zoneOf(workspaceId);
  const local = localDateTime(deps.now(), zone);
  const rule = sensorRuleOf(deps, hub, {
    kind,
    nowMs,
    rules,
    zone,
    // One voice at a time: a person's turn in Home, or the side chat's own last one, holds the next.
    busy: response.kind === "turn" && [home, turnsIn].some((chat) => chat !== undefined && deps.homeBusy(chat)),
  });
  const weights = await learnedWeightsOf(deps, rules, local.hour);
  const decision = hub.decide(
    {
      kind,
      presence: world.presence(),
      attention: world.attention(),
      localHour: local.hour,
      nowMs,
      ...definedOnly({
        confidence: input.confidence,
        rule,
        lastDismissedMs: hub.limiter.lastDismissedMs(kind),
        acceptRate: hub.limiter.acceptRate(kind, nowMs),
      }),
    },
    weights,
  );
  const mode = rules.decide ?? DEFAULT_SENSOR_DECIDE;
  const at = deps.now().toISOString();
  // Now and then a decision only a learned shift stopped is acted on, so the lesson can still hear an answer.
  const explored =
    mode === "on" && rules.learn !== undefined && weights !== undefined
      ? (await import("@tavi/sensors")).explores(kind, decision.features, decision.rule, weights, at)
      : undefined;
  const log = (outcome: SensorOutcome): void =>
    logDecision(deps, {
      at,
      local: clockOf(local),
      kind,
      source,
      mode,
      p: decision.p,
      action: decision.action,
      ...definedOnly({ rule: decision.rule, explored: explored === undefined ? undefined : (true as const) }),
      outcome,
      features: decision.features,
    });
  if (rule !== undefined) {
    log("ignored");
    if (rule === "quiet-hours") ingress.count(source, "quiet");
    else if (rule === "debounced" || rule === "rate-limited") ingress.count(source, rule === "debounced" ? "debounced" : "rateLimited");
    return ignored(rule);
  }
  // `off` and `shadow` act on the rules alone; `on` on the model.
  const action = mode === "on" ? (explored ?? decision.action) : "react";
  if (action === "ignore") {
    log("ignored");
    ingress.count(source, "notWanted");
    return (releasesHeld(kind) ? await releaseHeld(deps, hub, nowMs) : undefined) ?? ignored("not-wanted");
  }
  if (action === "defer") {
    // Only an effect is held: a turn kind is acted on or dropped.
    if (response.kind !== "effect") {
      log("ignored");
      ingress.count(source, "notWanted");
      return ignored("not-wanted");
    }
    log("held");
    hub.held.hold(
      kind,
      { source, effect: response.effect, ...definedOnly({ confidence: input.confidence }) },
      nowMs + (decision.holdMs ?? 0),
    );
    return ignored("deferred");
  }
  if (response.kind === "effect") {
    log("effect");
    hub.limiter.started(kind, nowMs);
    ingress.count(source, "started");
    remember(sensors.effects, input.eventId, response.effect);
    return { ok: true, result: response.effect };
  }
  // More than one person there: the turn asks for nothing personal.
  const crowd = (world.presence().count ?? 0) > 1 ? ` ${coreIn(locale)("sensor.crowd")}` : "";
  const prompt = `${coreIn(locale)(`sensor.${response.event}`)}${crowd} ${response.instruction}`;
  const answer = await deps.startTurn({
    prompt,
    workspaceId,
    principalId,
    operationKey,
    locale,
    ...(chat === undefined ? {} : { chat }),
  });
  // Counted once it started: a turn Home refused leaves the next event free to try.
  log(answer.ok ? "started" : "refused");
  if (answer.ok) {
    hub.limiter.started(kind, nowMs);
    ingress.count(source, "started");
    sensors.lastTurn = { home: answer.result.taskId, operationKey };
  }
  return turnAnswer(answer);
}

const ignored = (reason: SensorIgnoredReason): DeviceAnswer => ({ ok: true, result: { kind: "ignored", reason } });

/**
 * `tavi sensor report`: the person's own automation says something of them (a Focus on, a call, a meeting). Taken as
 * this computer's (`local-os`) through the same ingress as any observation, noted in the world state, and starting
 * nothing; the heartbeat hears that who is free may have changed. The mute switch does not hide it: it is not heard.
 */
/**
 * How long a person's report holds unless they report it off: a Shortcut runs once when a Focus starts, so a report
 * holds through a long one, and one never turned off is over by the next day.
 */
const REPORT_TTL_MS = 12 * 3_600_000;

async function reportedByPerson(
  deps: DeviceCommandDependencies,
  input: Extract<DevicePayload, { action: "report" }>,
): Promise<DeviceAnswer> {
  const hub = await deps.sensorHub();
  const accepted = hub.ingress.accept(
    {
      eventId: input.eventId,
      source: "report",
      kind: input.kind,
      trust: "local-os",
      ttlMs: REPORT_TTL_MS,
      ...definedOnly({ data: input.data }),
    },
    deps.now().toISOString(),
  );
  if (!accepted.ok) return ignored(accepted.reason);
  hub.world.observe(accepted.observation);
  deps.presenceChanged?.();
  return { ok: true, result: { kind: "noted", muted: deps.sensors.muted } };
}

/** `HH:MM` of a local time. */
const clockOf = (local: { readonly hour: number; readonly minute: number }): string =>
  `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`;

/**
 * What an observation of `kind` would do: a turn kind, the turn the workspace's rule asks for (`none` when it has
 * none); an alarm or a doorbell, its effect (`sensorEffectOf`); undefined for a kind that only informs.
 */
async function sensorResponseOf(
  deps: DeviceCommandDependencies,
  kind: string,
  data: Readonly<Record<string, unknown>> | undefined,
  locale: Locale,
): Promise<
  | { readonly kind: "turn"; readonly event: SensorTurnName; readonly instruction: string }
  | { readonly kind: "effect"; readonly effect: SensorEffect }
  | { readonly kind: "none" }
  | undefined
> {
  if (Object.hasOwn(SENSOR_TURN_KINDS, kind)) {
    const event = SENSOR_TURN_KINDS[kind as keyof typeof SENSOR_TURN_KINDS];
    const instruction = await deps.sensorPromptOf(deps.workspaceId, event);
    return instruction === undefined ? { kind: "none" } : { kind: "turn", event, instruction };
  }
  const effect = sensorEffectOf(kind, data, locale);
  return effect === undefined ? undefined : { kind: "effect", effect };
}

/**
 * The first hard rule that keeps `kind` from acting now (`hardRuleOf`); undefined when none does. Quiet hours are
 * read on the workspace's wall clock.
 */
function sensorRuleOf(
  deps: DeviceCommandDependencies,
  hub: SensorHub,
  input: { readonly kind: string; readonly nowMs: number; readonly rules: SensorRules; readonly zone: string; readonly busy: boolean },
): SensorRule | undefined {
  const { kind, nowMs, rules } = input;
  return hub.ruleOf({
    kind,
    nowMs,
    muted: deps.sensors.muted,
    paused: deps.sensors.paused,
    quiet: inSensorQuietHours(rules.quietHours, deps.now(), input.zone),
    busy: input.busy,
    limits: sensorLimitsOf(kind, rules.debounceMs, rules.turnsPerHour),
  });
}

/** Whether an observation of `kind` (presence, attention, the computer's state) may free what was held. */
function releasesHeld(kind: string): boolean {
  return isArrivalOrLeaving(kind) || RELEASED_BY.some((prefix) => kind.startsWith(prefix));
}

/**
 * Presence or attention changed: the first held item the model would now act on, said, when the model decides
 * (`sensor.decide` `on`) and the rules let it; undefined when none.
 */
async function releaseHeld(deps: DeviceCommandDependencies, hub: SensorHub, nowMs: number): Promise<DeviceAnswer | undefined> {
  if (hub.held.size === 0) return undefined;
  const rules = await deps.sensorRulesOf(deps.workspaceId);
  if ((rules.decide ?? DEFAULT_SENSOR_DECIDE) !== "on") return undefined;
  const zone = await deps.zoneOf(deps.workspaceId);
  const local = localDateTime(deps.now(), zone);
  // The rules again, as for a new observation, then the model.
  let decision: SensorDecision | undefined;
  const weights = await learnedWeightsOf(deps, rules, local.hour);
  const released = hub.held.release(nowMs, (held) => {
    if (sensorRuleOf(deps, hub, { kind: held.kind, nowMs, rules, zone, busy: false }) !== undefined) return false;
    const now = hub.decide(
      {
        kind: held.kind,
        presence: hub.world.presence(),
        attention: hub.world.attention(),
        localHour: local.hour,
        nowMs,
        ...definedOnly({
          confidence: held.item.confidence,
          lastDismissedMs: hub.limiter.lastDismissedMs(held.kind),
          acceptRate: hub.limiter.acceptRate(held.kind, nowMs),
        }),
      },
      weights,
    );
    if (now.action !== "react") return false;
    decision = now;
    return true;
  });
  if (released === undefined || decision === undefined) return undefined;
  logDecision(deps, {
    at: deps.now().toISOString(),
    local: clockOf(local),
    kind: released.kind,
    source: released.item.source,
    mode: "on",
    p: decision.p,
    action: "react",
    outcome: "released",
    features: decision.features,
  });
  hub.limiter.started(released.kind, nowMs);
  hub.ingress.count(released.item.source, "started");
  return { ok: true, result: released.item.effect };
}

/**
 * Logs a decision; one that acted is kept as the last, which the person may yet dismiss (`noteDismissal`). An alarm
 * is never dismissed, so it is not kept, and silencing one dismisses nothing.
 */
function logDecision(deps: DeviceCommandDependencies, line: SensorDecisionLine): void {
  if (ACTED_OUTCOMES.has(line.outcome) && !isSafetyKind(line.kind)) deps.sensors.lastActed = line;
  deps.logDecision?.(line);
}

/** How often the owner scores its held notices again, for a change no observation from the sidecar brings. */
export const HELD_RESCORE_MS = 15_000;

/**
 * Scores the held notices again outside any request from the sidecar: what changed is the owner's own (the person
 * stopped speaking) or came from elsewhere (a report, a probe, a home system). The released notice's effect, for the
 * owner to send the sidecar (`device.effect`); undefined when nothing is held or nothing may be said yet.
 */
export async function rescoreHeld(deps: DeviceCommandDependencies): Promise<Extract<DeviceSensorResult, { kind: "effect" }> | undefined> {
  const hub = await deps.sensorHub();
  if (hub.held.size === 0 || deps.sensors.muted || deps.sensors.paused) return undefined;
  const answer = await releaseHeld(deps, hub, deps.monotonicMs());
  const result = answer?.ok === true ? (answer.result as DeviceSensorResult) : undefined;
  return result?.kind === "effect" ? result : undefined;
}

const ACTED_OUTCOMES: ReadonlySet<SensorOutcome> = new Set(["started", "effect", "released"]);

/**
 * The person stopped, talked over or muted the device: when a sensor's turn or effect started within
 * `DISMISS_WINDOW_MS` before, that kind backs off (its debounce doubles) and the dismissal is logged, for learning.
 */
async function noteDismissal(deps: DeviceCommandDependencies): Promise<void> {
  const acted = deps.sensors.lastActed;
  if (acted === undefined) return;
  deps.sensors.lastActed = undefined;
  const kind = (await deps.sensorHub()).limiter.dismissed(deps.monotonicMs());
  if (kind === undefined) return;
  const local = localDateTime(deps.now(), await deps.zoneOf(deps.workspaceId));
  deps.logDecision?.({ ...acted, kind, at: deps.now().toISOString(), local: clockOf(local), outcome: "dismissed" });
}

/** The decision model's weights with what it learned for this hour (`sensor.learn` on); undefined: the prior. */
async function learnedWeightsOf(
  deps: DeviceCommandDependencies,
  rules: SensorRules,
  localHour: number,
): Promise<SensorWeights | undefined> {
  return rules.learn === undefined ? undefined : await deps.learnedWeights?.(localHour, { relearn: rules.learn === "on" });
}

/** How many effects' and commands' answers are kept for a retry. */
const ANSWERS_KEPT = 32;

/** Keeps an answer under its key, so a retry is answered alike; the oldest go first. */
function remember<Value>(answers: Map<string, Value>, key: string, value: Value): void {
  answers.set(key, value);
  for (const oldest of answers.keys()) {
    if (answers.size <= ANSWERS_KEPT) break;
    answers.delete(oldest);
  }
}

/** The kinds whose observation may mean the person is free now: who is there, and what they attend to. */
const RELEASED_BY = ["attention.", "os."] as const;

/**
 * Someone arrived or left: what frees a held item and tells the heartbeat who is here. A radar's running count of
 * targets (`presence.targets`) does neither; it reports many times a second.
 */
const isArrivalOrLeaving = (kind: string): boolean => kind === "presence.entered" || kind === "presence.left";

/**
 * A person spoke: the turn a sensor started, if it is still running, gives way
 * to them, stopped as a barge-in. A sensor never makes a person wait. One is
 * admitted only while Home is idle, so it runs at once rather than waiting.
 */
async function yieldSensorTurn(deps: DeviceCommandDependencies): Promise<void> {
  const turn = deps.sensors.lastTurn;
  deps.sensors.lastTurn = undefined;
  if (turn !== undefined) await deps.stopTurnOf(turn.home, turn.operationKey);
}

/**
 * The person talked over Home's reply at `at` (else where the device last said it stood): what they did not hear
 * leaves the model's context at the next admission, and the saved turn is marked where it was cut.
 */
async function cutReply(deps: DeviceCommandDependencies, home: string, at: SpokenPosition | undefined): Promise<void> {
  const cut = deps.spokenReplies.cut(home, at);
  if (cut !== undefined) await deps.markHeard(home, cut.operationKey, cut.chars);
}

function turnAnswer(answer: DeviceTurnAnswer): DeviceAnswer {
  if (!answer.ok) return answer;
  const { taskId, subscriptionId, created, replay } = answer.result;
  return { ok: true, result: { kind: "turn", taskId, ...(subscriptionId === undefined ? {} : { subscriptionId }), created, replay } };
}

/** A frame the sidecar took: handed to the `camera.look` waiting on it, when it is the image it says it is. */
function frameFromDevice(camera: DeviceCamera, input: Extract<DevicePayload, { action: "frame" }>): DeviceAnswer {
  const data = new Uint8Array(Buffer.from(input.data, "base64"));
  // Each refusal says its own reason: a wrong image is not refused for its size (SER8 DEV-18).
  if (data.length === 0 || data.length > DEVICE_MAX_FRAME_BYTES)
    return {
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: `a frame is 1 to ${String(DEVICE_MAX_FRAME_BYTES)} bytes; this one is ${String(data.length)}`,
      },
    };
  if (!isFrameOf(input.mediaType, data))
    return { ok: false, error: { code: "INVALID_INPUT", message: `the frame's data is not the ${input.mediaType} its mediaType says` } };
  const frame: CameraFrame = {
    mediaType: input.mediaType,
    data,
    ...definedOnly({ cameraId: input.cameraId, width: input.width, height: input.height, ageMs: input.ageMs }),
  };
  return { ok: true, result: { accepted: camera.deliver(input.captureId, frame) } };
}

const definedReply = (reply: string | undefined): { lastReply?: string } => (reply === undefined ? {} : { lastReply: reply });

/**
 * What Home said last: the newest saved turn's final text, a model's or an intent's; of a spoken reply the person
 * talked over, only what they heard of it (`TranscriptTurn.heard`).
 */
async function lastReply(deps: DeviceCommandDependencies, home: string): Promise<string | undefined> {
  const page = await deps.transcripts.page(home, { limit: 1 });
  const turn = page.entries.at(-1)?.turn;
  const text =
    turn?.heard === undefined
      ? turn?.outcome.finalText
      : turn.items
          .flatMap((item) => (item.kind === "text" ? [item.text] : []))
          .join("")
          .slice(0, turn.heard.chars);
  return text === undefined || text.trim() === "" ? undefined : text.trim();
}

/** "Stop": the motors first, then the turn the device is saying, as the spoken intent and a screen's stop both do. */
async function stopAll(deps: DeviceCommandDependencies, home: string | undefined): Promise<void> {
  deps.embody?.({ kind: "stop" });
  deps.stopMotion();
  await noteDismissal(deps);
  if (home !== undefined) {
    await cutReply(deps, home, undefined);
    await deps.stopTurn(home);
  }
  // A sensor's turn in its own side chat (`sensor.chat`) is the device's voice too.
  const sensor = deps.sensors.lastTurn?.home;
  if (sensor !== undefined && sensor !== home) {
    await cutReply(deps, sensor, undefined);
    await deps.stopTurn(sensor);
  }
}

/**
 * A person's touch on a screen, through the owner's one gate (`display-input.ts`): an approval answered reaches
 * `decideOnDevice` as a touch, a stop does what "stop" does, and a wake has the sidecar listen.
 */
async function screenInput(
  deps: DeviceCommandDependencies,
  principalId: string,
  locale: Locale,
  input: Extract<DevicePayload, { action: "input" }>,
): Promise<DeviceAnswer> {
  const screen = deps.screen;
  if (screen === undefined) return { ok: false, error: { code: "UNSUPPORTED", message: "this owner takes no input from a screen" } };
  const result = await screen.gate(screen, input.input, {
    scene: screen.scene,
    now: screen.now,
    asked: deps.asked,
    decide: async (approvalId, approved) =>
      (await decideOnDevice(deps, principalId, { action: "decide", approvalId, approved, by: "touch" })).ok,
    stop: async () => {
      screen.hush?.();
      await stopAll(deps, await deps.homeOf(deps.workspaceId, principalId));
    },
    ...(deps.questions === undefined ? {} : { answerCard: deps.questions.answerCard }),
    wake: () => {
      // As the wake word: muted, the microphones are off and nothing is heard.
      if (deps.sensors.muted || !screen.listen(locale)) return false;
      deps.embody?.({ kind: "wake" });
      return true;
    },
  });
  return { ok: true, result };
}

/**
 * `device decide`: an approval Home's turn waits on, answered on the device.
 * Only one the device was asked, only Home's, only while pending, and a
 * spoken "yes" only for a call that may be approved by voice; a "no" is always
 * taken. It answers the row it names, which must be its round's only call: a
 * round of several is decided on the web UI, where each call is shown.
 */
async function decideOnDevice(
  deps: DeviceCommandDependencies,
  principalId: string,
  input: Extract<DevicePayload, { action: "decide" }>,
): Promise<DeviceAnswer> {
  const home = await deps.homeOf(deps.workspaceId, principalId);
  const row = deps.asked(input.approvalId) ? await deps.approvalOf(input.approvalId) : undefined;
  if (home === undefined || row === undefined || row.taskId !== home || row.state !== "pending") {
    return {
      ok: false,
      error: { code: IPC_NOT_PENDING, message: `approval ${input.approvalId} is not one the device was asked, waiting in Home` },
    };
  }
  if (input.approved && input.by === "voice" && !deps.voiceApprovable(row.toolId, row.inputs)) {
    return {
      ok: false,
      error: {
        code: "NOT_AUTHORIZED",
        message: `this ${row.toolId} call is approved with the device's confirm button or on its screen, not by voice`,
      },
    };
  }
  const decided = await deps.decide({ home, row, approved: input.approved, decidedBy: `device:${input.by}` });
  return decided.ok ? { ok: true, result: { decided: true, approved: input.approved } } : decided;
}

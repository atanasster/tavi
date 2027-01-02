import { randomUUID } from "node:crypto";

import { emitJson } from "../cli/output.js";
import { snapshotPluginState } from "../features/inspect/snapshot.js";
import {
  routerCommand,
  routerProviderCandidate,
  routerProviderPricing,
  routerProviderState,
  runningProviderReadiness,
} from "../features/router/owner.js";
import type {
  AppsCatalogAnswer,
  ConnectableApp,
  ResetInstanceResult,
  ModEnvelope,
  PluginCommandsAnswer,
  RecognitionHints,
  SandboxStatus,
  DeviceRecord,
  DeviceSettingsResult,
} from "@tavi/contracts";
import {
  BOARD_SENSOR_SOURCE,
  deviceOfSensor,
  DEVICE_SCREEN_ACTIONS,
  MOD_COMMAND_TEXT_MAX_CHARS,
  maskPluginText,
  TRUSTED_PUBLIC,
} from "@tavi/contracts";
import { channelsCommand, newlySpokenFor } from "../features/channels/owner.js";
import { channelWords, workspaceLocaleOf } from "../features/channels/channel-words.js";
import { BROWSER_ENGINE_PLUGIN_ID, builtinInstalled, builtinViewIn } from "../features/plugins/catalog.js";
import { browserNotInstalled } from "../features/browser/lazy.js";
import { commandsIn } from "../features/plugins/command-words.js";
import { canvasPluginLocale, localizedChannelDescriptors, pluginSnapshots } from "../features/plugins/localized.js";
import { runtimeLifecycleReport, startLifecycleSync, syncRuntimeModelLifecycle } from "../features/models/lifecycle-sync.js";
import { previewReplace, replaceModel } from "../features/models/replace.js";
import { takeOverFormerMarks, uiPreferencesCommand } from "../features/ui/preferences.js";
import type { CatalogueAsker } from "../features/catalogue/command.js";
import type { Door } from "../features/door/owner.js";
import { accountHolders, accountsAreOn, mayAdminister } from "../features/hub/mode.js";
import { takersOf } from "../features/hub/takers.js";
import type { UnitJoiner } from "../features/join/owner.js";
import type { Accounts } from "../features/people/accounts.js";
import { actingAs, actorOf, deciderOf, hostCaller, isPage, operatorActor, type Caller } from "../features/people/caller.js";
import { connectionOf, holderOf } from "../features/people/connection.js";
import { refusedLevel } from "../features/people/levels.js";
import { permissionsCommand } from "../features/permissions/owner.js";
import { namedTools } from "../features/apps/named-tools.js";
import { credentialUses, type CredentialUsers } from "../features/credentials/uses.js";
import { PRICE_TOOL_ID } from "../features/prices/tools.js";
import { WEATHER_TOOL_ID } from "../features/weather/tools.js";
import { browserLiveCommand } from "../features/browser/live-owner.js";
import { readAgentTree, workerActivity } from "../features/agents/tree.js";
import { artifactsReadCommand, browserCommand, type BrowserDependencies } from "../features/browser/owner.js";
import { SITE_NOTES_DIRECTORY } from "../features/browser/site-notes.js";
import { chatContextCommand } from "../features/tasks/history-owner.js";
import { deleteChatCommand } from "../features/tasks/delete-owner.js";
import { deleteChatFolders } from "../features/folders/delete.js";
import { FolderPicks, browseCommand, folderCommand } from "../features/folders/owner.js";
import { AttachmentUploads, artifactsUploadCommand } from "../features/artifacts/upload-owner.js";
import { createDoorSecretStore, plainCredentialStoreWarning, type WritableCredentialStore } from "../features/credentials/store.js";
import { weakerSandboxServersOf } from "../features/mcp/sandbox-nudge.js";
import { SkillService, measureFolder, SERVE_SESSION_PREFIX, type OwnershipProof } from "@tavi/runtime";
import { centerCommand } from "./center.js";
import { createHealthWatch, DEVICE_HEALTH_SAMPLE_INTERVAL_MS, type HealthWatch } from "../features/doctor/health.js";
import { startServiceOutputTrim } from "./service-output.js";
import { memoryCommand, workspaceZoneOf } from "../features/memory/owner.js";
import { servePipeWarning, windowsLogonFacts } from "../cli/windows-logon.js";
import {
  approvedOf,
  cameraInForce,
  changedReadingsOf,
  changedStatesOf,
  changedToolsOf,
  screenInForce,
  speaksInForce,
} from "../features/device/declared.js";
import { deviceDirectoryOf } from "../features/device/folder.js";
import { MANIFESTS_SINCE, standingOf, takeManifest, watchName, watchTold } from "../features/device/manifests.js";
import { PAGES_TOOL_ID } from "../features/device/page-tool.js";
import { devicesOnceOn, OWN_DEVICE } from "../features/device/holder.js";
import { leftReminders } from "../features/device/left-reminders.js";
import { peersOf } from "../features/device/peers.js";
import { createHomeLive, type HomeLive } from "../features/device/home-live.js";
import { createReads } from "../features/device/reads.js";
import { createHomeScreens, type HomeScreens } from "../features/device/home-screens.js";
import { HOME_TOOL_ID, opensLightsOf, opensPageOf, opensPowerOf, registerHomeTool } from "../features/device/home-tool.js";
import { heardOnce, type HeardOnce } from "../features/device/heard-once.js";
import { namedDeviceFolder } from "../features/device/named.js";
import {
  DEVICE_SIGNALS_SOURCE,
  deviceSignalsSource,
  sourceOf,
  type AskedDevice,
  type Listened,
  type WatchedDevice,
} from "../features/device/last-heard.js";
import { deviceReach } from "../features/device/reach.js";
import type { DeviceCalls } from "../features/device/calls.js";
import { deviceChats } from "../features/device/device-chats.js";
import { deviceRules, type DeviceRules } from "../features/device/rules.js";
import type { DeviceChats } from "../features/chats/reach.js";
import { registerReachTools } from "../features/device/reach-tools.js";
import { createCallRate } from "../features/device/call-rate.js";
import { ANNOUNCE_MAX_MS, letOperateAlways, noteDeniedMoves, registerDeviceCallTool } from "../features/device/call-tool.js";
import type { DeviceCallEnd } from "../features/device/calls.js";
import { deviceBodies, type DeviceBodies } from "../features/device/bodies.js";
import { doesFor } from "../features/device/does.js";
import { deviceMovers, type Movers } from "../features/device/movers.js";
import { controllerSocket } from "../features/door/motion-tunnel.js";
import { letConfigureAlways, registerDeviceSetTool } from "../features/device/set-tool.js";
import { lastValues, type LastValues } from "../features/device/last-values.js";
import { deviceFaults, type DeviceFaults } from "../features/device/faults.js";
import { hearsFaults, type FaultsHeard } from "../features/device/faults-told.js";
import { permitsOf } from "../features/device/permits.js";
import { deviceSettings, type DeviceSettings } from "../features/device/settings.js";
import {
  deviceChatOf,
  hadDeviceChat,
  type DeviceChatDependencies,
  namedDeviceDependencies,
  namedDeviceRefusal,
  openDeviceChat,
  serveNamedDevice,
  type ServedDevice,
  startDeviceTurn,
} from "../features/device/named-owner.js";
import { deviceStateDirectoryOf, openDeviceState } from "../features/device/state.js";
import { OWNER_TIME, readSimulatedClock, removeSimulatedClock, writeSimulatedClock } from "../features/device/device-time.js";
import {
  loadedSensorHub,
  monotonicMs,
  readSwitches,
  saveSwitches,
  sensorHubOf,
  sensorStateOf,
  type DeviceSwitches,
} from "../features/device/sensors.js";
import {
  worldPortOf,
  registerSensorsSnapshotTool,
  SENSORS_SNAPSHOT_TOOL_ID,
  seenLine,
  sensorSignalsSource,
  othersPresent,
} from "../features/device/world.js";
import { deviceStateEvent, inspectDeviceLine, inspectDeviceState } from "../features/inspect/device.js";
import { heartbeatTickEvent } from "@tavi/agent-host/heartbeat-host";
import { providerConnectionOf, streamDeadlinesOf, type ProviderConnection } from "@tavi/agent-host/models";
import { inspectSnapshot, type InspectSnapshotDependencies } from "../features/inspect/snapshot.js";
import { createDeviceCamera, type CaptureRequest, type DeviceCamera } from "../features/device/camera.js";
import {
  createDeviceQos,
  type DeviceQos,
  qosLevelOf,
  type QosSend,
  type QosState,
  readBoard,
  SIMULATED_QOS_READINGS,
  simulatingOwners,
} from "../features/device/qos.js";
import {
  CAMERA_LOOK_TOOL_ID,
  cameraLookRegistration,
  lookOutside,
  type Eyes,
  type LookDependencies,
} from "../features/device/camera-tool.js";
import { homeCameraSnapshot } from "../features/device/home-cameras.js";
import { glanceEdgeOf } from "../features/device/glance.js";
import { homeVisionOf } from "../features/device/home-vision.js";
import {
  createMotionLink,
  createTelemetryGate,
  type MotionLink,
  type MotionLinkOptions,
  type MotionReflexState,
  type MotionTelemetry,
  type TelemetryGate,
} from "../features/device/motion.js";
import { MOTION_GOAL_TIMEOUT_MS, motionAllowedBy, registerMotionTools } from "../features/device/motion-tools.js";
import { setAttachedDeviceTools } from "../features/device/voice-tools.js";
import { type HomeIdleFoldDependencies, startHomeIdleFold } from "../features/device/idle-fold.js";
import { type DeviceCommandDependencies, deviceCommand, HELD_RESCORE_MS, rescoreHeld } from "../features/device/owner.js";
import { speechStream, type SpeechStreamOptions, type SpeechTransform, type SpokenEvents } from "../features/device/speech-stream.js";
import { fillerChooser } from "../features/device/fillers.js";
import { deviceDecisionsLog, type SensorDecisionLine } from "../features/device/decisions.js";
import { deviceDirectionsLog } from "../features/device/voice-learning.js";
import { learnedWeights } from "../features/device/learned.js";
import { osProbesOf, startOsProbes } from "../features/sensor/os.js";
import { createHomeHistory, type HomeHistory } from "../features/sensor/history.js";
import { boardSensors, renewed, type BoardSensors } from "../features/sensor/boards.js";
import { changeHome, deviceRooms, type HomeChange } from "../features/sensor/change-home.js";
import { reportOf, reportThings } from "../features/things/report.js";
import { createThingAdding, type ThingAdding } from "../features/things/adding.js";
import { THINGS_POWER_TOOL_ID, THINGS_SET_TOOL_ID, THINGS_TOOL_ID } from "../features/things/ids.js";
import { asDescribed, describedMoves } from "../features/things/keep.js";
import { createHomeAssistantKey } from "../features/things/home-assistant.js";
import { createHomeSystems, type HomeSystems } from "../features/things/systems.js";
import { createMatterWays, hasMatterServer, type MatterWays } from "../features/things/matter.js";
import { createHomeThings, type HomeThings } from "../features/things/owner.js";
import { createSensedThings, THING_SENSOR_KINDS, type SensedThings } from "../features/things/sensed.js";
import { createHomeQuick, type HomeQuick } from "../features/things/quick.js";
import { POWER_SIGNALS_SOURCE, powerSignalsSource, somebodyIn, type PowerWatch } from "../features/things/power-signals.js";
import { wordedAway } from "../features/things/worded-by.js";
import { createHomePower, METERS_QUIET, type HomePower } from "../features/things/power.js";
import { kindsOfThings, lightsIn, powerShown } from "../features/things/on-screens.js";
import { closedRooms, homeFor, withoutRooms } from "../features/things/shared-rooms.js";
import { createRoomPower, withRoomPower, type RoomPower } from "../features/things/room-power.js";
import { registerThingsTools, type ThingsToolDependencies } from "../features/things/tools.js";
import { sensorsEdited } from "../features/sensor/home-rooms.js";
import type { HomePartDependencies } from "../features/device/home-part.js";
import { statesNow, type StateNow } from "../features/sensor/states.js";
import { thingHandlers } from "../features/sensor/outside.js";
import { SENSORS_PLUGIN_ID } from "../features/sensor/ids.js";
import type { LastReport, SensorWeights } from "@tavi/sensors";
import { deviceStagesLog, readDeviceStages, timedSpeech, type DeviceStagesLine } from "../features/device/stages.js";
import { createPlaybackClock, DEFAULT_PLAYBACK_LAG_MS, type PlaybackClock, playbackLagOf } from "../features/device/playback.js";
import { derivedSpeechTrack, speechTrackOf } from "../features/device/speech-track.js";
import { createDeviceHints, type DeviceHints } from "../features/device/hints.js";
import {
  type DeviceEndpoint,
  deviceProtocolVersionOf,
  discardStaleSocket,
  openDeviceEndpoint,
  socketPathTooLong,
  deviceSocketTooLong,
} from "./device-endpoint.js";
import { type NamedEndpoints, openNamedEndpoints } from "./named-endpoints.js";
import { skillsOwnerCommand, storeTaskTools } from "../features/skills/owner.js";
import { memoryUnreachedNote } from "../features/memory/channel-cards.js";
import { remindersCommand } from "../features/reminders/owner.js";
import { heartbeatCommand, heartbeatItemSeed, rescheduleHeartbeat } from "../features/heartbeat/owner.js";
import { ideaChatSeeded, ideaPreparedAnswer, ideasCommand, ideasProviderViews } from "../features/ideas/owner.js";
import { appsSignalsSource, heartbeatOfferInstructions } from "../features/heartbeat/sources.js";
import { appRepairList } from "../features/apps/registry.js";
import { keptByAccount } from "../features/apps/shared-grants.js";
import { registerAppsTools } from "../features/apps/tool.js";
import { registerMailboxTools, type MailboxToolsHandle } from "../features/apps/mailbox-tools.js";
import { registerCalendarTools, type CalendarToolsHandle } from "../features/apps/calendar-tools.js";
import {
  APPS_CALENDAR_SETTING,
  APPS_MAILBOX_SETTING,
  APPS_SHARING_SETTING,
  parseCalendar,
  parseMailbox,
  parseSharing,
  sharingOf,
} from "../features/apps/sharing.js";
import { routineAction, routineFromChat } from "../features/routines/actions.js";
import type { EmbodimentCue, MotionFault, RoutinesPayload } from "@tavi/contracts";
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  ARTIFACT_STAGING_DIRECTORY,
  InspectSnapshotSchema,
  IPC_NOT_RUNNING,
  homeChatOn,
  pdfToolsOn,
  videoToolsOn,
  IPC_PROTOCOL_VERSION,
  CHECKPOINTS_KEPT,
  TRANSCRIPT_PAGE_DEFAULT,
  pageShownIn,
  pageShows,
  shownIn,
  type Shown,
  HUB_MODE_KEY,
  NOTICES_LIST_DEFAULT,
  TaviError,
  keyedError,
  BROWSER_CLOSE_REASON_DELETED,
  BROWSER_CLOSE_REASON_SHARED,
  type ChannelMailboxKit,
  isDeviceOperationKey,
  parseCommandPayload,
  RESERVED_OPERATION_KEY_MESSAGE,
  DEFAULT_WORKSPACE_ID,
  type CatalogueEntry,
  type Home,
  type HomePlaces,
  type InvocationContext,
  type ThingProvider,
  type ThingsPower,
  placesOf,
  readingsKept,
  HOUSEHOLD_PRINCIPAL_ID,
  DEVICES_READ_TOOL_ID,
  hostTimeZone,
  localeOf,
  APPROVAL_HISTORY_DEFAULT_LIMIT,
  type ApprovalsListResult,
  type ApprovalsShowResult,
  approvalCallsOf,
  toolResultRedactionOn,
  type ScheduleRecord,
  type TaskRecord,
  ATTENDED_TASK_POLICY,
  type ClientEvent,
  type DeviceWatchedCamera,
  type DeviceDisplayResult,
  type ServedDeviceInfo,
  deviceOfChat,
  type DeviceQosLevel,
  DISPLAY_LIVENESS_MS,
  DISPLAY_MAX_SINKS,
  DISPLAY_PAIRED_MAX,
  DISPLAY_PERSON_ACTIONS,
  type DeviceInputResult,
  type DisplayCapabilities,
  type DisplayResult,
  type DisplayScreenName,
  type DisplayTrust,
  type PairedScreen,
  type DisplayFrame,
  type DisplaySink,
  isVoiceApprovableCall,
  voiceSessionIdleMsOf,
  speculativePrefillOn,
  shortFirstChunkOn,
  moodTagOn,
  type WorkspaceSettings,
  FILLER_DELAY_MS,
  STILL_WORKING_AFTER_MS,
  type DeviceFillerName,
  type DeviceSensorResult,
  voiceTurnTakingOf,
  voiceDirectionRulesOf,
  withLearnedSectors,
  learnedVoiceSectors,
  learnedDisplayPreferences,
  DISPLAY_TEXT_MIN_PX_KEY,
  type DisplayPreferenceChange,
  sectorOfVoiceIgnoreDirectionKey,
  voiceSectorsOverlap,
  voiceIgnoreDirectionKey,
  formatVoiceSector,
  VOICE_LEARN_WINDOW_DAYS,
  type VoiceSector,
  type MemoryActor,
  type NamedTools,
  inSensorQuietHours,
  sensorQuietHoursOf,
  type SensorQuietHours,
  DEFAULT_MOTION_REFLEXES,
  SENSOR_EVENT_KINDS,
  SENSOR_PROMPT_SETTINGS,
  CLIENT_PROTOCOL_VERSION,
  type DeviceHome,
  HOME_THINGS_SINCE,
  isMeterTrait,
  isThingPage,
  OTHERS_SINCE,
  pageWithoutOthers,
  withoutOthers,
  withoutThings,
  type IpcCommand,
  type IpcPayload,
  type RunResult,
  type IpcParsedPayload,
  type SubscribeResult,
  type TaskLabelAnswer,
  type TaskSidebarResult,
  HOME_POWER,
} from "@tavi/contracts";
import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";
import { coreIn } from "@tavi/contracts/locales/core-server";
import { displayPortOf, motionPortOf, noteDisplayPort, noteMotionPort } from "../features/doctor/motion-port.js";
import { type DisplayCaptions, displayCaptionsOf } from "../features/device/display-captions.js";
import { createDisplayCards, type DisplayCards } from "../features/device/display-cards.js";
import { createDisplayInputGate, type DisplayInputGate } from "../features/device/display-input.js";
import {
  DISPLAY_TOOL_IDS,
  type DisplayQuestions,
  type DisplayPreferenceProposal,
  type DisplayToolDependencies,
  createDisplayScreens,
  registerDisplayTools,
  type DisplayScreens,
} from "../features/device/display-tools.js";
import {
  attachLineSink,
  type DisplayHub,
  displayHubOf,
  type PrivacyRule,
  screenPrivacy,
  withholdPrivate,
} from "../features/device/display-hub.js";
import {
  createDisplayPairings,
  type DisplayPairings,
  type PairedScreenRecord,
  pairedCapabilities,
  pairedScreensPath,
} from "../features/device/display-lan.js";
import { type EmbodimentEvent, embodimentOf, embodimentOfSpeech, expressiveAllowed } from "../features/device/embodiment.js";
import { definedOnly, errorMessage, isRecord, nowTimestamp } from "@tavi/contracts/util";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import {
  isPipeEndpoint,
  newPipeEndpoint,
  ownedHere,
  prefixedId,
  privacyProblem,
  protectPipe,
  serialLock,
  type SerialLock,
  sha256Hex,
  sleep,
} from "@tavi/node-kit";
import {
  type IpcConnection,
  type RunEventSubscription,
  clearToken,
  createIpcServer,
  ipcPaths,
  mintToken,
  publishDiscovery,
  clearDiscovery,
  clearStopping,
  markStopping,
  type IpcServer,
} from "@tavi/runtime";

import { composeTaviRuntime } from "../runtime/composition.js";
import { lastingChat } from "../runtime/chat-scope.js";
import { readerFor } from "../runtime/main-reader.js";
import type { RuntimeWorldPort, TaviRuntime, TaviRuntimeOptions, TaviRuntimeOverrides } from "../runtime/types.js";
import { decideRound, type DecideRoundDependencies } from "../features/approvals/owner.js";
import { approvalListRowOf, listNeeds, withChannels } from "../features/approvals/inbox.js";
import { answerNeed } from "../features/approvals/needs-answer.js";
import { reviewRound } from "../features/artifacts/review-owner.js";
import {
  createAnsweringRuns,
  startRun,
  type OwnerRunRequest,
  type AnsweringRuns,
  type OwnerModelTarget,
  type ReservedSubscription,
} from "../features/run/owner.js";
import { SIDE_CHAT_SEED_TURNS, buildSideChatSeed, sideChatSeedLabel } from "./side-chat-seed.js";
import { bindSender, handOnSteers, replyToConversation } from "./reply.js";
import {
  agentsCommand,
  liveTarget,
  credentialsCommand,
  modelsCommand,
  projectsCommand,
  reportsCommand,
  schedulesCommand,
  searchCommand,
  pluginsCommand,
  mcpCommand,
  channelsPageDetails,
  appsOwnerCommand,
  workspaceOf,
  systemPromptCommand,
  type ConfigDependencies,
  type ScheduleRunAnswer,
  setGrantKeptBy,
} from "./config-commands.js";
import { workspaceSettingsCommand } from "./workspace-settings-commands.js";
import { recordCancellation, terminateExecution } from "../features/tasks/mutations.js";
import { ChatFollowers } from "../features/tasks/followers.js";
import { namedChats } from "../features/chats/names.js";
import { chatsCommand } from "../features/chats/owner.js";
import { sharingCommand } from "../features/tasks/sharing.js";
import { chatAccess, listedFor, refusedChatReference, withHousehold, type ChatViewer } from "../features/tasks/access.js";
import { taskContextLabel } from "../features/tasks/history.js";
import {
  buildDoctorDocument,
  videoStatusDocument,
  buildTaskDocument,
  buildTaskShowDocument,
  weakTaintWorkspaces,
  strandedAdmissions,
  strandedTurnWarnings,
} from "../features/doctor/reports.js";
import { shippedSystemPrompt } from "@tavi/agent-host/system-prompt";
import { answersThere, heldDeviceOf, turnDeviceOf } from "../features/device/declared.js";
import { startSystemdNotify } from "./systemd-notify.js";
import { MIN_FREE_BYTES_FOR_A_FIRE, releaseEndedHolds } from "@tavi/agent-host/schedule-scheduler";
import { freeBytesAt } from "../shared/disk.js";
import { refusalFrom, refuseKeyed, type IpcRefusal } from "../shared/ipc-decisions.js";
import type { CliIo } from "../cli/io.js";
import type { OnboardingCommandDependencies } from "../features/onboard/status.js";
import { ownerOnboardingDependencies } from "../features/onboard/owner-dependencies.js";
import { calendarKitOf, channelDescriptorOf, channelDescriptors, channelGrantsOf, mailboxKitOf } from "../features/channels/catalog.js";

// Kept importable from here: it moved to a module of its own so attached commands need not load this one.
export { findLiveOwner } from "../cli/live-owner.js";

/**
 * `tavi serve`: own the runtime and expose it to attachable clients.
 *
 * The process takes exclusive ownership of the data directory first, then mints
 * a fresh cookie and publishes discovery. That order is what makes "a second
 * launcher must not rotate a live owner's token" true: a second launcher cannot
 * acquire ownership, and the credential layer refuses to publish without it.
 *
 * SIGTERM closes admission, drains under a deadline and releases every resource;
 * the service manager owns restart and backoff, so this never supervises itself.
 */
export interface ServeOptions {
  readonly dataDirectory: string;
  readonly drainDeadlineMs: number;
  /**
   * The model target the owner resolved at startup, and whether configuration
   * named it — what each command resolves the live target
   * from (`liveTarget`). With nothing configured `tavi serve` composes
   * against placeholders, with no provider behind them, and `run` answers
   * `NOT_CONFIGURED` until a default resolves instead of failing inside the
   * model call; the first model added over IPC is served from the next turn,
   * with no restart. Absent means the runtime
   * options' own target, fixed as flags are.
   */
  readonly modelTarget?: OwnerModelTarget;
  /**
   * An embedder's memory service in place of the built-in:
   * programmatic `serve()` only, never `tavi serve`. Refused at start unless
   * it declares `@tavi/plugin-kit/memory`'s port suite (`TaviRuntimeOverrides`).
   */
  readonly memoryOverride?: TaviRuntimeOverrides["memoryOverride"];
  /**
   * Where a device's owner puts its device endpoint (`device-endpoint.ts`):
   * `TAVI_DEVICE_DIR` when absent, else `<data>/device`. A sidecar running as
   * another user needs a folder it can reach, outside a private data directory.
   */
  readonly deviceDirectory?: string;
  /** The device's actuator controller (`--motion-controller`): a USB serial device or a socket. Its motion tools are offered only with it. */
  readonly motionController?: string;
  /** `--motion-baud`: the serial line's rate, for a controller behind a UART bridge. */
  readonly motionBaud?: number;
  /** A screen's board on a port of its own (`--display-controller`), held beside the motion controller's line. */
  readonly displayController?: string;
  /** Its serial line's rate (`--display-baud`), for a board behind a UART bridge. */
  readonly displayBaud?: number;
  /** `--simulate` (else `TAVI_SIMULATE=1`), under the device profile: a test may force the board's load (`device simulate`). */
  readonly simulate?: boolean;
}

/** The device folder `options` names, from `TAVI_DEVICE_DIR`, or `<data>/device`. */
export { deviceDirectoryOf };

/**
 * What a test may substitute in an owner — never passed by `tavi serve`.
 *
 * Kept off `ServeOptions` so no production caller can swap a live owner's model
 * transport: it exists so the IPC surface can be exercised end to end against a
 * scripted model, exactly as `composeTaviRuntime`'s own tests are.
 */
export interface ServeTestingOverrides {
  readonly modelOverride?: TaviRuntimeOverrides["modelOverride"];
  readonly pricesOverride?: TaviRuntimeOverrides["pricesOverride"];
  readonly weatherOverride?: TaviRuntimeOverrides["weatherOverride"];
  readonly browserOverride?: TaviRuntimeOverrides["browserOverride"];
  readonly sandboxOverride?: TaviRuntimeOverrides["sandboxOverride"];
  readonly liveOverride?: TaviRuntimeOverrides["liveOverride"];
  readonly channelFetch?: TaviRuntimeOverrides["channelFetch"];
  readonly oauthFetchOverride?: TaviRuntimeOverrides["oauthFetchOverride"];
  /** The heartbeat host's sweep and interval floor, so a test ticks in seconds. */
  readonly heartbeatTiming?: TaviRuntimeOverrides["heartbeatTiming"];
  /** The `tavi.memory` host's tick and its jobs' clock, so a test's digest is due when it says. */
  readonly memoryTiming?: TaviRuntimeOverrides["memoryTiming"];
}

/**
 * What the app may still do with a routine whose owner is no longer allowed in
 * the workspace: look at it, archive it, and withdraw from it — never run,
 * resume or change it.
 */
const REVOKED_OWNER_ROUTINE_ACTIONS: ReadonlySet<string> = new Set([
  "get",
  "revisions",
  "history",
  "inspect",
  "explain",
  "targets",
  "sources",
  "detail",
  "ledger",
  "artifact",
  "readiness",
  "answers",
  "checkpoints",
  "archive",
  "cancel",
  "revoke_grant",
  "forget_answer",
]);

/** The `channels` actions that change who is allowed in a workspace. */
const PEOPLE_ACTIONS: ReadonlySet<string> = new Set(["allow", "revoke", "confirm-pair", "delete"]);
/** The `models` actions that change nothing a turn, a routine or a reminder reads; every other one refreshes the providers. */
const MODELS_READS: ReadonlySet<string> = new Set([
  "list",
  "show",
  "roles",
  "chat",
  "video-status",
  "voice-status",
  "voice-setup",
  "sync",
  "lifecycle",
  // It keeps its timings beside the configuration (`vision-bench.json`), read at each glance.
  "bench",
]);
/** How long cut-off admissions get to publish their ends after being aborted. */
const ABORT_GRACE_MS = 1_000;
/** How far back serve start looks for a chat turn its history lost; an older gap is saved by the chat's next turn. */
const TRANSCRIPT_RECONCILE_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
/** How many chats serve start saves lost turns of; the rest are saved by their next turn. */
const TRANSCRIPT_RECONCILE_CHATS = 200;

/** How a shutdown ended; the owner's exit code is derived from this. */
export interface ShutdownOutcome {
  readonly clean: boolean;
  readonly reason: string;
  /** The shutdown was a `reset-instance`: the caller deletes the directory's state and serves again. */
  readonly reset?: true;
}

export interface ServeHandle {
  readonly runtime: TaviRuntime;
  readonly server: IpcServer;
  /**
   * Resolves when a shutdown has completed, for tests and for signal handling.
   *
   * Carries the outcome because the exit code must distinguish a clean drain from
   * one that timed out or failed.
   */
  readonly stopped: Promise<ShutdownOutcome>;
  /**
   * Idempotent: concurrent callers share one shutdown and one outcome.
   * `deadlineMs` shortens the drain deadline for this stop (never lengthens it).
   */
  shutdown(reason: string, deadlineMs?: number): Promise<void>;
}

export async function serve(
  runtimeOptions: TaviRuntimeOptions,
  options: ServeOptions,
  io: CliIo,
  testing?: ServeTestingOverrides,
): Promise<ServeHandle> {
  // A unix socket path is bounded by `sun_path`, and binding a longer one fails with a misleading error: refused
  // before anything starts, rather than after the sandbox's probes and a device's voice warm-up have run.
  const tooLong = socketPathsTooLong(options, runtimeOptions.deviceProfile === true);
  if (tooLong !== undefined) throw tooLong;
  // Ownership is acquired by composition, before any credential is minted.
  // Named as serve's, so a command run while it starts waits for it to answer (`findLiveOwner`).
  const runtime = await composeTaviRuntime(
    { ...runtimeOptions, ownerSession: runtimeOptions.ownerSession ?? prefixedId(`${SERVE_SESSION_PREFIX}${process.pid}`) },
    {
      requireModelTransport: false,
      // `tavi ui` shows the live view, where a person can take the browser over.
      liveViewServed: true,
      ...(testing?.modelOverride === undefined ? {} : { modelOverride: testing.modelOverride }),
      ...(testing?.pricesOverride === undefined ? {} : { pricesOverride: testing.pricesOverride }),
      ...(testing?.weatherOverride === undefined ? {} : { weatherOverride: testing.weatherOverride }),
      ...(testing?.browserOverride === undefined ? {} : { browserOverride: testing.browserOverride }),
      ...(testing?.sandboxOverride === undefined ? {} : { sandboxOverride: testing.sandboxOverride }),
      ...(testing?.liveOverride === undefined ? {} : { liveOverride: testing.liveOverride }),
      ...(testing?.channelFetch === undefined ? {} : { channelFetch: testing.channelFetch }),
      ...(testing?.oauthFetchOverride === undefined ? {} : { oauthFetchOverride: testing.oauthFetchOverride }),
      ...(testing?.heartbeatTiming === undefined ? {} : { heartbeatTiming: testing.heartbeatTiming }),
      ...(testing?.memoryTiming === undefined ? {} : { memoryTiming: testing.memoryTiming }),
      ...(options.memoryOverride === undefined ? {} : { memoryOverride: options.memoryOverride }),
    },
  );

  // SQLite's own verdict on the file, once, at startup. `quick` rather
  // than `full` because this runs on every boot and both read every page; a
  // problem is reported at error level rather than refusing to start, because a
  // daemon that can still serve is better than one that exits and takes the
  // scheduler with it — `doctor` is where the operator acts on it.
  // Free disk space, said at startup, while there is still room to act on it.
  const freeBytes = freeBytesAt(options.dataDirectory);
  if (freeBytes !== undefined && freeBytes < MIN_FREE_BYTES_FOR_A_FIRE) {
    runtime.logger.error("the data directory's filesystem is nearly full; fires will refuse until space is freed", {
      freeBytes,
      floor: MIN_FREE_BYTES_FOR_A_FIRE,
    });
  }

  const integrity = await runtime.store.integrityCheck("quick");
  if (!integrity.ok) {
    runtime.logger.error("the database failed SQLite's integrity check", {
      problems: integrity.problems.slice(0, 10),
      problemCount: integrity.problems.length,
      advice: "run `tavi doctor`, then restore a snapshot (`tavi backup` writes one)",
    });
  }

  // Uploads under way died with the last owner: their staged pieces go.
  try {
    rmSync(join(options.dataDirectory, "artifacts", ARTIFACT_STAGING_DIRECTORY), { recursive: true, force: true });
  } catch (error) {
    // Never a reason not to start: what is left is cleared at the next start, or by hand.
    runtime.logger.warn("the artifact staging directory could not be cleared", { error: errorMessage(error) });
  }

  // Everyone at home, whom a shared mailbox or calendar is for: read at each call, so an account taken away ends it.
  const hasAccount = async (workspaceId: string, principalId: string): Promise<boolean> =>
    (await accountHolders(runtime.store, runtime.store.asPort().repositories.people, workspaceId)).includes(principalId);
  // The mailbox channels' tools: each account's by its own opt-in, signed in through the broker.
  const mailboxTools: MailboxToolsHandle[] = [];
  for (const descriptor of channelDescriptors()) {
    // A mailbox only of a channel granted one: a built-in's, or a reviewed plugin's that registered its kit.
    const kit = mailboxKitOf(descriptor.providerId);
    if (channelGrantsOf(descriptor.providerId)?.mailbox !== true || kit === undefined) continue;
    // The kit registered now, read at each call: a plugin restarted (or updated) registers a new one, which its
    // tools then use; none while it is stopped. Only its search bounds, read for the tools' words, are the first's.
    const current = (): ChannelMailboxKit<typeof globalThis.fetch> => {
      const now = mailboxKitOf(descriptor.providerId);
      if (now === undefined) throw new TaviError("UNAVAILABLE", `${descriptor.label}'s mailbox is not running`);
      return now;
    };
    const live: ChannelMailboxKit<typeof globalThis.fetch> = {
      searchMax: kit.searchMax,
      searchHint: kit.searchHint,
      open: (options) => current().open(options),
      recipientOf: (value) => current().recipientOf(value),
    };
    mailboxTools.push(
      registerMailboxTools(runtime.tools, {
        channel: { providerId: descriptor.providerId, label: descriptor.label, kit: live },
        // None while no kit is granted now (its plugin stopped): its tools then offer nothing.
        connections: async () =>
          mailboxKitOf(descriptor.providerId) !== undefined && channelGrantsOf(descriptor.providerId)?.mailbox === true
            ? (await runtime.store.asPort().repositories.messagingConnections.list()).filter(
                (record) => record.providerId === descriptor.providerId,
              )
            : [],
        mailbox: async () => parseMailbox(await runtime.store.getMeta(APPS_MAILBOX_SETTING)),
        personal: async (connectionId) =>
          sharingOf(parseSharing(await runtime.store.getMeta(APPS_SHARING_SETTING)), connectionId, "personal") === "personal",
        operatorOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
        hasAccount,
        accessToken: (connection) => runtime.oauthBroker.accessToken(connection),
        log: (message, fields) => runtime.logger.error(message, fields),
      }),
    );
  }
  // The calendars of the accounts that carry one: each by its own opt-in, signed in through the broker.
  const calendarTools: CalendarToolsHandle[] = [];
  for (const descriptor of channelDescriptors()) {
    const kit = calendarKitOf(descriptor.providerId);
    if (channelGrantsOf(descriptor.providerId)?.calendar !== true || kit === undefined) continue;
    calendarTools.push(
      registerCalendarTools(runtime.tools, {
        channel: { providerId: descriptor.providerId, label: descriptor.app?.name ?? descriptor.label, kit },
        connections: async () =>
          (await runtime.store.asPort().repositories.messagingConnections.list()).filter(
            (record) => record.providerId === descriptor.providerId,
          ),
        calendarOn: async () => parseCalendar(await runtime.store.getMeta(APPS_CALENDAR_SETTING)),
        personal: async (connectionId) =>
          sharingOf(parseSharing(await runtime.store.getMeta(APPS_SHARING_SETTING)), connectionId, "personal") === "personal",
        operatorOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
        hasAccount,
        accessToken: (connection) => runtime.oauthBroker.accessToken(connection),
        log: (message, fields) => runtime.logger.error(message, fields),
      }),
    );
  }
  ACCOUNT_TOOLS.set(runtime, [...mailboxTools, ...calendarTools]);
  // Who else keeps a grant, weighed as Connected apps weighs it, for every path that revokes one.
  setGrantKeptBy(runtime, async (accountId) => {
    for (const workspaceId of runtime.access.workspaceIds()) {
      const apps = await appsOfWorkspace(runtime, workspaceId);
      if (apps === undefined) throw new TaviError("UNAVAILABLE", "the apps signed in with this account could not be read; try again");
      const kept = keptByAccount(apps).get(accountId);
      if (kept !== undefined) return kept;
    }
    return [];
  });
  await refreshAccountTools(runtime);

  await takeOverFormerMarks({
    dataDirectory: options.dataDirectory,
    sidebar: runtime.store.asPort().repositories.sidebar,
    people: async () => await everybodyHere(runtime),
    now: () => runtime.clock.now(),
    warn: (message, fields) => runtime.logger.warn(message, fields),
  }).catch((error: unknown) => {
    runtime.logger.warn("the pins and archive of an earlier release could not be taken over; the next start tries again", {
      error: errorMessage(error),
    });
  });

  // A taint mode weaker than enforce is the operator's choice, said once at start (and by tavi doctor).
  const weakTaint = await weakTaintWorkspaces(runtime).catch((error: unknown) => {
    // Unread, the warning is not skipped silently: the failure is said in its place.
    runtime.logger.warn("the workspaces' taint modes could not be read to warn of a weak one; `tavi doctor` checks them", {
      error: errorMessage(error),
    });
    return [];
  });
  for (const weak of weakTaint)
    runtime.logger.warn(weak.warning, {
      workspaceId: weak.workspaceId,
      mode: weak.mode,
      ...(runtime.taintPolicy === undefined ? {} : { via: "serve --taint-policy" }),
    });

  // A credential store left plain (no OS keychain could keep a key) is said at start, as tavi doctor reports it.
  const plainStore = await plainCredentialStoreWarning(options.dataDirectory);
  if (plainStore !== undefined) runtime.logger.warn(plainStore);

  // An MCP server approved weaker than this host now confines is said at start, as tavi doctor reports it.
  // Off the start path, and the sandbox probed only when such a server exists: nothing waits on this.
  void (async () => {
    const status = async (): Promise<SandboxStatus> => {
      const current = runtime.sandboxHost.current();
      return current.tier === "checking" ? await runtime.sandboxHost.check() : current;
    };
    for (const weaker of await weakerSandboxServersOf(runtime, status))
      runtime.logger.warn(weaker.warning, { pluginId: weaker.pluginId, version: weaker.version, sandboxState: weaker.sandboxState });
  })().catch((error: unknown) => {
    runtime.logger.warn("MCP servers' sandbox states could not be read to warn of a weaker one; `tavi doctor` checks them", {
      error: errorMessage(error),
    });
  });

  // A turn the last owner's unclean stop cut off waits for the person: said once at start, as `tavi doctor` reports it.
  const stranded = await strandedAdmissions(runtime).catch((error: unknown) => {
    runtime.logger.warn("turns an unclean stop may have cut off could not be read; `tavi doctor` checks them", {
      error: errorMessage(error),
    });
    return undefined;
  });
  if (stranded !== undefined) for (const warning of strandedTurnWarnings(stranded)) runtime.logger.warn(warning.message, warning.fields);

  // The agent's way to ask for a connection: it reads the owner's apps projection, here.
  registerAppsTools(runtime.tools, {
    operatorOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
    apps: async (workspaceId) => (await appsOfWorkspace(runtime, workspaceId)) ?? [],
    catalog: async (workspaceId) => {
      const answer = await appsOwnerCommand(runtime, { action: "catalog", query: "", workspaceId }, operatorActor(false));
      if (!answer.ok) return [];
      return (answer.result as { readonly catalog: AppsCatalogAnswer }).catalog.sections
        .filter((section) => section.section !== "registry")
        .flatMap((section) => section.entries);
    },
  });

  // Apps that need signing in again: read from the owner's apps projection, which lives beside the IPC.
  runtime.heartbeat.signals.install(
    "apps",
    appsSignalsSource({
      apps: (workspaceId) => appsOfWorkspace(runtime, workspaceId),
      connections: runtime.store.asPort().repositories.messagingConnections,
      operatorOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
      usedIn: async (accountId) => {
        const repositories = runtime.store.asPort().repositories;
        const offering = await Promise.all(
          runtime.access
            .workspaceIds()
            .map(async (workspaceId) =>
              (await repositories.workspaceSettings.get(workspaceId)).settings.mcpServers?.includes(accountId) === true
                ? [workspaceId]
                : [],
            ),
        );
        return offering.flat();
      },
    }),
    "builtin",
  );

  const ownership = {
    dataDirectory: options.dataDirectory,
    sessionId: runtime.ownerSession,
    released: false,
  };

  const endpoint = ownerEndpoint(options.dataDirectory);
  const pipe = isPipeEndpoint(endpoint);

  const state: DispatchState = {
    // Absent (a test's owner): the runtime options' own target, fixed as flags are.
    target: options.modelTarget ?? {
      source: "flags",
      connectionId: runtimeOptions.defaultConnectionId,
      model: runtimeOptions.defaultModel,
      workspaceId: DEFAULT_WORKSPACE_ID,
    },
    startupConnections: runtimeOptions.providers,
    startupProviders: runtimeOptions.providers.map((provider) => ({
      baseUrl: provider.baseUrl,
      credentialRef: provider.credentialRef,
    })),
    // Every reference the launcher bound — a model's, a messaging connection's — none a search provider may name.
    launcherBindings: [...Object.keys(runtimeOptions.credentials), ...Object.keys(runtimeOptions.httpCredentialHosts ?? {})],
    credentialsWritten: new Set(),
    answeringRuns: createAnsweringRuns(),
    conversationHolds: new Map(),
    startedMs: Date.parse(runtime.clock.now()),
    stopping: false,
    resetRequested: false,
    shutdown: new AbortController(),
    // A device samples hourly: each sample wakes the board for a reading nobody looks at in between.
    health: createHealthWatch({
      every: runtime.every,
      ...(runtime.memoryProfile.deviceProfile ? { intervalMs: DEVICE_HEALTH_SAMPLE_INTERVAL_MS } : {}),
    }),
    busSubscriptions: new WeakMap(),
    followers: new ChatFollowers(async (taskId) => await runtime.store.asPort().repositories.tasks.get(taskId)),
    folderPicks: new WeakMap(),
    uploads: new WeakMap(),
    spokenEnded: new WeakMap(),
    deviceAsked: new Set(),
  };

  // Startup is all-or-nothing. Ownership has already been taken, so a failure
  // here must hand the directory back: otherwise a crashed start would leave the
  // data directory owned by a process that is about to exit, and the service
  // manager's restart would be refused forever.
  let bound: IpcServer | undefined;
  // A spoken device's endpoint, on a device's owner only (`device-endpoint.ts`).
  let device: DeviceEndpoint | undefined;
  // An endpoint for each device served by name, on any owner (`tavi device add`).
  let namedEndpoints: NamedEndpoints | undefined;
  let namedOpened = (_endpoints: NamedEndpoints | undefined): void => {};
  const deviceEndpoints = (): readonly (DeviceEndpoint | undefined)[] => [device, ...(namedEndpoints?.all() ?? [])];
  // Assigned once `shutdown` exists; the request closure only runs later, after
  // the server is listening, so this cannot fire before it is set.
  let requestShutdown: (reason: string) => void = () => {};
  try {
    // Notices a turn claimed and never ran — the last owner stopped between
    // claim and commit — go back to unread before any client can send a turn.
    try {
      const released = await runtime.store.asPort().repositories.transcripts.releaseOrphanedNotices();
      if (released > 0) runtime.logger.info("handed back notices claimed by turns that never ran", { released });
    } catch (error) {
      runtime.logger.warn("notices claimed by turns that never ran could not be handed back", { reason: errorMessage(error) });
    }
    // Steers a model call claimed before the last owner stopped, whose admission
    // never settled them: pending again, so nothing typed is lost.
    try {
      const released = await runtime.store.asPort().repositories.transcripts.releaseOrphanedSteers();
      if (released > 0) runtime.logger.info("handed back steers claimed by turns that never settled", { released });
    } catch (error) {
      runtime.logger.warn("steers claimed by turns that never settled could not be handed back", { reason: errorMessage(error) });
    }
    // Turns that ended but were never saved to their chat's history — the last
    // owner stopped before the append — are saved from their admissions, once
    // per chat, before a new turn can be saved after them.
    try {
      const transcripts = runtime.store.asPort().repositories.transcripts;
      const since = new Date(Date.parse(runtime.clock.now()) - TRANSCRIPT_RECONCILE_WINDOW_MS).toISOString();
      let saved = 0;
      for (const taskId of await transcripts.listUnreconciled({ since, limit: TRANSCRIPT_RECONCILE_CHATS }))
        saved += await transcripts.reconcile(taskId);
      if (saved > 0) runtime.logger.info("saved turns their chats' history lost from their admissions", { saved });
    } catch (error) {
      runtime.logger.warn("turns lost from chats' history could not be saved from their admissions", { reason: errorMessage(error) });
    }
    const { token } = mintToken(options.dataDirectory, ownership);
    // A crashed owner leaves its socket file behind, and binding over it fails
    // with EADDRINUSE even though nothing is listening. Ownership is held
    // exclusively at this point, so any socket already at this path is a crash
    // artifact and restart must not require manual cleanup. In `TAVI_SOCKET_DIR`
    // too: the path there is this data directory's alone.
    if (!pipe && socketDirectory(process.env) !== undefined) socketFolder(dirname(endpoint));
    if (!pipe) await discardStaleSocket(endpoint);
    const openAccounts = async (): Promise<Accounts> => {
      const accounts = await (await import("../features/people/accounts.js")).openAccounts(runtime.store, {
        now: () => runtime.clock.now(),
        newId: (prefix) => runtime.clock.newId(prefix),
        onError: (message, error) => runtime.logger.warn(message, { error: errorMessage(error) }),
        onMode: async () => await peopleReadAgain(runtime, "the hub was turned on or off"),
        devices: async () => await devicesOnceOn(runtime.store.asPort().repositories, runtime.memoryProfile.deviceProfile),
        onPeople: async () => {
          await peopleReadAgain(runtime, "a change to the people with an account");
          await stopOutsiders(runtime, DEFAULT_WORKSPACE_ID);
        },
        // A heartbeat's hours are its person's: in another time zone the next check is at another moment, and the device's
        // quiet hours, the main admin's, begin at another.
        onZone: async ({ principalId }) => {
          const { heartbeats, workspaceSettings } = runtime.store.asPort().repositories;
          const timezone = await workspaceZoneOf(workspaceSettings)(DEFAULT_WORKSPACE_ID, principalId);
          await rescheduleHeartbeat(heartbeats, {
            workspaceId: DEFAULT_WORKSPACE_ID,
            principalId,
            timezone,
            now: new Date(runtime.clock.now()),
          });
          await recheckQuietHours(runtime);
        },
      });
      if (state.shutdown.signal.aborted) accounts.close();
      else state.shutdown.signal.addEventListener("abort", accounts.close, { once: true });
      state.accounts = accounts;
      return accounts;
    };
    let opening: Promise<Accounts> | undefined;
    state.openAccounts = async () => {
      opening ??= openAccounts().catch((error: unknown) => {
        opening = undefined;
        throw error;
      });
      return await opening;
    };
    // While the hub is off nobody signs in, and a small computer keeps the memory all this would take.
    if ((await runtime.store.getMeta(HUB_MODE_KEY)) === "hub") await state.openAccounts();
    // Set before a command can ask for it.
    state.namedEndpoints = new Promise((resolve) => (namedOpened = resolve));
    // No connection is taken until the endpoint's access is confirmed below.
    let admitting = false;
    const server = createIpcServer({
      endpoint,
      admitting: () => admitting,
      // The dispatcher below implements a subset of the v2 contract. Advertising
      // only what is served is the direction the invariant allows — the handshake must never
      // name a command that would answer UNSUPPORTED.
      features: DISPATCHED_IPC_COMMANDS,
      sessionId: runtime.ownerSession,
      token,
      onRequest: async ({ command, payload, connection, requestId, caller: named }) => {
        const caller = named === undefined ? hostCaller(connection.viaBridge()) : await (await accountsOf(state)).people.callerOf(named);
        if ("error" in caller) return caller;
        // What a command keeps by connection is one person's, though everybody's tabs share the bridge's.
        const from = caller.via === "sign-in" ? connectionOf(connection, caller.principalId) : connection;
        return await dispatchCommand(runtime, command, payload, from, requestId, (reason) => requestShutdown(reason), state, {
          caller,
        });
      },
      // Security-relevant: refused clients, protocol mismatches and malformed
      // frames must reach an operator, so they are logged at `warn`.
      onDiagnostic: (message, fields) => runtime.logger.warn(message, fields),
    });
    bound = server;
    await server.listening;

    // The endpoint must be reachable by this user only. A socket is created by
    // the bind with the process umask, so its mode is set explicitly and verified
    // rather than assumed; a pipe is given the owner's private access list and
    // read back. A connection taken before this was destroyed unread.
    if (pipe) {
      try {
        protectPipe(endpoint);
      } catch (error) {
        throw new TaviError("NOT_AUTHORIZED", errorMessage(error), { cause: error });
      }
    } else {
      chmodSync(endpoint, 0o600);
      const socketMode = statSync(endpoint).mode & 0o777;
      if ((socketMode & 0o077) !== 0) {
        throw new TaviError(
          "NOT_AUTHORIZED",
          `IPC socket ${endpoint} is accessible to other users (mode ${socketMode.toString(8)}); expected 0600`,
        );
      }
    }
    // The setting above ran without yielding, so a connection made while it did is still queued: one
    // turn of the event loop lets the server take (and destroy) it before admission opens.
    await new Promise<void>((resolve) => setImmediate(resolve));
    admitting = true;

    // Published only now: exclusive ownership is held and the endpoint is bound.
    clearStopping(options.dataDirectory);
    publishDiscovery(
      options.dataDirectory,
      {
        protocolVersion: IPC_PROTOCOL_VERSION,
        sessionId: runtime.ownerSession,
        endpoint,
        pid: process.pid,
        startedAt: runtime.clock.now(),
      },
      ownership,
    );
    // What a chat reads of the devices served by name, as far as a person lets it.
    const reach = deviceReach({
      registry: runtime.devices,
      holders: runtime.holders,
      repositories: runtime.store.asPort().repositories,
      look: async (id) => {
        const device = runtime.devices.get(id);
        if (device === undefined) return undefined;
        const [watched, settings] = await Promise.all([watchedNow(runtime, state, device), settingsOf(runtime).standing(device)]);
        return { ...watched, settings };
      },
    });
    openHomeThings(runtime, state, runtimeOptions.thingProviders ?? []);
    const rate = createCallRate();
    const entries = async (context: InvocationContext) => await entriesOfTurn(runtime, context);
    registerDeviceSetTool(runtime.tools, { reach, rate, settings: settingsOf(runtime), entries });
    registerReachTools(
      runtime.tools,
      reach,
      runtime.writableChats,
      async (context, of) => (runtime.tools.has(HOME_TOOL_ID) ? await opensPageOf(homeScreensOf(runtime), context, of) : undefined),
      async ({ workspaceId }) => ({ now: new Date(runtime.clock.now()), timeZone: await deviceReader(runtime).zoneOf(workspaceId) }),
      entries,
    );
    registerDeviceCallTool(runtime.tools, {
      reach,
      calls: callsWithScreens(runtime),
      look: async (deviceId, input) => {
        const eyes = await namedEyesOf(runtime, deviceId);
        if (eyes === undefined) return undefined;
        const whose = `the camera of ${runtime.devices.get(deviceId)?.handle ?? deviceId}`;
        return await lookOutside(lookDependenciesOf(runtime, state.target.workspaceId), eyes, input, whose);
      },
      rate,
      movers: motionOf(runtime, state).movers,
      lookAt: async ({ deviceId, board, controller, stopMs }, goal, signal) =>
        await motionOf(runtime, state).bodies.lookAt(
          { deviceId, path: controllerPathOf(runtime, deviceId, board, controller), stopMs },
          goal,
          signal,
        ),
      stop: async (deviceId, key, stopping) => await rulesOf(runtime, state).stop(deviceId, key, stopping),
    });
    const { permits } = runtime.store.asPort().repositories;
    const named: Parameters<typeof worldPortOf>[2] = {
      any: () => runtime.devices.list().length > 0,
      told: reach.told,
      settled: async (settlement) => {
        await noteDeniedMoves({ reach, movers: motionOf(runtime, state).movers }, settlement);
        await letOperateAlways({ reach, permits }, settlement, runtime.clock.now());
        await letConfigureAlways({ reach, permits }, settlement, runtime.clock.now());
        if (settlement.decisions.some(({ approved, scope }) => approved && scope === "always")) peersMayDiffer(runtime);
      },
      chats: chatsOfDevices(runtime, () => state.target.workspaceId),
      homeCall: homeCallOf(runtime),
    };
    // They are looked after on any owner: none of them can say that it has gone quiet.
    runtime.heartbeat.signals.install(
      DEVICE_SIGNALS_SOURCE,
      deviceSignalsSource(async (whose) => {
        if (whose.workspaceId !== state.target.workspaceId) return undefined;
        const [reached, faultsAlone] = await Promise.all([reach.devices(whose), reach.faultsAlone(whose)]);
        const heard = reached.flatMap(({ can, device, faults }): readonly FaultsHeard[] => {
          const hears = hearsFaults(can);
          return faults === undefined || hears === undefined ? [] : [{ device, faults, mayRead: hears === "times" }];
        });
        const read = reached.filter(({ can }) => can.includes("read"));
        const faults = [...heard, ...faultsAlone.map((one) => ({ ...one, mayRead: false }))];
        if (read.length + faults.length === 0) return undefined;
        return { read, faults, listened: await listenedOf(runtime, state) };
      }),
      "builtin",
    );
    runtime.heartbeat.signals.install(
      POWER_SIGNALS_SOURCE,
      powerSignalsSource(async (whose) => await powerWatchOf(runtime, state, whose)),
      "builtin",
    );
    // On an owner with no device, what its sensors say reaches the heartbeat as signals: a device says it itself.
    if (!runtime.memoryProfile.deviceProfile) {
      runtime.heartbeat.signals.install(
        "sensors",
        sensorSignalsSource(async (workspaceId) => {
          await homeKnownOf(runtime);
          return workspaceId === state.target.workspaceId ? loadedSensorHub(runtime) : undefined;
        }),
        "builtin",
      );
      // What this computer says of the person (its OS probes, or the person's own reports) reaches Home's step note and
      // the heartbeat's timing; with nothing loaded, both behave as with no sensors.
      runtime.attachWorld(
        worldPortOf(
          () => state.target.workspaceId,
          () => loadedSensorHub(runtime),
          named,
        ),
      );
      await refreshOsProbes(runtime, state);
    }
    await refreshHome(runtime, state);
    renewHomeWithDevices(runtime, state);
    if (!runtime.memoryProfile.deviceProfile && (options.simulate === true || process.env["TAVI_SIMULATE"]?.trim() === "1"))
      runtime.logger.warn("--simulate is ignored: it needs --profile device");
    // The device's sidecar connects here.
    if (runtime.memoryProfile.deviceProfile) {
      // The owner's own state (switches, what it learned, its logs) is under the data directory, not the device folder,
      // which may be emptied at boot: an owner from before kept them there, and they move now.
      const stateFolder = await openDeviceState(options, (file) =>
        runtime.logger.info("moved the device's state into the data directory", { file }),
      );
      // Muted before the restart: still muted, until the sidecar says the switch is off; paused sensors stay paused. A
      // switch file that cannot be read is muted. Set before the endpoint takes a request, so none meets it unread.
      const switches = readSwitches(stateFolder, (error) =>
        runtime.logger.warn("the device's mute switch could not be read: muted until the switch is set again", {
          error: errorMessage(error),
        }),
      );
      sensorStateOf(runtime).muted = switches.muted;
      sensorStateOf(runtime).paused = switches.paused;
      device = await openDeviceEndpoint({
        directory: deviceDirectoryOf(options),
        dataDirectory: options.dataDirectory,
        ownership,
        sessionId: runtime.ownerSession,
        startedAt: runtime.clock.now(),
        onRequest: async ({ command, payload, connection, requestId }) =>
          dispatchCommand(runtime, command, payload, connection, requestId, (reason) => requestShutdown(reason), state),
        onDiagnostic: (message, fields) => runtime.logger.warn(message, fields),
      });
      // The device's sensors are its owner's: the hub is loaded now, and starts knowing whether the switch is on.
      (await sensorHubOf(runtime)).world.note({ kind: "muted", muted: sensorStateOf(runtime).muted });
      // What they say reaches Home's step note and the heartbeat's timing, and the model may read it all.
      runtime.attachWorld(
        worldPortOf(
          () => state.target.workspaceId,
          () => loadedSensorHub(runtime),
          named,
        ),
      );
      offerSnapshotTool(runtime);
      // The board's load is read from now on, and told to the sidecar when it watches.
      deviceQosOf(runtime).start();
      // The clock is the real one unless a test steps it: an owner started again under --simulate goes on from where
      // its folder's clock was stepped to, and one started without the flag reads real time and forgets the step.
      OWNER_TIME.reset();
      // A test may force the board's load (`device simulate`) and step the clock (`device clock`), only when asked for.
      // The step is the owner's own state, in its state folder: the device folder holds the sidecar's three files and
      // nothing else of the owner's (SER8 DEV-9). One an older owner left there goes.
      removeSimulatedClock(deviceDirectoryOf(options));
      const clockFolder = deviceStateDirectoryOf(options);
      if (options.simulate === true || process.env["TAVI_SIMULATE"]?.trim() === "1") {
        simulatingOwners.add(runtime);
        simulatedClockFolders.set(runtime, clockFolder);
        const stepped = readSimulatedClock(clockFolder);
        if (stepped !== undefined) OWNER_TIME.set(Date.now() + stepped);
        runtime.logger.warn("simulating: a test may force the board's load the sidecar is told and step the clock (--simulate)");
      } else removeSimulatedClock(clockFolder);
      const rescoring = setInterval(() => {
        rescoreHeldNotices(runtime).catch((error: unknown) =>
          runtime.logger.warn("held sensor notices could not be scored again", { error: errorMessage(error) }),
        );
      }, HELD_RESCORE_MS);
      rescoring.unref();
      heldRescoring.set(runtime, rescoring);
      // One save at a time, in order: a switch flipped quickly leaves the file as it was last set.
      let savingSwitches: Promise<void> = Promise.resolve();
      state.saveSwitches = async (kept) => {
        savingSwitches = savingSwitches
          .then(async () => await saveSwitches(stateFolder, kept))
          .catch((error: unknown) =>
            runtime.logger.warn("the device's mute switch and sensor pause could not be saved", { error: errorMessage(error) }),
          );
        await savingSwitches;
        // A watcher sees the switch move now, not at the next change of the load.
        tellDeviceState(runtime, deviceQosOf(runtime).current);
      };
      // Each spoken turn's time to its first word and to its end, for `tavi device status`.
      const stagesLog = deviceStagesLog(stateFolder, (message, fields) => runtime.logger.warn(message, fields));
      // Each line also on the inspector feed, while someone watches.
      state.deviceStages = (stages) => {
        stagesLog(stages);
        inspectDeviceLine(runtime.inspectHub, "stage.timing", stages);
      };
      // How long the device takes to sound a chunk once sent, learnt from those turns, for a sidecar that does not say.
      playbackDirectories.set(runtime, stateFolder);
      refreshPlaybackLag(runtime);
      // What the owner decided of each sensor observation, for `tavi device status --decisions`.
      const decisionsLog = deviceDecisionsLog(stateFolder, (message, fields) => runtime.logger.warn(message, fields));
      state.deviceDecisions = (line) => {
        decisionsLog(line);
        inspectDeviceLine(runtime.inspectHub, "sensor.decision", line);
      };
      // Where spoken requests came from, and which were dismissed: a sector to ignore is learned from it.
      state.deviceDirections = deviceDirectionsLog(stateFolder, (message, fields) => runtime.logger.warn(message, fields));
      // What it learned of those decisions' answers, read with `sensor.learn` on.
      state.deviceLearned = learnedWeights(stateFolder, {
        now: () => new Date(runtime.clock.now()),
        monotonicMs,
        onDiagnostic: (message, fields) => runtime.logger.warn(message, fields),
      });
      // Home, folded in the background once it has been idle `voice.sessionIdleMs`.
      startDeviceIdleFold(runtime, state);
      // Quiet hours hold the agent's own motion in every body, the sidecar's included.
      ensureQuietWatch(runtime, state.target.workspaceId);
      // A device's camera, through its sidecar: a frame for a local vision model, never kept.
      deviceCameraOffered.add(runtime);
      await offerCameraTool(runtime, state);
    }
    const { settle } = chatsOfDevices(runtime, () => state.target.workspaceId);
    runtime.devices.onChange(({ kind, device }) => {
      if (kind !== "removed") void settle(device.id);
    });
    namedEndpoints = await openNamedDevices(
      runtime,
      options.dataDirectory,
      async (named, { command, payload, connection, requestId }) => {
        namedConnections.set(connection, named);
        return await dispatchCommand(runtime, command, payload, connection, requestId, (reason) => requestShutdown(reason), state);
      },
      ownership,
      (id) => void settle(id),
    );
    namedOpened(namedEndpoints);
    // A device's motors, through its actuator controller: opened now and kept open, so its telemetry reaches the
    // world state and its reflexes are set before anything moves.
    if (options.motionController !== undefined && !runtime.tools.has("motion.stop")) {
      noteMotionPort(runtime, options.motionController);
      const link: MotionLink = createMotionLink(options.motionController, {
        // A version 4 board's screen, on the same line: a sink at the device, whose touches pass the one gate.
        ...lineScreenOf(runtime, state, options.motionController, (reason) => requestShutdown(reason)),
        reflexesOf: async () => await motionReflexesOf(runtime, state.target.workspaceId),
        onTelemetry: (telemetry) => {
          if (telemetry.event === "pickup") liftedBehind(runtime, state, options.motionController);
          void motionTelemetry(runtime, state.target.workspaceId, link, telemetry).catch((error: unknown) =>
            runtime.logger.warn("the motion controller's telemetry could not be taken in", { error: errorMessage(error) }),
          );
        },
        onAttached: (attached) => void sensorHubOf(runtime).then((hub) => hub.world.note({ kind: "controllerAttached", attached })),
        reconnectMs: MOTION_RECONNECT_MS,
        onDiagnostic: (message, fields) => runtime.logger.warn(message, fields),
        ...(options.motionBaud === undefined ? {} : { baud: options.motionBaud }),
      });
      motionLinks.set(runtime, link);
      // The head is a body of the agent: a version 3 controller is told what the agent is doing, where to attend
      // and whether it may move on its own (an older one hears none of it); quiet hours hold that motion.
      const detachHead = attachBoardBody(runtime, link);
      ensureQuietWatch(runtime, state.target.workspaceId);
      motionBodies.set(runtime, detachHead);
      registerMotionTools(runtime.tools, link, () =>
        runtime.devices
          .list()
          .some(
            (one) =>
              deviceMotions.get(runtime)?.movers.moving(one.id) === true &&
              controllerPathsOf(runtime, one).includes(options.motionController ?? ""),
          ),
      );
      void link
        .open()
        .catch((error: unknown) => runtime.logger.warn("the motion controller is not reachable yet", { error: errorMessage(error) }));
    }
    // A screen's board on a port of its own: a line of its own, held beside the motion controller's, and dropped and
    // opened again apart from it. It is offered no motion, and is told the agent's cues as a screen with no motors is.
    if (options.displayController !== undefined && !displayLinks.has(runtime)) {
      noteDisplayPort(runtime, options.displayController);
      const link = createMotionLink(options.displayController, {
        ...lineScreenOf(runtime, state, options.displayController, (reason) => requestShutdown(reason)),
        reconnectMs: MOTION_RECONNECT_MS,
        onDiagnostic: (message, fields) => runtime.logger.warn(message, fields),
        ...(options.displayBaud === undefined ? {} : { baud: options.displayBaud }),
      });
      displayLinks.set(runtime, { link, detach: attachBoardBody(runtime, link) });
      ensureQuietWatch(runtime, state.target.workspaceId);
      void link
        .open()
        .catch((error: unknown) => runtime.logger.warn("the screen's board is not reachable yet", { error: errorMessage(error) }));
    }
    // What the agent may ask of a screen: offered only while one that can show it is attached.
    const { workspaceId } = state.target;
    offerDisplayTools(runtime, {
      proposePreference: async (proposal) => await proposeDisplayPreference(runtime, workspaceId, proposal),
    });
    // What approved display preferences ask of the screens, kept current as memories change.
    keepDisplayPreferences(runtime, state.target.workspaceId);
    // Plugins' screens: attached now, and each after as its plugin starts.
    if (!pluginScreenBinds.has(runtime))
      pluginScreenBinds.set(
        runtime,
        bindPluginScreens(runtime, state, (reason) => requestShutdown(reason)),
      );
    // A spoken chat may look through a watched camera, and stop the motors, unless the workspace lists its own tools.
    setAttachedDeviceTools(runtime.tools, () => [
      ...(deviceCameraOf(runtime).attached || (listedCamerasOf.get(runtime) ?? 0) > 0 ? [CAMERA_LOOK_TOOL_ID] : []),
      ...(motionLinks.has(runtime) ? ["motion.stop"] : []),
      // Offered further only while a screen that can show them is attached.
      ...(displayQuestions.has(runtime) ? DISPLAY_TOOL_IDS : []),
      // What its screen has pages for.
      ...(runtime.devicePages.has(OWN_DEVICE) ? [PRICE_TOOL_ID, WEATHER_TOOL_ID, PAGES_TOOL_ID] : []),
      // Offered further only where the chat may read one.
      ...(runtime.devices.list().length > 0 ? [DEVICES_READ_TOOL_ID] : []),
      // Offered further only where a person named the home's sensors, and lets the device say something of them.
      ...(runtime.tools.has(HOME_TOOL_ID) ? [HOME_TOOL_ID] : []),
      // Offered further only in a home with a light or a plug.
      THINGS_TOOL_ID,
      THINGS_SET_TOOL_ID,
      THINGS_POWER_TOOL_ID,
    ]);
  } catch (error) {
    // Unpublish before releasing: a stale discovery record would send clients to
    // an endpoint that no longer exists. Release failures are reported but never
    // replace the startup error the caller needs to see.
    try {
      clearDiscovery(options.dataDirectory);
      clearToken(options.dataDirectory);
      namedEndpoints?.stop();
      namedOpened(undefined);
      for (const endpoint of deviceEndpoints()) endpoint?.clear();
    } catch (releaseError) {
      io.stderr(`could not remove IPC credentials: ${errorMessage(releaseError)}\n`);
    }
    for (const endpoint of deviceEndpoints()) await endpoint?.server.close().catch(() => {});
    if (bound !== undefined) {
      await bound.close().catch((closeError: unknown) => {
        io.stderr(`could not close the IPC endpoint: ${errorMessage(closeError)}\n`);
      });
    }
    await runtime.close().catch((closeError: unknown) => {
      io.stderr(`could not release the data directory: ${errorMessage(closeError)}\n`);
    });
    throw error;
  }
  const server: IpcServer = bound;

  emitJson(io, { serving: true, sessionId: runtime.ownerSession, endpoint });
  // Over SSH (a network logon) the pipe it just published refuses every client of this session: said now, not by each client.
  const unreachable = pipe ? servePipeWarning(windowsLogonFacts()) : undefined;
  if (unreachable !== undefined) runtime.logger.warn(unreachable);
  // Under a device's notify unit: READY=1 now, then WATCHDOG=1 at half its watchdog interval.
  startSystemdNotify({ env: process.env, onDiagnostic: (message, fields) => runtime.logger.warn(message, fields) }, state.shutdown.signal);
  // Its own memory, descriptors and children every 10 minutes (hourly on a device), in memory only, until shutdown begins.
  state.health.start(state.shutdown.signal);
  // Under a service unit with --log-dir: the output file it appends to is emptied past 16 MiB, now and hourly.
  startServiceOutputTrim(
    { env: process.env, every: runtime.every, onDiagnostic: (message, fields) => runtime.logger.warn(message, fields) },
    state.shutdown.signal,
  );
  // What Rhumb says of the models in use, now and daily, with RHUMB_KEY set: one log line, never a model change.
  // Not on a device: it runs local models only, and may be offline.
  if (!runtime.memoryProfile.deviceProfile) {
    startLifecycleSync(runtime.logger, (aborted) => syncRuntimeModelLifecycle(runtime, { signal: aborted }), state.shutdown.signal);
  }

  let resolveStopped: (outcome: ShutdownOutcome) => void = () => {};
  const stopped = new Promise<ShutdownOutcome>((resolve) => {
    resolveStopped = resolve;
  });

  // Every call gets the same promise, so a signal handler and a test cleanup that
  // race cannot both believe they performed the shutdown, and no caller can
  // observe "finished" while the first shutdown is still running.
  let inFlight: Promise<void> | undefined;

  const shutdown = (reason: string, deadlineMs?: number): Promise<void> => {
    if (inFlight !== undefined) return inFlight;
    const deadline = Math.min(options.drainDeadlineMs, deadlineMs ?? options.drainDeadlineMs);
    inFlight = (async () => {
      io.stderr(`shutting down: ${reason}\n`);
      let outcome: ShutdownOutcome = { clean: false, reason };
      const started = Date.now();
      const remaining = (): number => Math.max(0, deadline - (Date.now() - started));
      try {
        // Order matters: admission closes first, but attached clients
        // stay connected until the runs they watch have finished inside the
        // deadline and their final events have been flushed to them. Tearing the
        // connections down first would drop exactly those events.
        //
        // 1. Close admission — for every producer, not only IPC: a schedule fire,
        //    a chat message or a sweep that admitted during the drain would extend
        //    it, or start on a store being disposed. No new connections, and no
        //    new commands on the live ones.
        state.stopping = true;
        state.shutdown.abort();
        runtime.admissions.close();
        await server.closeListener();
        namedEndpoints?.stop();
        for (const endpoint of deviceEndpoints()) await endpoint?.server.closeListener();
        clearDiscovery(options.dataDirectory);
        // A command that now finds the directory held does not wait for this owner to answer.
        markStopping(options.dataDirectory, ownership);
        // The cookie is ephemeral: never leave it behind for a successor process.
        clearToken(options.dataDirectory);
        for (const endpoint of deviceEndpoints()) endpoint?.clear();
        // The motors stop before anything else winds down, and no turn still draining moves them again.
        // The head is told the agent sleeps, so it parks and relaxes, before its line closes.
        embodimentOf(runtime).dispatch({ kind: "sleep", on: true });
        motionBodies.get(runtime)?.();
        quietWatchStops.get(runtime)?.();
        quietWatchStops.delete(runtime);
        motionLinks.get(runtime)?.close();
        deviceMotions.get(runtime)?.bodies.close();
        displayLinks.get(runtime)?.detach();
        displayLinks.get(runtime)?.link.close();
        pluginScreenBinds.get(runtime)?.();
        pluginScreenBinds.delete(runtime);
        osProbesOf(runtime)?.stop();
        deviceQoses.get(runtime)?.stop();
        clearInterval(heldRescoring.get(runtime));
        // How old its figures are is told by the owner's clock, so before that is put back.
        await withDeadline(
          Promise.all([lastValuesOwned.get(runtime)?.stop(), faultsOwned.get(runtime)?.stop()]).then(() => undefined),
          remaining(),
        );
        // The stepped time is the process's: the next owner in it starts from real time. The folder keeps the step.
        if (simulatedClockFolders.has(runtime)) OWNER_TIME.reset();
        await withDeadline(homeHistories.get(runtime)?.stop() ?? Promise.resolve(), remaining());
        await withDeadline(homeThings.get(runtime)?.power.stop() ?? Promise.resolve(), remaining());
        // 2. Let the admissions already running finish, publishing their ends.
        //    Any still running at the deadline are aborted, so they end — with an
        //    `ABORTED` failure an attached client sees — rather than run on
        //    against a store being disposed.
        const drained = await runtime.admissions.idle(remaining());
        if (!drained) {
          const aborted = runtime.abortRegistry.abortAll(new Error("the owner is shutting down"));
          io.stderr(`drain deadline passed with admissions running; aborted ${aborted}\n`);
          await runtime.admissions.idle(ABORT_GRACE_MS);
        }
        // 3. Dispose the runtime under its own deadline, as it always had: a turn
        //    that used the drain's time must not also cost disposal its budget.
        const report = await withDeadline(runtime.close(), deadline);
        if (report === "timeout") {
          // The exit code is the only signal a service manager is guaranteed to
          // read, so an abandoned drain must not look like a clean stop. Forcing
          // termination itself belongs to the supervisor; this process
          // reports honestly and lets the event loop drain.
          io.stderr(`drain exceeded ${deadline}ms; the runtime was not disposed cleanly\n`);
          outcome = { clean: false, reason: `drain exceeded ${deadline}ms` };
        } else if (!report.clean) {
          io.stderr("runtime disposal reported failures during shutdown\n");
          outcome = { clean: false, reason: "disposal failed" };
        } else if (!drained) {
          // Work was cut off: not a clean stop, however tidy the disposal was.
          outcome = { clean: false, reason: "admissions were cut off at the drain deadline" };
        } else {
          outcome = { clean: true, reason };
        }
      } catch (error) {
        // A rejection here must not become an unhandled rejection inside a signal
        // handler: that kills the process with a stack trace and leaves `stopped`
        // pending forever.
        io.stderr(`shutdown failed: ${errorMessage(error)}\n`);
        outcome = { clean: false, reason: "shutdown failed" };
      } finally {
        // 4. Flush what the connections still hold, then end them — always, even
        // after a failed disposal, so no connection outlives the owner.
        try {
          await Promise.all([
            server.drain(Math.max(remaining(), ABORT_GRACE_MS)),
            ...deviceEndpoints().map((endpoint) => endpoint?.server.drain(Math.max(remaining(), ABORT_GRACE_MS))),
          ]);
          await Promise.all([server.close(), ...deviceEndpoints().map((endpoint) => endpoint?.server.close())]);
        } catch (error) {
          io.stderr(`could not close the IPC endpoint: ${errorMessage(error)}\n`);
        }
        resolveStopped(state.resetRequested ? { ...outcome, reset: true } : outcome);
      }
    })();
    return inFlight;
  };
  requestShutdown = (reason: string): void => {
    void shutdown(reason);
  };

  return { runtime, server, stopped, shutdown };
}

/**
 * The commands `dispatchCommand` below actually implements.
 *
 * Kept beside the switch it describes so the two are read together; the
 * handshake advertises this set rather than the whole contract.
 */
const DISPATCHED_IPC_COMMANDS = [
  "artifacts",
  "tasks",
  "cancel",
  "recover",
  "doctor",
  "approvals",
  "shutdown",
  "subscribe",
  "unsubscribe",
  "abort",
  "approve",
  "review",
  "run",
  "agents",
  "models",
  "router",
  "credentials",
  "channels",
  "ui-preferences",
  "projects",
  "reports",
  "schedules",
  "routines",
  "search",
  "plugins",
  "mcp",
  "apps",
  "reply",
  "system-prompt",
  "permissions",
  "workspace-settings",
  "center",
  "memory",
  "skills",
  "reminders",
  "heartbeat",
  "ideas",
  "onboarding",
  "browser",
  "chat-context",
  "chats",
  "browser-live",
  "reset-instance",
  "plugin-commands",
  "folder",
  "browse",
  "device",
  "display",
  "inspect",
  "people",
  "sign-in",
  "hub",
  "door",
  "hardware",
  "things",
  "catalogue",
] as const;

/** What the dispatcher keeps across requests, for the owner's lifetime. */
interface DispatchState {
  /** The model connections the command line configured, whole: a device's reply wait reads one (`localReplyWithinMs`). */
  readonly startupConnections: readonly ProviderConnection[];
  /** When this owner started, in ms: it knows nothing that a device said before. */
  readonly startedMs: number;
  /** Set once shutdown begins: no new command is started after it. */
  stopping: boolean;
  /** A device owner's log of its spoken turns' stages (`stages.jsonl` in its state folder), set once it opens. */
  deviceStages?: (stages: DeviceStagesLine) => void;
  /** A device owner's log of its sensor decisions (`decisions.jsonl` in its state folder), set once it opens. */
  deviceDecisions?: (line: SensorDecisionLine) => void;
  /** Where requests came from, and which the person dismissed (`deviceDirectionsLog`): what a learned sector comes from. */
  deviceDirections?: ReturnType<typeof deviceDirectionsLog>;
  /** A device owner's sensor weights with what it learned (`learned.json` in its state folder), set once it opens. */
  deviceLearned?: (localHour: number) => Promise<SensorWeights>;
  /** Keeps a device owner's mute switch and sensor pause in its state folder (`DEVICE_MUTE_FILE`), set once it opens. */
  saveSwitches?: (switches: DeviceSwitches) => Promise<void>;
  /** Who is signed in, whether the household reaches Tavi, and the commands about both: open from the start while the hub is on. */
  accounts?: Accounts;
  /** The door for the home's boards, opened by the first command about it: `tavi door serve` asks as it starts. */
  door?: Promise<Door>;
  /** Joins units that are on the home network, counts the wrong codes each was given, and keeps those that ask to be added. */
  joiner?: Promise<UnitJoiner>;
  /** The endpoints of the devices served by name, once each was opened or could not be; none when the owner did not start. */
  namedEndpoints?: Promise<NamedEndpoints | undefined>;
  /** Opens them once, for the first command about them: set before the endpoint takes a request. */
  openAccounts?: () => Promise<Accounts>;
  /** Set by `reset-instance`: the stop that follows hands the directory back to be reset. */
  resetRequested: boolean;
  /** Aborted as shutdown begins, so a waiting `center watch` answers rather than holding the drain up. */
  readonly shutdown: AbortController;
  /** The owner's health samples: `doctor` reports their trend and the Command Center warns on sustained growth. */
  readonly health: HealthWatch;
  /**
   * The model target resolved at startup, with the flags it was resolved
   * from: what `liveTarget` resolves the target the owner runs now from.
   */
  readonly target: OwnerModelTarget;
  /** The connections the owner was launched with: their credentials stay with their origins. */
  readonly startupProviders: readonly { readonly baseUrl: string; readonly credentialRef: string }[];
  /** The references the owner's launcher bound. */
  readonly launcherBindings: readonly string[];
  /** References an attached client wrote a value to through this owner. */
  readonly credentialsWritten: Set<string>;
  /**
   * Conversations on a local connection an IPC run is being admitted under,
   * by `connectionId\0conversationId`, with the principal it is for: held
   * until the conversation is recorded, so two principals' runs under one
   * operation key cannot both take it.
   */
  readonly conversationHolds: Map<string, string>;
  /** Tasks whose rounds an IPC run's `"approve"`/`"deny"` loop answers here. */
  readonly answeringRuns: AnsweringRuns;
  /**
   * Per connection, the bus subscription behind each transport subscription.
   *
   * The transport owns the outbound budget and the bus owns the ring cursor;
   * releasing one without the other leaks the other. Keyed by the transport's
   * id — the only one a client ever sees — and released on `unsubscribe`, on a
   * transport drop, on a failed delivery and when the connection closes.
   */
  readonly busSubscriptions: WeakMap<IpcConnection, Map<string, RunEventSubscription>>;
  /** Whose each of those is, while somebody may be taken out of the chat it follows. */
  readonly followers: ChatFollowers;
  /**
   * Per connection, the picker tokens `browse` issued on it: a
   * token is redeemed only on the connection it was issued on, and goes with
   * the connection.
   */
  readonly folderPicks: WeakMap<IpcConnection, FolderPicks>;
  /** Per connection, the attachment uploads under way: dropped, zeroed, when it closes. */
  readonly uploads: WeakMap<IpcConnection, AttachmentUploads>;
  /** Per connection, the device turns' subscriptions whose turn is over, still held by the transport until the next. */
  readonly spokenEnded: WeakMap<IpcConnection, Set<string>>;
  /**
   * The approvals sent on a device turn's subscription, on any connection, so
   * a reconnected sidecar may still answer one: `device decide` answers these
   * and no other.
   */
  readonly deviceAsked: Set<string>;
}

/** Each device an owner serves by name, by its id: what it senses is kept by it. */
const servedDevices = new WeakMap<TaviRuntime, Map<string, ServedDevice>>();

/** The connections a named device's endpoint took, and whose: nothing a sidecar sends can claim to be another device. */
const namedConnections = new WeakMap<IpcConnection, ServedDevice>();

/** The connection each device served by name watches on last. */
const watchedOn = new WeakMap<ServedDevice, IpcConnection>();

/** What `device` was told by a source of its that is none of `here` is no longer so: its board, or all of it, is away. The last it said is kept. */
function letGoOfSources(device: ServedDevice, here: readonly (string | undefined)[]): void {
  const handle = device.record()?.handle;
  const world = loadedSensorHub(device)?.world;
  if (handle === undefined || world === undefined || here.includes(undefined)) return;
  const kept = new Set(here.map((part) => sourceOf(handle, part)));
  const { live, stale } = world.snapshot().sources;
  world.down([...live, ...stale].filter((source) => !kept.has(source)));
  // One that was replaced may have said something more until it was let go, which it is now.
  const replaced = [...(replacedSources.get(device) ?? [])].filter((source) => !kept.has(source));
  world.forget(replaced);
  for (const source of replaced) replacedSources.get(device)?.delete(source);
}

/** The home's sensors as each owner's person named them, while `tavi.sensors` is on: whose readings are the home's too. */
const namedHomes = new WeakMap<TaviRuntime, HomePlaces>();

/** What each owner's home is told of the boards of its devices. */
const homeBoards = new WeakMap<TaviRuntime, BoardSensors>();
function homeBoardsOf(runtime: TaviRuntime): BoardSensors {
  const made =
    homeBoards.get(runtime) ??
    boardSensors({
      home: () => namedHomes.get(runtime),
      known: async (id) => {
        const device = runtime.devices.get(id);
        if (device === undefined) return undefined;
        const [approved, changedStates, settings] = await Promise.all([
          approvedOf(runtime.devices, device),
          changedStatesOf(runtime.devices, device),
          settingsOf(runtime).standing(device),
        ]);
        return { approved, changedStates, settings };
      },
      ledger: async () => (await sensorHubOf(runtime)).home,
      onState: () => offerSnapshotTool(runtime),
      monotonicMs,
      warn: (message, fields) => runtime.logger.warn(message, fields),
    });
  homeBoards.set(runtime, made);
  return made;
}

/**
 * Which doors and alarms the devices have that an owner found as it started: known before anybody is told how they are.
 * Rejects where that of one cannot be read, and reads it again when it is next asked for.
 */
const homeKnown = new WeakMap<TaviRuntime, Promise<readonly boolean[]>>();
async function homeKnownOf(runtime: TaviRuntime): Promise<void> {
  const boards = homeBoardsOf(runtime);
  const known = homeKnown.get(runtime) ?? Promise.all(runtime.devices.list().map(async ({ id }) => await boards.described(id)));
  homeKnown.set(runtime, known);
  if ((await known).every(Boolean)) return;
  if (homeKnown.get(runtime) === known) homeKnown.delete(runtime);
  throw new TaviError("UNAVAILABLE", "what a device of the home watches could not be read");
}

/** Whether what a device reported was believed, whatever came of it: one that no rule answers is still so. */
const wasTaken = (result: DeviceSensorResult): boolean =>
  result.kind !== "ignored" || !["flooded", "unknown-kind", "bad-data"].includes(result.reason);

/** Of each device, the sources whose board was taken out or replaced, until that one is let go. */
const replacedSources = new WeakMap<ServedDevice, Set<string>>();

/**
 * Forgets what a board said that was taken out, or that another took the place of, whatever that one is called; and, of one
 * whose new firmware makes another thing of a reading or a sensor, what was said of the old one.
 */
function forgetBoardsGone(runtime: TaviRuntime): () => void {
  // One that says nothing from the start is not heard, and is not to be missed for that.
  // What could not be read was logged, and is read again once the heartbeat asks.
  homeKnownOf(runtime).catch(() => undefined);
  const boardsOf = new Map(runtime.devices.list().map(({ id, parts }) => [id, parts]));
  return runtime.devices.onChange(({ kind, device }) => {
    const { id, handle, parts } = device;
    const gone = (boardsOf.get(id) ?? []).filter((was) => !parts.some(({ part, addedAt }) => part === was.part && addedAt === was.addedAt));
    boardsOf.set(id, parts);
    if (kind === "removed") runtime.deviceCatalogs.forget(id);
    else for (const { part } of gone) runtime.deviceCatalogs.forget(id, part);
    void homeBoardsOf(runtime).described(
      id,
      gone.map(({ part }) => part),
    );
    const served = servedDevices.get(runtime)?.get(id);
    if (served === undefined) return;
    if (device.manifests.some(({ approved, waiting }) => approved !== null && waiting !== null))
      void Promise.all([changedReadingsOf(runtime.devices, device), changedStatesOf(runtime.devices, device)]).then(
        ([readings, states]) => {
          for (const [reported, named, changed] of [
            ["device.reading", "reading", readings],
            ["device.state", "state", states],
          ] as const)
            for (const [part, ids] of changed) {
              const from = sourceOf(handle, part ?? undefined);
              loadedSensorHub(served)?.world.forgetReports(
                ({ kind, source, data }) =>
                  kind === reported &&
                  (source === from || (part === null && source.startsWith(`${from}/`))) &&
                  ids.has(String(data[named])),
              );
            }
        },
        (error: unknown) => runtime.logger.warn("a device's new description could not be read", { device: id, error: errorMessage(error) }),
      );
    if (gone.length === 0) return;
    const sources = gone.map(({ part }) => sourceOf(handle, part));
    replacedSources.set(served, new Set([...(replacedSources.get(served) ?? []), ...sources]));
    loadedSensorHub(served)?.world.forget(sources);
  });
}

/** How the doors and the alarms of `device` are now, as the home has them. */
const statesOn = (runtime: TaviRuntime, id: string, approved: AskedDevice["approved"]): readonly StateNow[] =>
  statesNow(id, { approved }, namedHomes.get(runtime), loadedSensorHub(runtime)?.home, Date.now());

/** What the sources of device `id` last said since the owner started. */
function saidInMemory(runtime: TaviRuntime, id: string): readonly LastReport[] {
  const served = servedDevices.get(runtime)?.get(id);
  return (served === undefined ? undefined : loadedSensorHub(served))?.world.last() ?? [];
}

/** What each owner keeps of the devices that come and go. */
const lastValuesOwned = new WeakMap<TaviRuntime, LastValues>();
function lastValuesOf(runtime: TaviRuntime): LastValues {
  const made =
    lastValuesOwned.get(runtime) ??
    lastValues({
      registry: runtime.devices,
      kept: runtime.store.asPort().repositories.deviceLast,
      heard: (id) => saidInMemory(runtime, id),
      now: () => runtime.clock.now(),
      warn: (message, fields) => runtime.logger.warn(message, fields),
    });
  lastValuesOwned.set(runtime, made);
  return made;
}

/** What each owner knows of the faults its devices say they have. */
const faultsOwned = new WeakMap<TaviRuntime, DeviceFaults>();
function faultsOf(runtime: TaviRuntime): DeviceFaults {
  const made =
    faultsOwned.get(runtime) ??
    deviceFaults({
      registry: runtime.devices,
      kept: runtime.store.asPort().repositories.deviceFaults,
      now: () => runtime.clock.now(),
      critical: (id) => {
        whoeverReads(runtime, id).then(
          (people) => {
            for (const principalId of people)
              runtime.heartbeat.host()?.wake(DEFAULT_WORKSPACE_ID, principalId, { reason: "fault", mode: "now" });
          },
          (error: unknown) =>
            runtime.logger.warn("a device's new fault could not wake the heartbeat", { device: id, error: errorMessage(error) }),
        );
      },
      warn: (message, fields) => runtime.logger.warn(message, fields),
    });
  faultsOwned.set(runtime, made);
  return made;
}

/**
 * The people who may read device `id`, whose heartbeats look at once where it says something critical. Not those who hear of its
 * faults alone: they are told the day, and a word at once would say the hour. Their next look has it.
 */
async function whoeverReads(runtime: TaviRuntime, id: string): Promise<readonly string[]> {
  const { people, permits } = runtime.store.asPort().repositories;
  const holders = await permitsOf({ people, permits }, runtime.devices.list(), { id, hasFaults: false });
  return holders.flatMap(({ holder, can }) => (holder.kind === "person" && can.includes("read") ? [holder.id] : []));
}

/** `device` as it is asked after: what it last said, and what is approved of it. */
async function askedAfter(runtime: TaviRuntime, device: DeviceRecord): Promise<AskedDevice> {
  const approved = await approvedOf(runtime.devices, device);
  return {
    device,
    last: await lastValuesOf(runtime).withKept({ device, last: saidInMemory(runtime, device.id), approved }),
    approved,
    catalogs: runtime.deviceCatalogs.of(device.id),
  };
}

/** When the devices are looked at now, and since when they could have been heard. */
const listenedOf = async (runtime: TaviRuntime, state: DispatchState): Promise<Listened> => ({
  nowMs: Date.parse(runtime.clock.now()),
  heardSinceMs: (await doorOf(runtime, state)).heardSince(),
  startedMs: state.startedMs,
});

/** The same, with which of its boards are connected now, and when each was last heard. */
async function watchedNow(runtime: TaviRuntime, state: DispatchState, device: DeviceRecord): Promise<WatchedDevice> {
  const door = await doorOf(runtime, state);
  const asked = await askedAfter(runtime, device);
  const faults = await faultsOf(runtime).of(device, asked.approved);
  return {
    ...asked,
    device,
    ...definedOnly({ faults }),
    states: statesOn(runtime, device.id, asked.approved),
    health: door.healthOf(device.id),
    connected: (await state.namedEndpoints)?.has(device.id) === true && runtime.deviceCards.watched(device.id),
    changedTools: await changedToolsOf(runtime.devices, device),
    heardAt: (part) => door.heardAt(device.id, part),
  };
}

/** Opens an endpoint for each device served by name, now and whenever one is added. */
async function openNamedDevices(
  runtime: TaviRuntime,
  dataDirectory: string,
  onRequest: (
    device: ServedDevice,
    request: Parameters<Parameters<typeof openDeviceEndpoint>[0]["onRequest"]>[0],
  ) => ReturnType<Parameters<typeof openDeviceEndpoint>[0]["onRequest"]>,
  ownership: OwnershipProof,
  onServed: (id: string) => void,
): Promise<NamedEndpoints> {
  const { devices, logger } = runtime;
  forgetBoardsGone(runtime);
  lastValuesOf(runtime);
  faultsOf(runtime);
  clearHeldAnew(runtime);
  return await openNamedEndpoints(
    devices,
    async (id) => {
      const device = serveNamedDevice(devices, dataDirectory, id, (error) =>
        logger.warn("a device's mute switch could not be read: muted until the switch is set again", {
          device: id,
          error: errorMessage(error),
        }),
      );
      const served = servedDevices.get(runtime) ?? new Map<string, ServedDevice>();
      servedDevices.set(runtime, served.set(id, device));
      onServed(id);
      return await openDeviceEndpoint({
        directory: namedDeviceFolder(dataDirectory, id),
        dataDirectory,
        ownership,
        sessionId: runtime.ownerSession,
        startedAt: runtime.clock.now(),
        onRequest: async (request) => await onRequest(device, request),
        onDiagnostic: (message, fields) => logger.warn(message, fields),
      });
    },
    (message, fields) => logger.warn(message, fields),
  );
}

/** The device protocol a named device is asked on its own screen from (`device.card`). */
const CARDS_SINCE = 13;
/** The one it is asked to do something from (`device.say`, `device.show`). */
const CALLS_SINCE = 15;
/** The one it is told of the home's sensors from (`device.home`). */
const HOME_SINCE = 16;
/** The one it is told of the pages that a person asked it for from (`device.pages`, `device.fill`). */
const PAGES_SINCE = 17;

/** What lets go of all that a named device's watch on a connection holds. */
const namedWatchOf = new WeakMap<object, () => void>();
/** How to have a device served by name end what it says, on each connection that watches for it. */
const namedHushOf = new WeakMap<ServedDevice, Set<() => void>>();

/** Who is told of the devices that another may reach, of each owner: read again when a person lets it something, or no more. */
const peersToldOf = new WeakMap<TaviRuntime, Set<() => Promise<void>>>();
/** One device's others are read after another's: any change is told to all, and all at once are more than the store takes. */
const peersInTurn = new WeakMap<TaviRuntime, SerialLock>();
/**
 * The connections of named devices are taken in one after another: every device of a home is back at the same moment once
 * the owner has started again, and what each is looked up by would be more than the database takes at once.
 */
const arrivalsInTurn = new WeakMap<TaviRuntime, SerialLock>();
function takenInTurn(runtime: TaviRuntime): SerialLock {
  const lock = arrivalsInTurn.get(runtime) ?? serialLock();
  arrivalsInTurn.set(runtime, lock);
  return lock;
}
const peersMayDiffer = (runtime: TaviRuntime): void => peersToldOf.get(runtime)?.forEach((again) => void again());

/** What each owner remembers of the home's readings. */
const homeHistories = new WeakMap<TaviRuntime, HomeHistory>();
function homeHistoryOf(runtime: TaviRuntime): HomeHistory {
  const made =
    homeHistories.get(runtime) ??
    createHomeHistory({
      store: runtime.store.asPort().repositories.homeHistory,
      recorder: async () => {
        const [{ recorder }, { joinedStretches }] = await Promise.all([sensorHubOf(runtime), import("@tavi/sensors")]);
        return { recorder, joinedStretches };
      },
      warn: (message, fields) => runtime.logger.warn(message, fields),
    });
  homeHistories.set(runtime, made);
  return made;
}

/** The rooms that are somebody else's than whoever the device answers as. */
function closedTo(runtime: TaviRuntime, deviceId: string): ReadonlySet<string> {
  const [home, holder, { isAdmin, isHere }] = [wholeHomes.get(runtime), runtime.holders.of(deviceId), runtime.atHome()];
  if (home === undefined || (holder !== undefined && isAdmin(holder))) return new Set();
  return closedRooms(home, holder ?? HOUSEHOLD_PRINCIPAL_ID, isHere);
}
/** And the home as its screen may have it. */
function homeOn(runtime: TaviRuntime, deviceId: string): Home | undefined {
  const home = wholeHomes.get(runtime);
  return home === undefined ? undefined : withoutRooms(home, closedTo(runtime, deviceId));
}

/** The lights of the room that the device stands in. */
function lightsBeside(runtime: TaviRuntime, deviceId: string): Pick<DeviceHome, "lights" | "lightsIn"> {
  const home = homeOn(runtime, deviceId);
  return home === undefined ? {} : lightsIn(homeThingsOf(runtime).things, home, runtime.devices.get(deviceId)?.area ?? undefined);
}

/** What the screens of each owner's devices show of the home's sensors. */
const homeScreens = new WeakMap<TaviRuntime, HomeScreens>();
function homeScreensOf(runtime: TaviRuntime): HomeScreens {
  const made =
    homeScreens.get(runtime) ??
    createHomeScreens({
      devices: runtime.devices,
      sensors: async () => {
        const [hub, draws] = await Promise.all([sensorHubOf(runtime), import("@tavi/sensors")]);
        return { ledger: homeThingsOf(runtime).rooms.over(hub.home), draws };
      },
      history: {
        stretches: async (workspaceId, of, ...since) =>
          of.is === HOME_POWER
            ? await homeThingsOf(runtime).rooms.stretches(workspaceId, of.sensor, ...since)
            : await homeHistoryOf(runtime).stretches(workspaceId, of, ...since),
      },
      zoneOf: async (workspaceId) => await deviceReader(runtime).zoneOf(workspaceId),
      quietHoursOf: async (workspaceId) => await deviceQuietHoursOf(runtime, workspaceId),
      closedTo: (deviceId) => closedTo(runtime, deviceId),
      things: {
        lights: (deviceId) => lightsBeside(runtime, deviceId),
        power: (deviceId, used) => {
          const home = homeOn(runtime, deviceId);
          return home === undefined ? {} : powerShown(home, homeThingsOf(runtime).power.watts, used);
        },
        used: async (deviceId, workspaceId) => {
          const { home: { today, usual } = {} } = await powerNow(runtime, workspaceId, homeOn(runtime, deviceId));
          return definedOnly({ today, usual });
        },
        onChange: (listener) => void homeThingsOf(runtime).things.onChange(listener),
      },
      warn: (message, fields) => runtime.logger.warn(message, fields),
    });
  homeScreens.set(runtime, made);
  return made;
}

/** The home's readings that somebody looks at on the screens of each owner's devices, or asks for. */
const homeLives = new WeakMap<TaviRuntime, HomeLive>();
function homeLiveOf(runtime: TaviRuntime): HomeLive {
  const made =
    homeLives.get(runtime) ??
    createHomeLive({
      reads: createReads({ now: () => runtime.clock.now() }),
      lookedAt: homeScreensOf(runtime).lookedAt,
      heardAt: homeScreensOf(runtime).heardAt,
      refresherOf: async (sensor) => await (await import("../features/device/home-part.js")).refresherOf(runtime.devices, sensor),
      call: async (refresher) => await runtime.deviceCalls.call({ ...refresher, input: {}, key: randomUUID() }),
      missed: (sensor, error) =>
        runtime.logger.warn("what measures a sensor of a device now is not known", {
          deviceId: deviceOfSensor(sensor),
          reason: errorMessage(error),
        }),
      now: () => Date.parse(runtime.clock.now()),
    });
  homeLives.set(runtime, made);
  return made;
}

/** The home as a device that speaks `protocolVersion` is told of it. */
const homeIn = (protocolVersion: number, home: DeviceHome): DeviceHome => {
  const its = protocolVersion < HOME_THINGS_SINCE ? withoutThings(home) : home;
  return protocolVersion < OTHERS_SINCE ? withoutOthers(its) : its;
};

/** A named device's watch: what the owner has to tell it (`device.notice`, `device.live`, `device.home`, `device.card`) and have it do (`device.say`, `device.show`), and the pictures its own chat asks for. */
function watchNamedDevice(
  runtime: TaviRuntime,
  connection: IpcConnection,
  requestId: string,
  deviceId: string,
  workspaceId: string,
  protocolVersion: number,
  /** Whether the device said it has a screen for cards. */
  screen: () => boolean,
  /** And one with the pages of a home's sensors. */
  pages: () => boolean,
  /** And with those of what the home draws and of the lights of its room. */
  lights: () => boolean,
  /** How many things a page of its screen has room for, where it has pages for what is asked. */
  holds: () => number | undefined,
  camera: DeviceCamera,
  /** The cameras it holds: undefined, the one that has no name of its own (`DEFAULT_CAMERA_ID`). */
  cameras: readonly DeviceWatchedCamera[] | undefined,
  look: (device: DeviceRecord) => Promise<WatchedDevice>,
): { readonly subscriptionId: string } {
  const subscriptionId = prefixedId("sub");
  // A connection watches once, as the owner's own device does.
  const earlier = cameraWatchOf.get(connection);
  if (earlier !== undefined) connection.dropSubscription(earlier);
  let sequence = 0;
  const envelope = () => {
    sequence += 1;
    return {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      epoch: "device",
      sequence,
      runId: "device",
      attemptId: "device",
      at: runtime.clock.now(),
    } as const;
  };
  // Before the earlier watch is let go, so that what the device was asked on it goes on.
  const stopCalls =
    protocolVersion < CALLS_SINCE
      ? undefined
      : runtime.deviceCalls.watch(deviceId, (ask) => connection.sendEvent(subscriptionId, { ...envelope(), ...ask }));
  // Dropped so, it is not told that it was.
  namedWatchOf.get(connection)?.();
  // The first is sent once what there is has been read, by when the watch's answer is out; the transport holds one that is not.
  const releases: (() => void)[] =
    protocolVersion < 12
      ? []
      : [
          runtime.deviceNotices.watch(deviceId, workspaceId, (notice) =>
            connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.notice", ...notice }),
          ),
          runtime.deviceLive.watch(deviceId, workspaceId, (numbers) =>
            connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.live", numbers: [...numbers] }),
          ),
          ...(protocolVersion < CARDS_SINCE
            ? []
            : [
                runtime.deviceCards.watch(deviceId, workspaceId, screen, (card) =>
                  connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.card", ...card }),
                ),
              ]),
          ...(protocolVersion < HOME_SINCE
            ? []
            : [
                homeScreensOf(runtime).watch(
                  deviceId,
                  workspaceId,
                  (home) =>
                    connection.sendEvent(subscriptionId, {
                      ...envelope(),
                      kind: "device.home",
                      ...homeIn(protocolVersion, home),
                    }),
                  {
                    has: (page) => (isThingPage(page) ? protocolVersion >= HOME_THINGS_SINCE && lights() : pages()),
                    open: (page) =>
                      connection.sendEvent(subscriptionId, {
                        ...envelope(),
                        kind: "device.page",
                        ...(protocolVersion < OTHERS_SINCE ? pageWithoutOthers(page) : page),
                      }),
                  },
                ),
              ]),
          ...(protocolVersion < PAGES_SINCE
            ? []
            : [
                runtime.devicePages.watch(deviceId, workspaceId, {
                  holds,
                  by: connection,
                  pages: (list) => connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.pages", ...list }),
                  fill: (fill) => connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.fill", fill }),
                }),
                homeLiveOf(runtime).watch(deviceId, workspaceId, connection),
              ]),
          ...(protocolVersion < MANIFESTS_SINCE
            ? []
            : [
                watchName(
                  runtime.devices,
                  deviceId,
                  (named) => connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.named", ...named }),
                  (error) => runtime.logger.warn("a device could not be told what it is called", { deviceId, error: errorMessage(error) }),
                ),
              ]),
        ];
  if (protocolVersion >= CALLS_SINCE) {
    const { devices, logger } = runtime;
    releases.push(settingsOf(runtime).watch(deviceId, (ask) => connection.sendEvent(subscriptionId, { ...envelope(), ...ask })));
    const told = peersToldOf.get(runtime) ?? new Set();
    peersToldOf.set(runtime, told);
    const inTurn = peersInTurn.get(runtime) ?? serialLock();
    peersInTurn.set(runtime, inTurn);
    releases.push(
      watchTold(
        async () =>
          await inTurn(
            async () =>
              await peersOf(
                {
                  registry: devices,
                  repositories: runtime.store.asPort().repositories,
                  look: async (id) => {
                    const other = devices.get(id);
                    return other === undefined ? undefined : await look(other);
                  },
                },
                deviceId,
              ),
          ),
        (again) => {
          told.add(again);
          // Whoever changed something does not wait for it.
          const stop = devices.onChange(() => void again());
          return () => {
            told.delete(again);
            stop();
          };
        },
        (peers) => connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.peers", peers }),
        (error) => logger.warn("a device could not be told which others it may reach", { deviceId, error: errorMessage(error) }),
      ),
    );
  }
  const ask: CaptureRequest = (captureId, capture) =>
    connection.sendEvent(subscriptionId, { ...envelope(), kind: "camera.capture", captureId, ...capture });
  const device = namedConnections.get(connection);
  const hushes = device === undefined ? undefined : (namedHushOf.get(device) ?? new Set<() => void>());
  if (device !== undefined && hushes !== undefined) namedHushOf.set(device, hushes);
  const hush = (): void => {
    connection.sendEvent(subscriptionId, {
      ...envelope(),
      kind: "device.effect",
      text: "",
      lang: DEFAULT_LOCALE,
      effects: [{ kind: "interrupt" }],
    });
  };
  hushes?.add(hush);
  const release = (): void => {
    for (const stop of releases) stop();
    stopCalls?.();
    camera.detach(ask);
    hushes?.delete(hush);
  };
  connection.createSubscription({ subscriptionId, requestId, onDropped: release });
  // A closed connection drops its subscriptions without `onDropped`.
  connection.onClose(release);
  if (cameras?.length !== 0) camera.attach(ask, cameras);
  cameraWatchOf.set(connection, subscriptionId);
  namedWatchOf.set(connection, release);
  return { subscriptionId };
}

/** The find-or-open of each person's sensor chat, and of each named device's chat, running: the next waits its turn. */
const sensorChatOpening = new Map<string, Promise<unknown>>();

/** What finding, titling and keeping the chat of a device served by name needs of the owner. */
function deviceChatDependencies(runtime: TaviRuntime, workspaceId: string): DeviceChatDependencies {
  const { repositories } = runtime.store.asPort();
  return {
    tasks: repositories.tasks,
    rename: async (input) => await repositories.taskSummaries.rename(input),
    quietAfter: async (taskId) => {
      const idleMs = voiceSessionIdleMsOf((await repositories.workspaceSettings.get(workspaceId)).settings);
      const last = idleMs <= 0 ? undefined : await repositories.tasks.latestAdmission(taskId);
      // A turn that runs, is being stopped or waits for the person: the chat is in use, however long that takes.
      if (last === undefined || last.result === null || last.result.status === "waiting") return undefined;
      return Date.parse(runtime.clock.now()) - Date.parse(last.updatedAt) >= idleMs ? last.admissionId : undefined;
    },
    beginAfresh: async (taskId, after) => await runtime.workflow?.beginAfresh?.({ taskId, after }),
    warn: (message, fields) => runtime.logger.warn(message, fields),
  };
}

/** What a device is had to do, with the screens that the owner draws for it among those that show something. */
const callsWithScreens = (runtime: TaviRuntime): Pick<DeviceCalls, "say" | "show" | "call"> => ({
  say: runtime.deviceCalls.say,
  call: runtime.deviceCalls.call,
  show: async (call) =>
    await runtime.deviceCalls.show({
      ...call,
      draw: () => {
        const device = servedDevices.get(runtime)?.get(call.deviceId);
        if (device === undefined) return false;
        // Who let it be shown there let whoever stands there read it: of its label, only where it came from is told.
        const label = call.tainted === true ? { ...TRUSTED_PUBLIC, integrity: "untrusted" as const } : TRUSTED_PUBLIC;
        return namedScreensOf(runtime, device).show({ title: call.text, seconds: SHOWN_SECONDS }, label)["shown"] === true;
      },
    }),
});

/** Has a chat go on as a new one would, as its person asked; false while something runs or waits there. */
async function beginChatAfresh(runtime: TaviRuntime, taskId: string): Promise<boolean> {
  const { workflow } = runtime;
  if (workflow?.beginAfresh === undefined) throw new TaviError("UNSUPPORTED", "This owner cannot start a chat afresh");
  const last = await runtime.store.asPort().repositories.tasks.latestAdmission(taskId);
  // Nothing was said there yet: it is as new as it can be.
  return last === undefined || (await workflow.beginAfresh({ taskId, after: last.admissionId }));
}

/** The chat that a device speaks in for whom it answers as now, if anything was said to it since that is so. */
async function chatOfDevice(runtime: TaviRuntime, workspaceId: string, deviceId: string): Promise<string | undefined> {
  const device = servedDevices.get(runtime)?.get(deviceId);
  const principalId = runtime.holders.of(deviceId);
  return device === undefined || principalId === undefined
    ? undefined
    : await deviceChatOf(deviceChatDependencies(runtime, workspaceId), device, workspaceId, principalId);
}

/** The devices served by name, as the chats write to them and they to chats. */
function chatsOfDevices(runtime: TaviRuntime, workspaceOf: () => string): DeviceChats {
  const { repositories } = runtime.store.asPort();
  const chatOf = async (id: string): Promise<string | undefined> => await chatOfDevice(runtime, workspaceOf(), id);
  return deviceChats({
    registry: runtime.devices,
    holderOf: (id) => runtime.holders.of(id),
    repositories,
    chatOf,
    mayBegin: (id) => {
      const device = servedDevices.get(runtime)?.get(id);
      return device !== undefined && runtime.workflow !== undefined && !hadDeviceChat(device);
    },
    openChat: async (deviceId, first) => {
      const device = servedDevices.get(runtime)?.get(deviceId);
      const begin = runtime.workflow?.openDeviceChat;
      if (device === undefined || begin === undefined)
        throw new TaviError("UNAVAILABLE", `${deviceId} answers nobody now: no model runs here, or it was only just added`);
      const principalId = runtime.holders.of(deviceId);
      if (principalId === undefined) throw new TaviError("NOT_FOUND", `${deviceId} is not a device of this home any more`);
      const who = { workspaceId: workspaceOf(), principalId };
      return await openDeviceChat(
        deviceChatDependencies(runtime, who.workspaceId),
        device,
        who,
        async () => await begin({ ...who, deviceId, ...(first === undefined ? {} : { first }) }),
        async (work) => await oneAtATime(`device\u0000${device.stateFolder}`, work),
      );
    },
    calls: callsWithScreens(runtime),
    chatChain: async (taskId, admissionId) => await runtime.chatChain(taskId, admissionId),
    log: (message, fields) => runtime.logger.info(message, fields),
  });
}

/** What the devices of each owner are set to. */
const deviceSettingsOf = new WeakMap<TaviRuntime, DeviceSettings>();
function settingsOf(runtime: TaviRuntime): DeviceSettings {
  const made =
    deviceSettingsOf.get(runtime) ??
    deviceSettings({
      registry: runtime.devices,
      kept: runtime.store.asPort().repositories.deviceSettings,
      now: () => runtime.clock.now(),
      log: (message, fields) => runtime.logger.warn(message, fields),
    });
  deviceSettingsOf.set(runtime, made);
  return made;
}

/** What moves of each owner's devices served by name: who may move it now, and the lines to its motors. */
const deviceMotions = new WeakMap<TaviRuntime, { readonly movers: Movers; readonly bodies: DeviceBodies }>();

/** Where the door serves a controller that a board carries. */
const controllerPathOf = (runtime: TaviRuntime, deviceId: string, board: string, controller: string): string =>
  controllerSocket(namedDeviceFolder(runtime.dataDirectory, deviceId), board, controller);

/** The same, of each controller that a board of the device carries and that passed its check. */
const controllerPathsOf = (runtime: TaviRuntime, { id, parts }: Pick<DeviceRecord, "id" | "parts">): readonly string[] =>
  parts.flatMap(({ part, controllers = [] }) => controllers.map((one) => controllerPathOf(runtime, id, part, one)));

/** How long whoever is there has, once it was said that something is about to move: one who reads it has longer. */
const STEP_BACK_MS = { say: 1_000, show: 3_000 } as const;

function motionOf(runtime: TaviRuntime, state: DispatchState): { readonly movers: Movers; readonly bodies: DeviceBodies } {
  const made = deviceMotions.get(runtime);
  if (made !== undefined) return made;
  const calls = callsWithScreens(runtime);
  const sayWith = (target: WatchedDevice) => (["say", "show"] as const).filter((act) => doesFor(target, undefined).acts.includes(act));
  const movers = deviceMovers({
    now: () => Date.parse(runtime.clock.now()),
    canSay: (target) => sayWith(target).length > 0,
    say: async (target, key, signal) => {
      const { id: deviceId, language } = target.device;
      const text = coreIn(language ?? (await heldReader(runtime, deviceId).localeOf(DEFAULT_WORKSPACE_ID)))("motion.soon");
      const until = AbortSignal.any([signal, AbortSignal.timeout(ANNOUNCE_MAX_MS)]);
      let end: DeviceCallEnd = { how: "refused", refused: "not_ready" };
      for (const act of sayWith(target)) {
        const call = { deviceId, key: `${key}:${act}`, text, signal: until };
        end = act === "say" ? await calls.say({ ...call, workspaceId: DEFAULT_WORKSPACE_ID }) : await calls.show(call);
        if (end.how === "ended" && end.outcome === "done") await sleep(STEP_BACK_MS[act], signal);
        // One whose speaker is not there may still have a screen to read it on.
        if (end.how !== "refused" || end.refused !== "not_ready") break;
      }
      return end;
    },
  });
  const bodies = deviceBodies({
    sharedLink: (path) => (motionPortOf(runtime) === path ? motionLinks.get(runtime) : undefined),
    onPickup: (deviceId) => stopMoving(runtime, state, deviceId),
    log: (message, fields) => runtime.logger.warn(message, fields),
  });
  const motion = { movers, bodies };
  deviceMotions.set(runtime, motion);
  return motion;
}

const pathsOfDevice = (runtime: TaviRuntime, deviceId: string): readonly string[] => {
  const device = runtime.devices.get(deviceId);
  return device === undefined ? [] : controllerPathsOf(runtime, device);
};

/** Whether anything of a device moves as far as is known, by whichever chat or by Home on the owner's own line. */
const mayMove = (runtime: TaviRuntime, state: DispatchState, deviceId: string): boolean =>
  motionOf(runtime, state).movers.mayMove(deviceId) ||
  (pathsOfDevice(runtime, deviceId).includes(motionPortOf(runtime) ?? "") && motionLinks.get(runtime)?.movedWithin(0) === true);

/**
 * Ends the turn of a chat that somebody talked over, or told to stop. Such a stop lets a call that was allowed run to its
 * end (`bargeInStop`), but none that moves something, in whichever room that is.
 */
function endTurnOf(runtime: TaviRuntime, chat: string): boolean {
  deviceMotions.get(runtime)?.movers.haltAskedBy(chat);
  return runtime.abortRegistry.abort(chat, { bargeIn: true });
}

/** Ends whatever moves of a device, whoever asked for it: it was lifted, somebody there talked over it, or said "stop". */
function stopMoving(runtime: TaviRuntime, state: DispatchState, deviceId: string): void {
  const { movers, bodies } = motionOf(runtime, state);
  movers.halt(deviceId);
  bodies.stop(deviceId, pathsOfDevice(runtime, deviceId));
  rulesOf(runtime, state)
    .stopMoving(deviceId, runtime.clock.newId("halt"))
    .catch((error: unknown) => runtime.logger.warn("a device could not be told to stop", { device: deviceId, error: errorMessage(error) }));
}

/** The owner's own controller was lifted: a device whose board carries it holds still too. */
function liftedBehind(runtime: TaviRuntime, state: DispatchState, path: string | undefined): void {
  for (const device of runtime.devices.list())
    if (path !== undefined && controllerPathsOf(runtime, device).includes(path)) stopMoving(runtime, state, device.id);
}

/** The rules of each owner's devices, with what became of them since it started. */
const deviceRulesOf = new WeakMap<TaviRuntime, DeviceRules>();

/** What the devices served by name set off by themselves (`rules.ts`). */
function rulesOf(runtime: TaviRuntime, state: DispatchState): DeviceRules {
  const made = deviceRulesOf.get(runtime);
  if (made !== undefined) return made;
  const { repositories } = runtime.store.asPort();
  const chats = chatsOfDevices(runtime, () => DEFAULT_WORKSPACE_ID);
  const main = (): string => runtime.access.resolveWorkspace(DEFAULT_WORKSPACE_ID)?.principalId ?? "";
  const chatOf = async (deviceId: string): Promise<TaskRecord> => {
    const chat = await repositories.tasks.get(await chats.open(deviceId));
    if (chat === undefined) throw new TaviError("NOT_FOUND", `${deviceId} has no chat`);
    return chat;
  };
  /** The chats of the main person's that a device may write to: nobody else's, and none that others read. */
  const theirs = async () =>
    (await namedChats(repositories, DEFAULT_WORKSPACE_ID, main())).filter(
      ({ own, task }) => own && task.members === undefined && task.status !== "cancelled",
    );
  const rules = deviceRules({
    registry: runtime.devices,
    rules: repositories.deviceRules,
    look: async (deviceId) => {
      const device = runtime.devices.get(deviceId);
      return device === undefined ? undefined : await watchedNow(runtime, state, device);
    },
    workspaceId: () => DEFAULT_WORKSPACE_ID,
    mainPerson: main,
    holderOf: (deviceId) => runtime.holders.of(deviceId),
    calls: {
      ...callsWithScreens(runtime),
      stop: (deviceId) => {
        const { movers, bodies } = motionOf(runtime, state);
        movers.halt(deviceId);
        bodies.stop(deviceId, pathsOfDevice(runtime, deviceId));
        runtime.deviceCalls.stop(deviceId);
      },
    },
    move: async (asked, run) => await motionOf(runtime, state).movers.move(asked, run),
    hush: async (deviceId) => {
      const device = servedDevices.get(runtime)?.get(deviceId);
      if (device === undefined) return;
      namedHushOf.get(device)?.forEach((hush) => hush());
      const chat = await chatOfDevice(runtime, DEFAULT_WORKSPACE_ID, deviceId);
      if (chat !== undefined) endTurnOf(runtime, chat);
    },
    ask: async (deviceId, words, key) => {
      const { taskId, workspaceId, principalId } = await chatOf(deviceId);
      if (runtime.workflow === undefined) throw new TaviError("UNAVAILABLE", "no model runs here");
      const { outcome } = await runtime.workflow.admit({
        context: { workspaceId, principalId, runId: taskId, caller: "device" },
        operationKey: key,
        kind: "reply",
        taskId,
        prompt: words,
        origin: "web",
        executionPolicy: ATTENDED_TASK_POLICY,
      });
      if (outcome.status === "failed" || outcome.status === "stopped") throw new TaviError("CONFLICT", `the turn ended ${outcome.status}`);
    },
    tell: async (deviceId, to, words, key) => {
      const device = runtime.devices.get(deviceId);
      const there = to.kind === "device" ? await chatOf(to.id) : (await theirs()).find(({ task }) => task.taskId === to.id)?.task;
      if (device === undefined || there === undefined) throw new TaviError("NOT_FOUND", `${to.id} is not there to be told`);
      await runtime.leaveInChat({
        id: `rule-${sha256Hex(key).slice(0, 40)}`,
        device,
        from: await chatOf(deviceId),
        to: there,
        words,
        wakes: to.kind === "device",
      });
    },
    chats: theirs,
    newId: () => runtime.clock.newId("rule"),
    now: () => runtime.clock.now(),
    monotonicMs: () => performance.now(),
    sleep,
    log: (message, fields) => runtime.logger.warn(message, fields),
  });
  deviceRulesOf.set(runtime, rules);
  return rules;
}

/** Runs `work` after the work already running under `key`, one at a time. */
async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = sensorChatOpening.get(key) ?? Promise.resolve();
  const mine = before.then(work, work);
  const settled = mine.catch(() => undefined);
  sensorChatOpening.set(key, settled);
  try {
    return await mine;
  } finally {
    if (sensorChatOpening.get(key) === settled) sensorChatOpening.delete(key);
  }
}

/**
 * Home's side chat the person's sensor turns run in (`sensor.chat`), by the title it was given: the newest such, if the
 * person kept it. One they renamed is theirs, and the next sensor turn opens another.
 */
async function sideChatTitled(
  runtime: TaviRuntime,
  workspaceId: string,
  principalId: string,
  home: string,
  title: string,
): Promise<string | undefined> {
  const page = await runtime.store.listTaskSessions({
    workspaceId,
    principalId,
    chatKinds: ["side"],
    parentChatId: home,
    query: title,
    limit: 50,
  });
  return page.rows.find((row) => row.titleSource === "reader" && row.title === title)?.taskId;
}

function spokenEndedOf(state: DispatchState, connection: IpcConnection): Set<string> {
  let ended = state.spokenEnded.get(connection);
  if (ended === undefined) {
    ended = new Set();
    state.spokenEnded.set(connection, ended);
  }
  return ended;
}

/**
 * A routine create or update from the web bridge that would pin a host
 * folder (I-web): refused. An update that keeps the folder the
 * routine already has is not a new path, so the canvas can still edit it.
 */
export async function refuseBridgeRoutineFolder(runtime: Pick<TaviRuntime, "routines">, payload: RoutinesPayload): Promise<void> {
  const named =
    payload.action === "create" ? payload.create?.folder : payload.action === "update" ? payload.update?.snapshot.folder : undefined;
  if (named === undefined) return;
  if (payload.action === "update" && payload.update !== undefined) {
    const current = (
      await runtime.routines.get({ workspaceId: payload.workspaceId, principalId: payload.principalId }, payload.update.routineId)
    ).revision.snapshot.folder;
    if (current?.path === named.path) return;
  }
  throw new TaviError("NOT_AUTHORIZED", "The canvas cannot name a host folder for a routine; pin it from a terminal");
}

/** The picker tokens `connection` was issued; none without a connection. */
function picksOf(state: DispatchState, connection: IpcConnection | undefined): FolderPicks | undefined {
  if (connection === undefined) return undefined;
  let picks = state.folderPicks.get(connection);
  if (picks === undefined) {
    picks = new FolderPicks();
    state.folderPicks.set(connection, picks);
  }
  return picks;
}

/** The uploads under way on `connection`; none without a connection. */
function uploadsOf(state: DispatchState, connection: IpcConnection | undefined): AttachmentUploads | undefined {
  if (connection === undefined) return undefined;
  let uploads = state.uploads.get(connection);
  if (uploads === undefined) {
    const created = new AttachmentUploads();
    state.uploads.set(connection, created);
    connection.onClose(() => created.clear());
    uploads = created;
  }
  return uploads;
}

/** The bus subscriptions a connection holds, released together when it closes. */
function subscriptionsOf(state: DispatchState, connection: IpcConnection): Map<string, RunEventSubscription> {
  let registry = state.busSubscriptions.get(connection);
  if (registry === undefined) {
    const created = new Map<string, RunEventSubscription>();
    state.busSubscriptions.set(connection, created);
    connection.onClose(() => {
      for (const [subscriptionId, subscription] of created) {
        subscription.unsubscribe();
        state.followers.end(subscriptionId);
      }
      created.clear();
    });
    registry = created;
  }
  return registry;
}

/**
 * A transport subscription on `connection`, fed from a task's bus stream.
 *
 * Reserved first and attached to a task second, so `run` can refuse a
 * connection with no subscription left *before* it admits anything, and attach
 * once `onAdmitted` names the task. The subscription id is the transport's: the
 * bus delivers *through* the connection, so the per-subscription backlog budget
 * applies to pushed events and a stalled subscriber is dropped rather than
 * holding a run's events in memory. Its events are held until the
 * response of `requestId` is written, so they always follow it; a failed
 * response discards them and releases the subscription.
 */
function openSubscription(
  runtime: TaviRuntime,
  state: DispatchState,
  connection: IpcConnection,
  requestId: string,
  /** What a device turn's subscription sends in place of each event, and when its turn is over (`speechStream`). */
  transform?: SpeechTransform,
  /**
   * Of what an event shows of the home, what whoever is sent it has: a turn's events hold it as the one who asked has it,
   * and a chat's events go to everybody it was opened to, also on a subscription that a turn of their own began. None
   * where a device is sent its turn as speech.
   */
  theirs?: (shows: readonly Shown[]) => Promise<readonly Shown[]>,
): ReservedSubscription {
  const subscriptionId = prefixedId("sub");
  // A device turn's subscription that ended with its turn: dropped from the transport now, when its frames are
  // long written. Dropping it at the end itself could discard frames still held behind its creating response.
  const ended = spokenEndedOf(state, connection);
  if (transform !== undefined) {
    for (const id of ended) connection.dropSubscription(id);
    ended.clear();
  }
  /** The device served by name that the turn is said on, whose screens then show it; none for the owner's own. */
  const device = transform === undefined ? undefined : namedConnections.get(connection);
  const body = device ?? runtime;
  /** How many turns were cut (a barge-in, a stop) before this one began: once that moves, this turn was cut. */
  const cutBefore = turnsCutOf(body);
  /** The device turn's task, once the subscription is attached: what its chunks are timed under. */
  let spokenTask: string | undefined;
  /** The last chunk of words the turn sent the device: what it has said all of once it reports that chunk done. */
  let lastChunk: number | undefined;
  /** The device answers as somebody else since: this turn is not theirs, and only that it is over is told. */
  let takenBack = false;
  const takeBack = (): void => {
    takenBack = true;
    if (spokenTask !== undefined) endTurnOf(runtime, spokenTask);
  };
  const spokenTurns = spokenTurnsOf.get(body) ?? new Set<() => void>();
  if (transform !== undefined) spokenTurnsOf.set(body, spokenTurns);
  // False once the connection refuses one, or the device turn is over: either way the bus side is released.
  const sendSpoken = (all: SpokenEvents): boolean => {
    const spoken = takenBack ? endAlone(all) : all;
    const sent = spoken.events.every((out) => connection.sendEvent(subscriptionId, out));
    // However it was settled, here or in the app, a named device's card is over.
    if (device !== undefined && (spoken.done || spoken.events.some((out) => out.kind === "approval.settled")))
      runtime.deviceCards.settled(device.id);
    // A turn talked over or stopped: the words it still sends the device flushes, so they are neither timed, captioned
    // nor shown, and the bodies are not sent back to speaking for them (SER8 DEV-4). Only its end is told.
    const cut = turnsCutOf(body) !== cutBefore;
    // When each chunk of the reply went to the device: it sounds a little later (`playback.ts`).
    for (const out of spoken.events)
      if (!cut && out.kind === "speech.chunk" && out.filler === undefined && out.phrase === undefined && spokenTask !== undefined)
        notePlaybackSent(runtime, body, spokenTask, out.chunkIndex, out.text, out.lang);
    for (const out of spoken.events)
      if (!cut && out.kind === "speech.chunk" && out.filler === undefined && out.phrase === undefined) lastChunk = out.chunkIndex;
    for (const event of embodimentOfSpeech(spoken)) {
      if (cut && (event.kind === "replyStarted" || event.kind === "replyMood")) continue;
      // The turn is over, but its last words may still be queued on the device: the bodies go idle as they end.
      if ((event.kind === "spoken" || event.kind === "turnFailed") && spokenTask !== undefined && lastChunk !== undefined)
        holdUntilSaid(runtime, body, spokenTask, lastChunk, event);
      else embodimentOf(body).dispatch(event);
    }
    // An approval the device was asked is a card on its screens, until its call is decided or the turn ends. A named
    // device's is asked with a card of its own (`device.card`): nobody answers one on a screen that others may reach.
    for (const out of spoken.events)
      if (device === undefined && out.kind === "approval.required" && spokenTask !== undefined) cardsOf(runtime).asked(spokenTask, out);
    if (spoken.done) ended.add(subscriptionId);
    return sent && !spoken.done;
  };
  const send = (event: ClientEvent): boolean =>
    transform === undefined ? connection.sendEvent(subscriptionId, event) : sendSpoken(transform(event));
  const registry = subscriptionsOf(state, connection);
  let bus: RunEventSubscription | undefined;
  // Latched, so a release that runs before the bus side exists still releases
  // it once it does.
  let released = false;
  /** The events that wait behind one whose follower's part of the home is still being read, so that all come in order. */
  let behind: Promise<void> | undefined;
  /** Sends an event in its place. One that shows something of the home is sent once it is known what of that is the follower's. */
  const sendInOrder = (event: ClientEvent): void => {
    const shown =
      theirs !== undefined && event.kind === "tool.completed" && event.shows !== undefined
        ? { event, shows: event.shows, theirs }
        : undefined;
    if (behind === undefined && shown === undefined) {
      if (!send(event)) release();
      return;
    }
    const sent = (behind ?? Promise.resolve()).then(async () => {
      if (released) return;
      // Where what is theirs could not be read, nothing of the home is shown to them.
      const out =
        shown === undefined
          ? event
          : withShows(
              shown.event,
              await shown.theirs(shown.shows).catch((error: unknown): readonly Shown[] => {
                runtime.logger.warn("what a follower has of the home could not be read; its event is sent without what it showed", {
                  subscriptionId,
                  error: errorMessage(error),
                });
                return [];
              }),
            );
      if (!released && !send(out)) release();
    });
    behind = sent;
    void sent.finally(() => {
      if (behind === sent) behind = undefined;
    });
  };
  const release = (): void => {
    released = true;
    spokenTurns.delete(takeBack);
    bus?.unsubscribe();
    registry.delete(subscriptionId);
    state.followers.end(subscriptionId);
  };
  // A transport drop (backlog, or a failed creating response) releases the bus
  // side too. Throws for a connection that holds no more subscriptions.
  connection.createSubscription({ subscriptionId, requestId, onDropped: release });
  if (transform !== undefined) spokenTurns.add(takeBack);
  // What the turn says between events (a filler while a tool runs), on the same subscription, until it is released.
  transform?.later?.((spoken) => {
    if (!released && !sendSpoken(spoken)) release();
  });
  return {
    subscriptionId,
    release: () => {
      connection.dropSubscription(subscriptionId);
      release();
    },
    claimed: () => transform?.claimed?.(),
    attach(taskId, from) {
      spokenTask = taskId;
      try {
        const result = runtime.runEventBus.subscribe({
          taskId,
          ...(from === undefined ? {} : { from }),
          // A delivery the connection refuses means the subscription is gone.
          deliver: sendInOrder,
        });
        bus = result.subscription;
        if (released) bus.unsubscribe();
        else registry.set(subscriptionId, bus);
        // Replay, then the resync marker, then live events. The transport holds
        // them until the creating response is written, so they always follow it.
        for (const event of result.replayed) {
          if (released) break;
          sendInOrder(event);
        }
        if (result.resync !== null && !released) sendInOrder(result.resync);
        return {
          replayed: result.replayed.length,
          resync: result.resync !== null,
          // A late attach says so: the bus knows when its ring was
          // trimmed, and a retained transcript that does not open with
          // `run.started` began before this owner's epoch. An empty one is not
          // evidence either way — a task still queued behind its lease has
          // published nothing yet.
          truncated: result.truncated || (from === "beginning" && result.replayed.length > 0 && result.replayed[0]?.kind !== "run.started"),
        };
      } catch (error) {
        connection.dropSubscription(subscriptionId);
        release();
        throw error;
      }
    },
  };
}

/** A tool's event with `shows` as all that it shows of the home, and with nothing of it where that is none. */
function withShows(event: Extract<ClientEvent, { kind: "tool.completed" }>, shows: readonly Shown[]): ClientEvent {
  const { shows: _asked, ...rest } = event;
  return shows.length === 0 ? rest : { ...rest, shows: [...shows] };
}

/** Of what a turn sends a device, that it is over, and nothing of what it came to. */
const endAlone = ({ events, done }: SpokenEvents): SpokenEvents => ({
  done,
  events: events.flatMap((event): ClientEvent[] => {
    if (event.kind !== "task.completed" && event.kind !== "task.failed" && event.kind !== "task.stopped") return [];
    const { protocolVersion, epoch, sequence, runId, attemptId, at } = event;
    return [{ protocolVersion, epoch, sequence, runId, attemptId, at, kind: "task.stopped", message: "" }];
  }),
});

/** Each owner's mailbox and calendar tools, by channel, registered again when an opt-in or a connection changes. */
const ACCOUNT_TOOLS = new WeakMap<TaviRuntime, readonly { readonly refresh: () => Promise<void> }[]>();

/** After a command: a refresh that fails is logged, never put in place of the command's own answer. */
async function refreshAccountTools(runtime: TaviRuntime): Promise<void> {
  for (const tools of ACCOUNT_TOOLS.get(runtime) ?? []) {
    await tools
      .refresh()
      .catch((error: unknown) => runtime.logger.error("a channel account's tools could not be registered", { error: errorMessage(error) }));
  }
}

/** What the channels command needs from the owner's runtime. */
function channelsDependencies(runtime: TaviRuntime, caller: Caller): Parameters<typeof channelsCommand>[0] {
  return {
    askerOf: actingAs(runtime.access, caller),
    ...(caller.via === "sign-in" ? { approver: actorOf(caller) } : {}),
    dataDirectory: runtime.dataDirectory,
    repositories: runtime.store.asPort().repositories,
    channels: runtime.channels,
    messaging: runtime.messaging,
    reload: (workspaceId) => runtime.reloadChannels(workspaceId),
    applyIngress: () => runtime.applyIngress(),
    pairings: runtime.pairings,
    roomInvitations: runtime.roomInvitations,
    eraseArtifacts: (artifactIds) => runtime.channelPurging.eraseArtifacts(artifactIds),
    forgetNotes: (principalId, taskIds) => runtime.forgetSenderNotes(principalId, taskIds),
    countNotes: (taskIds) => runtime.countChatNotes(taskIds),
    operatorOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
    // A room's introduction and a test message are said in their workspace's language.
    localeOf: workspaceLocaleOf(runtime.store.asPort().repositories.workspaceSettings),
    // Started and read by the channels' flows; a callback reaches whichever sign-in owns its state.
    oauth: {
      start: (input) => runtime.oauthFlows.start(input),
      startDevice: (input) => runtime.oauthFlows.startDevice(input),
      status: (flowId, workspaceId) => runtime.oauthFlows.status(flowId, workspaceId),
      callback: (input) => runtime.oauthCallbacks.callback(input),
      finish: (flowId, workspaceId, address) => runtime.oauthFlows.finish(flowId, workspaceId, address),
      cancel: (flowId, workspaceId) => runtime.oauthFlows.cancel(flowId, workspaceId),
    },
    revokeToken: (connection, options) => runtime.oauthBroker.revoke(connection, options),
    // Weighed as Connected apps weighs it, so a mail channel's disconnect here leaves Calendar's sign-in alone.
    sharedGrants: async (workspaceId) => {
      const apps = await appsOfWorkspace(runtime, workspaceId);
      if (apps === undefined) throw new TaviError("UNAVAILABLE", "the apps signed in with this account could not be read; try again");
      return keptByAccount(apps);
    },
    now: () => runtime.clock.now(),
    meta: {
      get: (key) => runtime.store.getMeta(key),
      set: async (key, value) => await runtime.store.setMeta(key, value, runtime.clock.now()),
    },
  };
}

/** The workspace's Connected apps as the owner projects them, or undefined when it cannot now. */
async function appsOfWorkspace(
  runtime: TaviRuntime,
  workspaceId: string,
  /** Who reads their words, and in which language; the workspace's own without it. */
  reader?: Pick<NonNullable<Parameters<typeof appsOwnerCommand>[3]>, "readerOf" | "locale">,
): Promise<readonly ConnectableApp[] | undefined> {
  const answer = await appsOwnerCommand(runtime, { action: "list", workspaceId }, operatorActor(false), reader);
  return answer.ok ? (answer.result as { readonly apps: readonly ConnectableApp[] }).apps : undefined;
}

/** Everything on this owner that may name a stored key, in every workspace. */
async function credentialUsers(runtime: TaviRuntime, launched: readonly string[], locale: Locale | undefined): Promise<CredentialUsers> {
  const { repositories } = runtime.store.asPort();
  const workspaces = runtime.access.workspaceIds();
  const [connections, search, channels, plugins, apps, projects, collectors, routed] = await Promise.all([
    runtime.store.services.modelConfig.listConnections(),
    repositories.searchProviders.list(),
    repositories.messagingConnections.list(),
    runtime.plugins.registry.list(undefined, locale),
    Promise.all(
      workspaces.map((workspaceId) =>
        appsOfWorkspace(runtime, workspaceId, {
          readerOf: (id) => runtime.access.resolveWorkspace(id)?.principalId,
          ...(locale === undefined ? {} : { locale }),
        }),
      ),
    ),
    Promise.all(workspaces.map(async (workspaceId) => (await repositories.projects.list(workspaceId)).projects)),
    Promise.all(workspaces.map((workspaceId) => repositories.projects.getSettings(workspaceId))),
    runtime.routerRepository.selections(),
  ]);
  const routing = await Promise.all(
    routed.map(
      async ({ workspaceId, principalId }) => (await runtime.routerRepository.configuration({ workspaceId, principalId })).settings,
    ),
  );
  return {
    connections,
    searchProviders: search.providers,
    channels,
    channelName: (providerId) => channelDescriptorOf(providerId)?.label ?? providerId,
    // A built-in by its own name in the reader's language, as Settings → Advanced → Plugins calls it.
    plugins: plugins.map((plugin) => builtinViewIn(plugin, locale === undefined ? coreEnglish : coreIn(locale))),
    apps: apps.flatMap((of) => of ?? []),
    routing: routing.map(({ providerSettings }) => providerSettings),
    projects: projects.flat(),
    collectors,
    launched,
  };
}

/**
 * `onboarding` on this owner, its writes through the same `models` and
 * `credentials` commands a client sends. `wrote` hears each write that
 * succeeded, so the caller can read providers again once the call is done.
 */
function onboardingDependencies(
  runtime: TaviRuntime,
  state: DispatchState,
  target: OwnerModelTarget,
  caller: Caller,
  wrote?: () => void,
): OnboardingCommandDependencies {
  // Not marked as written by the page: a detected key is bound to the preset's origin by the connection added first.
  const { credentialsWritten: _written, ...config } = configDependencies(runtime, state, target, caller);
  return ownerOnboardingDependencies(runtime, {
    fromBridge: isPage(caller),
    launchedWithModel: state.startupProviders.length > 0,
    // Through the same commands a client sends, so their guards apply as they would.
    config: {
      credentials: async (payload) => {
        const answer = await credentialsCommand(config, payload);
        if (answer.ok && payload.action !== "list") wrote?.();
        return answer;
      },
      models: async (payload) => {
        const answer = await modelsCommand(config, payload);
        if (answer.ok && !MODELS_READS.has(payload.action)) wrote?.();
        return answer;
      },
    },
  });
}

/** Everybody in each workspace: whoever set Tavi up there, and the people of the home, those too who were taken out and are not erased yet. */
async function everybodyHere(
  runtime: TaviRuntime,
): Promise<readonly { readonly workspaceId: string; readonly principalId: string; readonly primary: boolean }[]> {
  const { people } = runtime.store.asPort().repositories;
  const here = await Promise.all(
    runtime.access.workspaceIds().map(async (workspaceId) => {
      const main = runtime.access.resolveWorkspace(workspaceId)?.principalId;
      const others = (await people.list(workspaceId, { removed: true })).filter(
        ({ principalId, primary }) => !primary && principalId !== main,
      );
      return [
        ...(main === undefined ? [] : [{ workspaceId, principalId: main, primary: true }]),
        ...others.map(({ principalId }) => ({ workspaceId, principalId, primary: false })),
      ];
    }),
  );
  return here.flat();
}

/** What the configuration commands need from the owner's runtime. */
/** `target`: the live one (`ownerTarget`) for a command that reads it — `models`, `schedules` — else the startup one, unread. */
function configDependencies(runtime: TaviRuntime, state: DispatchState, target: OwnerModelTarget, caller: Caller): ConfigDependencies {
  const repositories = runtime.store.asPort().repositories;
  const scheduling = runtime.scheduleDependencies;
  const callerPrincipal = actingAs(runtime.access, caller);
  const lifecycleWords = async (workspaceId: string) =>
    await channelWords(workspaceLocaleOf(repositories.workspaceSettings), { workspaceId, principalId: callerPrincipal(workspaceId) });
  return {
    modelConfig: runtime.store.services.modelConfig,
    mcpBudget: {
      checkEnable: (pluginId, workspaceId, alsoAllowed) => runtime.mcp.checkEnable(pluginId, undefined, workspaceId, alsoAllowed),
      recheck: () => runtime.mcp.checkBudget(),
    },
    routines: runtime.routines,
    repositories,
    taskNeeds: async (workspaceId, taskIds) => await runtime.store.taskNeeds(workspaceId, taskIds),
    taskRouting: runtime.taskRouting,
    workerActivity: (taskId, status) => workerActivity(runtime.runEventBus, repositories, taskId, status),
    dataDirectory: runtime.dataDirectory,
    videoBinaries: runtime.videoBinaries,
    ...(runtime.memoryProfile.toolProfileOverride === undefined ? {} : { toolProfileOverride: runtime.memoryProfile.toolProfileOverride }),
    videoStatus: () => videoStatusDocument(runtime),
    voice: runtime.voiceSetup,
    lifecycleSync: async (workspaceId) => syncRuntimeModelLifecycle(runtime, { t: await lifecycleWords(workspaceId) }),
    lifecycleReport: async (workspaceId) => runtimeLifecycleReport(runtime, await lifecycleWords(workspaceId)),
    replaceModel: (from, to, workspaceId, confirmed) =>
      confirmed ? replaceModel(runtime, from, to, workspaceId) : previewReplace(runtime, from, to, workspaceId),
    target,
    startupProviders: state.startupProviders,
    webProviders: runtime.webProviders,
    externalSearchIds: runtime.externalSearchIds,
    readSecret: runtime.readSecret,
    modelCredential: runtime.modelCredential,
    explicitSystemPrompt: runtime.systemPromptExplicit,
    ...(runtime.memoryProfile.deviceProfile ? { shippedSystemPrompt: shippedSystemPrompt(true) } : {}),
    turnDevice: async (deviceId, principalId) => await heldDeviceOf(runtime.devices, deviceId, principalId),
    deviceHolder: (deviceId) => runtime.holders.of(deviceId),
    contextBudgetTokens: runtime.contextBudgetTokens,
    knownWorkspace: (workspaceId) => runtime.access.resolveWorkspace(workspaceId) !== undefined,
    actsIn: (workspaceId, principalId) => runtime.access.actsIn(workspaceId, principalId),
    workspacePrincipal: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
    peopleOf: (workspaceId) => runtime.access.peopleOf(workspaceId),
    callerPrincipal,
    ownOnly: reachesOwnOnly(state, caller),
    pruneMemoryVectors: () => runtime.pruneMemoryVectors(),
    launcherBindings: state.launcherBindings,
    credentialsWritten: state.credentialsWritten,
    fromBridge: isPage(caller),
    actor: actorOf(caller),
    ...(runtime.taintPolicy === undefined ? {} : { taintPolicy: runtime.taintPolicy }),
    disabledPlugins: () => runtime.plugins.registry.disabledBuiltins(),
    now: () => new Date(runtime.clock.now()),
    // Scheduled or manual: a removal waits for either.
    fireInFlight: runtime.scheduleFireInFlight,
    precheckFile: runtime.precheckFile,
    precheckSite: runtime.precheckSite,
    scheduleFolder: runtime.scheduleFolder,
    webhookChanged: () => runtime.applyIngress(),
    schedulesChanged: () => runtime.scheduleWatchersChanged(),
    registeredTools: () => runtime.tools.list().map((tool) => ({ id: tool.id, effect: tool.effect })),
    ...(scheduling === undefined
      ? {}
      : {
          // A manual fire on the owner's own scheduler dependencies — the
          // in-flight registry included, so `approve` leaves its rounds to it —
          // held with a chat's to one per schedule at a time. Answered once the
          // run is admitted (a UI subscribes by task id), or with the outcome
          // when the fire ran nothing.
          fireNow: (schedule: ScheduleRecord) =>
            runtime.fireScheduleManually(schedule).then(
              (result): ScheduleRunAnswer => ({ ok: true, result }),
              (error: unknown): ScheduleRunAnswer => {
                return refusalFrom(error);
              },
            ),
        }),
  };
}

/** What `browser` and `artifacts read` read: browser history and thumbnails, for workspaces this owner serves. */
function browserDependencies(
  runtime: TaviRuntime,
  repositories: ReturnType<TaviRuntime["store"]["asPort"]>["repositories"],
  whose: Pick<BrowserDependencies, "principalOf" | "ownOnly">,
): BrowserDependencies {
  return {
    repositories,
    ...whose,
    now: () => new Date(runtime.clock.now()),
    // The operator's own notes, where `tavi browser site-notes --propose` writes them.
    siteNotesDirectory: join(runtime.dataDirectory, SITE_NOTES_DIRECTORY),
    taskTree: async (workspaceId, taskId) => (await readAgentTree(repositories, workspaceId, taskId)).nodes.map((node) => node.taskId),
    ...(runtime.browser.closeRecorded === undefined
      ? {}
      : {
          closeSession: (sessionId: string, reason: string) => runtime.browser.closeRecorded?.(sessionId, reason) ?? Promise.resolve(false),
        }),
    ...(runtime.browser.clearProfile === undefined
      ? {}
      : { clearProfile: (workspaceId, whose) => runtime.browser.clearProfile?.(workspaceId, whose) ?? Promise.resolve({ closed: 0 }) }),
  };
}

/**
 * What a look at `workspaceId`'s Home reads and folds it with (`homeIdleFold`); undefined for an owner whose workflow
 * folds nothing while idle.
 */
export function homeIdleFoldDependencies(runtime: TaviRuntime, workspaceId: string): HomeIdleFoldDependencies | undefined {
  const workflow = runtime.workflow;
  const prepare = workflow?.prepareIdleFold;
  if (workflow === undefined || prepare === undefined) return undefined;
  const { repositories } = runtime.store.asPort();
  return {
    idleMs: async () => voiceSessionIdleMsOf((await repositories.workspaceSettings.get(workspaceId)).settings),
    home: async () => {
      const principalId = ownSpeaksFor(runtime);
      const taskId = principalId === undefined ? undefined : await repositories.tasks.homeOf(workspaceId, principalId);
      const task = taskId === undefined ? undefined : await repositories.tasks.get(taskId);
      return task === undefined ? undefined : { taskId: task.taskId, threadId: task.threadId };
    },
    busy: (taskId) => runtime.abortRegistry.has(taskId),
    lastWriteAt: async (threadId) => (await workflow.checkpoints.latest(threadId))?.createdAt ?? undefined,
    prepare: (input) => prepare(input),
    // The clock checkpoints are stamped by: the owner's own may be stepped (`--simulate`), and theirs is not.
    now: () => Date.now(),
    onDiagnostic: (message, fields) => runtime.logger.warn(message, fields),
  };
}

/** Whom Tavi's own device speaks for: the household once people have accounts (`holder.ts`). Its Home is theirs. */
const ownSpeaksFor = (runtime: Pick<TaviRuntime, "holders">): string | undefined => runtime.holders.of(OWN_DEVICE);

/** The device workspace's Home, folded in the background while idle (`voice.sessionIdleMs`), until shutdown. */
function startDeviceIdleFold(runtime: TaviRuntime, state: DispatchState): void {
  const deps = homeIdleFoldDependencies(runtime, state.target.workspaceId);
  if (deps !== undefined) startHomeIdleFold(deps, state.shutdown.signal);
}

/** Whether a call of a registered tool may be approved by voice on a spoken device. */
function voiceApprovableOn(runtime: TaviRuntime): (toolId: string, input: unknown) => boolean {
  return (toolId, input) => {
    const tool = runtime.tools.get(toolId);
    return tool !== undefined && isVoiceApprovableCall(tool, input);
  };
}

/** The approvals said on device subscriptions are kept until decided; past this many, the oldest are forgotten. */
const DEVICE_ASKED_MAX = 256;

/** Each owner's filler chooser (`fillerChooser`): the generic pool's turn kept across its device turns. */
const fillerChoosers = new WeakMap<object, (toolId: string) => DeviceFillerName>();

/** The owner's filler chooser, made on first use: a tool's own phrase, else the next of the pool. */
function fillerChooserOf(runtime: TaviRuntime): (toolId: string) => DeviceFillerName {
  let chooser = fillerChoosers.get(runtime);
  if (chooser === undefined) {
    chooser = fillerChooser((toolId) => runtime.tools.get(toolId)?.voiceFiller);
    fillerChoosers.set(runtime, chooser);
  }
  return chooser;
}

/** Each owner's line to its actuator controller (`--motion-controller`), so "stop" reaches it without the model. */
const motionLinks = new WeakMap<object, MotionLink>();
/** Detaches the motion controller from the embodiment arbiter, as the owner stops. */
const motionBodies = new WeakMap<object, () => void>();

/** Starts, changes or stops the OS probes the target workspace turned on (`sensor.os`); a device's owner runs none. */
async function refreshOsProbes(runtime: TaviRuntime, state: DispatchState): Promise<void> {
  const workspaceId = state.target.workspaceId;
  const { settings } = await runtime.store.asPort().repositories.workspaceSettings.get(workspaceId);
  await startOsProbes(runtime, settings.sensorOs ?? [], {
    now: () => new Date(runtime.clock.now()),
    onNoted: () => presenceChangedOn(runtime, workspaceId),
  });
  offerSnapshotTool(runtime);
}

/** The owners whose device camera `camera.look` looks through: a device's, under the device profile. */
const deviceCameraOffered = new WeakSet<object>();
/** The camera a named device looks through for its own chat: the first it names of those a person approved. */
async function namedCameraOf(runtime: TaviRuntime, deviceId: string): Promise<{ device: ServedDevice; cameraId: string } | undefined> {
  const device = servedDevices.get(runtime)?.get(deviceId);
  const record = device?.record();
  if (device === undefined || record === undefined) return undefined;
  const camera = await cameraInForce(runtime.devices, record, deviceCameraOf(device).cameras());
  return camera === undefined ? undefined : { device, cameraId: camera.id };
}

/** Whether any named device holds a camera, approved or not. */
const aNamedCamera = (runtime: TaviRuntime): boolean =>
  [...(servedDevices.get(runtime)?.values() ?? [])].some((device) => deviceCameraOf(device).attached);

/** How long a screen shows the words another chat had shown on it: about as long as a board shows them itself. */
const SHOWN_SECONDS = 20;

/** The owners whose `camera.look` knows that a named device has a camera. */
const namedCameraOffered = new WeakSet<object>();

/** How many home cameras each owner's `camera.look` lists now. */
const listedCamerasOf = new WeakMap<object, number>();
/** Takes back each owner's `camera.look`, to offer it again with the cameras listed now. */
const cameraToolWithdrawals = new WeakMap<object, () => void>();

/** What is looked through where a chat looks through the camera of a named device: undefined while none that a person approved is there. */
async function namedEyesOf(runtime: TaviRuntime, deviceId: string): Promise<Eyes | undefined> {
  const found = await namedCameraOf(runtime, deviceId);
  if (found === undefined) return undefined;
  return { camera: deviceCameraOf(found.device), cameraId: found.cameraId, muted: () => sensorStateOf(found.device).muted };
}
const lookDependenciesOf = (runtime: TaviRuntime, workspaceId: string) =>
  ({
    glanceEdge: async () => await cameraGlanceEdge(runtime, workspaceId),
    qosLevel: () => deviceQosOf(runtime).current.level,
    // In the workspace's language, with English beside Bulgarian.
    readText: async (frame) => await runtime.readImageText(frame.data, await runtime.ocrLanguageOf(workspaceId)),
  }) satisfies LookDependencies;

/**
 * Offers `camera.look`, again, with the cameras it looks through now: the device's own, under the device profile, a
 * named device's in its own chat, and the home's cameras the workspace lists (`camera.listed`), on any owner, while `tavi.sensors` is on (`sensorsOn`). Neither:
 * not offered.
 */
async function offerCameraTool(runtime: TaviRuntime, state: DispatchState): Promise<void> {
  const workspaceId = state.target.workspaceId;
  const { settings } = await runtime.store.asPort().repositories.workspaceSettings.get(workspaceId);
  const listed = (await sensorsOn(runtime)) ? (settings.cameraListed ?? []) : [];
  cameraToolWithdrawals.get(runtime)?.();
  cameraToolWithdrawals.delete(runtime);
  listedCamerasOf.set(runtime, listed.length);
  const device = deviceCameraOffered.has(runtime);
  const named = aNamedCamera(runtime);
  if (named) namedCameraOffered.add(runtime);
  if (!device && listed.length === 0 && !named) return;
  const registration = cameraLookRegistration({
    ...(device ? { camera: deviceCameraOf(runtime) } : {}),
    named,
    offeredOn: async (deviceId) => (await namedCameraOf(runtime, deviceId)) !== undefined,
    deviceEyes: async (taskId) => {
      const chat = await runtime.store.asPort().repositories.tasks.get(taskId);
      const deviceId = chat === undefined ? undefined : deviceOfChat(chat);
      if (deviceId === undefined) return undefined;
      return (await namedEyesOf(runtime, deviceId)) ?? "none";
    },
    muted: () => sensorStateOf(runtime).muted,
    ...lookDependenciesOf(runtime, workspaceId),
    listed,
    sensorsPaused: () => sensorStateOf(runtime).paused,
    // A camera's detector reports under its camera's id, as the sidecar names its sensors.
    seen: (cameraId, zone) => {
      const hub = loadedSensorHub(runtime);
      return hub === undefined ? undefined : seenLine(hub.world.visual(`device:${cameraId}`), zone);
    },
    snapshot: async (camera, width) => {
      // Its package left out of this install (the `home-sensors` pack): the line says how to add it.
      if (!builtinInstalled(SENSORS_PLUGIN_ID))
        throw keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: SENSORS_PLUGIN_ID });
      if ((await runtime.plugins.registry.disabledBuiltins()).has(SENSORS_PLUGIN_ID))
        throw new TaviError("UNAVAILABLE", "the home's cameras are off: tavi.sensors is disabled");
      return await homeCameraSnapshot(
        (await runtime.store.asPort().repositories.workspaceSettings.get(workspaceId)).settings.home?.homeAssistant?.url,
        homeThingsOf(runtime).systems.token,
        camera,
        width,
      );
    },
  });
  cameraToolWithdrawals.set(runtime, runtime.tools.registerBatch([registration]));
}

/** What changes the home of `workspaceId` for `actor` (`changeHome`). */
const homeChangeOf = (runtime: TaviRuntime, workspaceId: string, actor: string): HomeChange => ({
  ...{ settings: runtime.store.asPort().repositories.workspaceSettings, workspaceId, actor },
  now: () => runtime.clock.now(),
});

/** What a device's readings are called in the home follows its description, as a person approves another. */
function renewHomeWithDevices(runtime: TaviRuntime, state: DispatchState): () => void {
  return runtime.devices.onChange(({ kind, device }) => {
    const { id } = device;
    if (
      kind === "removed" ||
      namedHomes
        .get(runtime)
        ?.sensors.some(({ sensor, measure }) => measure !== undefined && sensor.startsWith(`${BOARD_SENSOR_SOURCE}:${id}/`)) !== true
    )
      return;
    const renew = async (): Promise<void> => {
      const approved = await approvedOf(runtime.devices, device);
      const home = namedHomes.get(runtime);
      if (home === undefined || renewed(home, id, approved) === home) return;
      await changeHome(homeChangeOf(runtime, state.target.workspaceId, "device"), (now) =>
        sensorsEdited(now, (places) => renewed(places, id, approved)),
      );
      await refreshHome(runtime, state);
    };
    void renew().catch((error: unknown) =>
      runtime.logger.warn("what a device calls its readings could not be renewed", { device: id, error: errorMessage(error) }),
    );
  });
}

/** The home of the target workspace as it was read last, with all that is in it. */
const wholeHomes = new WeakMap<TaviRuntime, Home>();
/** Those whose settings were asked since the start what home there is. */
const homesRead = new WeakSet<TaviRuntime>();
/** Why what `caller` asks waits for their password again: nothing, for one who gave it lately, or who is at the host. */
const unprovenOf =
  (state: DispatchState, caller: Caller) =>
  async (password: string | undefined, leavesMs?: number): Promise<IpcRefusal | undefined> =>
    caller.via === "sign-in" ? await (await accountsOf(state)).people.refusedUntilProven(caller, password, leavesMs) : undefined;

/** What the owner has of the home's lights, plugs and sensors while it runs. */
interface OpenThings {
  readonly things: HomeThings;
  readonly sensed: SensedThings;
  readonly adding: ThingAdding;
  readonly matter: MatterWays;
  readonly systems: HomeSystems;
  readonly quick: HomeQuick;
  readonly power: HomePower;
  /** What each room draws. */
  readonly rooms: RoomPower;
  readonly changed: { bySentence: number; byModel: number };
}
const homeThings = new WeakMap<TaviRuntime, OpenThings>();
const homeThingsOf = (runtime: TaviRuntime): OpenThings => {
  const open = homeThings.get(runtime);
  if (open === undefined) throw new Error("the home's things are not open yet");
  return open;
};

/** What a message typed in a chat or sent by a channel begins its turn with, where it plainly asks for something of them. */
const homeCallOf =
  (runtime: TaviRuntime): NonNullable<RuntimeWorldPort["homeCall"]> =>
  async (said) =>
    await homeThingsOf(runtime).quick.firstCall({ ...said, locales: SUPPORTED_LOCALES, chat: said.chat, deviceId: undefined });

/** Hears of the home's lights and plugs by each way in there is, and lets chats read and change them. */
function openHomeThings(runtime: TaviRuntime, state: DispatchState, providers: readonly ThingProvider[]): void {
  const { workspaceId } = state.target;
  const warn = (message: string, fields: Readonly<Record<string, unknown>>): void => runtime.logger.warn(message, fields);
  let handlers: ReturnType<typeof thingHandlers> | undefined;
  const sensed = createSensedThings({
    monotonicMs,
    warn,
    handlers: async () => {
      handlers ??= thingHandlers(runtime, {
        ...{ now: () => new Date(runtime.clock.now()), monotonicMs, kinds: THING_SENSOR_KINDS },
        onNoted: (isAlarm) => sensorNotedOn(runtime, workspaceId, isAlarm),
      });
      try {
        return await handlers;
      } catch (error) {
        // The next that is told asks again.
        handlers = undefined;
        throw error;
      }
    },
  });
  const power = createHomePower({
    ...{ things: () => things, monotonicMs, warn, store: runtime.store.asPort().repositories.homeHistory },
    recorder: async () => {
      const { createHomeRecorder, joinedStretches } = await import("@tavi/sensors");
      return { recorder: createHomeRecorder({ monotonicMs, quiet: METERS_QUIET }), joinedStretches };
    },
  });
  const things: HomeThings = createHomeThings({ monotonicMs, sensors: sensed, onDrawn: power.drawn, warn });
  const adding = createThingAdding(warn);
  const matter = createMatterWays({
    ...{ dataDirectory: runtime.dataDirectory, things, warn },
    turnOn: async (dataDirectory) => {
      const { turnMatterOn } = await import("../features/start/matter.js");
      await turnMatterOn(dataDirectory);
    },
  });
  const secrets = (): WritableCredentialStore => createDoorSecretStore(runtime.dataDirectory);
  const now = (): number => Date.parse(runtime.clock.now());
  const { fetch } = globalThis;
  const systems = createHomeSystems({
    ...{ things, secrets, fetch, now, warn, signIns: runtime.homeSignIns },
    key: createHomeAssistantKey({ secrets, fetch, now }),
  });
  const changed = { bySentence: 0, byModel: 0 };
  const asker: ThingsToolDependencies["asker"] = async (asking) => {
    const home = wholeHomes.get(runtime);
    if (home === undefined || asking.workspaceId !== workspaceId) return undefined;
    const { deviceId, principalId } = asking;
    const area = deviceId === undefined ? undefined : runtime.devices.get(deviceId)?.area;
    const { repositories } = runtime.store.asPort();
    const isAdmin = await mayAdminister(runtime.store, repositories.people, workspaceId, principalId);
    const theirs = isAdmin ? home : homeFor(home, principalId, runtime.atHome().isHere);
    // A device of everybody's that stands in one person's room is not where that room is switched from.
    const isTheirs = home === theirs || theirs.rooms.some(({ name }) => name === area) || !home.rooms.some(({ name }) => name === area);
    return {
      home: theirs,
      ...(area === undefined || area === null || !isTheirs ? {} : { here: area }),
      isAdmin,
      // What a room draws says when somebody is in: a device tells it where a person lets its screen show it. This
      // computer's own speaker has no such choice: at once it says none of it, and in a turn what the chat may be told.
      tellsPower: deviceId === undefined ? isAdmin : letsPower(runtime, deviceId),
    };
  };
  const quick = createHomeQuick({
    ...{ things, asker, warn },
    entries: async (of) => await entriesOfTurn(runtime, of),
    rules: async ({ workspaceId: whose, principalId, deviceId, chat }) =>
      await runtime.toolRulesInForce(
        whose,
        principalId,
        deviceId === OWN_DEVICE ? OWN_DEVICE : chat === undefined ? undefined : { runId: chat },
      ),
    isOffered: async ({ workspaceId: whose, deviceId = "" }, toolId) => {
      if (runtime.turnHooks.hasEvent("tool.check")) return false;
      // The tools that somebody chose for the device, else for every one.
      const { settings } = await runtime.store.asPort().repositories.workspaceSettings.get(whose);
      return (runtime.devices.get(deviceId)?.voiceCore ?? settings.voiceCore)?.includes(toolId) !== false;
    },
    onSet: () => {
      changed.bySentence += 1;
    },
  });
  const rooms = createRoomPower({ home: () => wholeHomes.get(runtime), things, drew: power.drew, monotonicMs });
  homeThings.set(runtime, { things, sensed, adding, matter, systems, quick, power, rooms, changed });
  reportThings(runtime, async () => await reportOf(things, matter));
  for (const provider of providers) things.attach(provider);
  const close = (): void => {
    adding.close();
    void things.close();
  };
  state.shutdown.signal.addEventListener("abort", close, { once: true });
  // What one can do may be another thing after its maker's update.
  things.onChange(() => {
    const home = wholeHomes.get(runtime);
    if (home === undefined || asDescribed(home, things.described) === home) return;
    void changeHome(
      homeChangeOf(runtime, workspaceId, "device"),
      (now) => (now === undefined ? now : asDescribed(now, things.described)),
      describedMoves,
    )
      .then(async () => await refreshHome(runtime, state))
      .catch((error: unknown) => runtime.logger.warn("what a thing can do could not be written down", { error: errorMessage(error) }));
  });
  registerThingsTools(runtime.tools, {
    ...{ things, asker },
    entries: async (context) => await entriesOfTurn(runtime, context),
    onSet: (by) => {
      changed[by === "model" ? "byModel" : "bySentence"] += 1;
    },
    deviceOf: async (context) => await deviceOfTurn(runtime, context),
    power: async (home) => await powerNow(runtime, workspaceId, home),
    opensPower: async (context, room) => {
      const deviceId = await deviceOfTurn(runtime, context);
      return deviceId === undefined ? undefined : await opensPowerOf(homeScreensOf(runtime), context, { deviceId, room });
    },
    opensLights: async (context) => {
      const deviceId = await deviceOfTurn(runtime, context);
      // A room with none has no page of them.
      return deviceId === undefined || lightsBeside(runtime, deviceId).lights === undefined
        ? undefined
        : opensLightsOf(homeScreensOf(runtime), context, deviceId);
    },
  });
}
/** Who asks for the catalogue and what the home has for them: wired once, for a person's own request and for a tool of their turn. */
function catalogueAskerOf(
  runtime: TaviRuntime,
  workspaceId: string,
  asker: { readonly isAdmin: boolean; readonly id: string },
): CatalogueAsker {
  const { repositories } = runtime.store.asPort();
  return {
    home: async () => (await repositories.workspaceSettings.get(workspaceId)).settings.home,
    asker: { ...asker, isHere: runtime.atHome().isHere },
    devices: () => runtime.devices.list(),
    approved: async (device) => await approvedOf(runtime.devices, device),
    holderOf: ({ id }) => runtime.holders.of(id) ?? HOUSEHOLD_PRINCIPAL_ID,
  };
}
/**
 * The catalogue as the person whose turn it is has it, by the same rules as their `catalogue` request: a tool's result shows
 * of the home only what is in it.
 */
async function entriesOfTurn(
  runtime: TaviRuntime,
  { workspaceId, principalId }: Pick<InvocationContext, "workspaceId" | "principalId">,
): Promise<readonly CatalogueEntry[]> {
  const { entriesFor } = await import("../features/catalogue/command.js");
  const isAdmin = await mayAdminister(runtime.store, runtime.store.asPort().repositories.people, workspaceId, principalId);
  return await entriesFor(catalogueAskerOf(runtime, workspaceId, { isAdmin, id: principalId }));
}
/** What the home draws and drew, by the days of its own time zone. */
const powerNow = async (runtime: TaviRuntime, workspaceId: string, home: Home | undefined): Promise<ThingsPower> =>
  await homeThingsOf(runtime).power.report(workspaceId, home, await deviceReader(runtime).zoneOf(workspaceId));
/** What the heartbeat of an admin is told of from what the home draws: it says when somebody is in, and is nobody else's. */
async function powerWatchOf(
  runtime: TaviRuntime,
  state: DispatchState,
  { workspaceId, principalId }: { readonly workspaceId: string; readonly principalId: string },
): Promise<PowerWatch | undefined> {
  if (workspaceId !== state.target.workspaceId) return undefined;
  // Not as if there were nothing to say: what was said of the home would be taken for over.
  if (!homesRead.has(runtime)) throw new TaviError("UNAVAILABLE", "the home is not read yet");
  const home = wholeHomes.get(runtime);
  if (home === undefined) return undefined;
  if (!(await mayAdminister(runtime.store, runtime.store.asPort().repositories.people, workspaceId, principalId))) return undefined;
  const { things, power } = homeThingsOf(runtime);
  const isSomebodyIn = somebodyIn(placesOf(home).sensors, (sensor) => loadedSensorHub(runtime)?.home.now(sensor, "presence"));
  return { home, things, drew: power.drew, isSomebodyIn };
}
/** Whether a person lets that device show what the rooms draw, always or once it is asked. */
function letsPower(runtime: TaviRuntime, deviceId: string): boolean {
  const device = runtime.devices.get(deviceId);
  return device !== undefined && [...device.shows, ...device.showsAsked].includes(HOME_POWER);
}
/** The device whose own chat a turn is of, or whose chat it is a worker of. */
async function deviceOfTurn(runtime: TaviRuntime, { chatTaskId, runId }: InvocationContext): Promise<string | undefined> {
  const chat = await runtime.store.asPort().repositories.tasks.get(chatTaskId ?? runId);
  return chat === undefined ? undefined : deviceOfChat(chat);
}

/** Once any sensor is read, the model may read the whole world state (`sensors.snapshot`); with none, it is not offered. */
function offerSnapshotTool(runtime: TaviRuntime): void {
  if (loadedSensorHub(runtime) === undefined || runtime.tools.has(SENSORS_SNAPSHOT_TOOL_ID)) return;
  registerSensorsSnapshotTool(runtime.tools, { hub: () => loadedSensorHub(runtime), monotonicMs });
}

/**
 * Whether `tavi.sensors` runs: its package (the `home-sensors` pack's) is installed and it is not disabled. An
 * install without the pack keeps its sources and listed cameras saved, and reads none, until the pack is added.
 */
async function sensorsOn(runtime: TaviRuntime): Promise<boolean> {
  return builtinInstalled(SENSORS_PLUGIN_ID) && !(await runtime.plugins.registry.disabledBuiltins()).has(SENSORS_PLUGIN_ID);
}

/**
 * Has everything that goes by the target workspace's home (`home`) go by it as it is now, on any owner. What its things sense
 * reaches the world state, and is heard from its Home Assistant and its broker, only while `tavi.sensors` is on and installed.
 */
async function refreshHome(runtime: TaviRuntime, state: DispatchState): Promise<void> {
  const workspaceId = state.target.workspaceId;
  const { settings } = await runtime.store.asPort().repositories.workspaceSettings.get(workspaceId);
  const on = await sensorsOn(runtime);
  const home = settings.home === undefined ? undefined : placesOf(settings.home);
  if (settings.home === undefined) wholeHomes.delete(runtime);
  else wholeHomes.set(runtime, settings.home);
  homesRead.add(runtime);
  if (on && home !== undefined) namedHomes.set(runtime, home);
  else namedHomes.delete(runtime);
  // Before anything is read, so that the first reading is written down too.
  await homeHistoryOf(runtime).named(workspaceId, readingsKept(home), on);
  const open = homeThings.get(runtime);
  await open?.power.renew(workspaceId, settings.home);
  open?.sensed.renew(on, new Set((settings.home?.things ?? []).map(({ id }) => id)));
  await open?.matter.renew(settings.home);
  await open?.systems.renew(settings.home, on);
  homeScreensOf(runtime).named(
    workspaceId,
    !on || home === undefined || settings.home === undefined ? undefined : withRoomPower(home, settings.home),
  );
  if (on && home !== undefined && !runtime.tools.has(HOME_TOOL_ID))
    registerHomeTool(runtime.tools, {
      screens: homeScreensOf(runtime),
      deviceOf: async (context) => await deviceOfTurn(runtime, context),
      fresh: async (sensors) => await homeLiveOf(runtime).fresh(sensors),
      now: () => Date.parse(runtime.clock.now()),
      shown: async (context) => ({
        entries: await entriesOfTurn(runtime, context),
        things: (await runtime.store.asPort().repositories.workspaceSettings.get(context.workspaceId)).settings.home?.things ?? [],
      }),
    });
  offerSnapshotTool(runtime);
  // The home's cameras go through the same connection: offered, or taken back, with it.
  await offerCameraTool(runtime, state);
}

/** Each owner's cap on its controller's telemetry frames. */
const telemetryGates = new WeakMap<object, TelemetryGate>();
/** What each owner's controller reported of being touched (`tap`, `tilt`, `pickup`), for `tavi device status` (SER8 DEV-10). */
const controllerEvents = new WeakMap<object, Map<NonNullable<MotionTelemetry["event"]>, { count: number; last: string }>>();
/** The owners whose board's load a test forced (`tavi device simulate-qos`), until it is let go. */
const forcedQos = new WeakSet<object>();

/** How long after the controller's line dropped the owner opens it again, so its telemetry comes back with it. */
const MOTION_RECONNECT_MS = 5_000;
/** A pickup this soon after a goal ended still stops the turn that moved it: the controller's own stop came first. */
const PICKUP_AFTER_GOAL_MS = 1_000;

/** The controller's reflexes in force for `workspace` (`motion.reflexes`): a muted device turns toward no voice. */
/** A workspace's quiet hours for its device: its own, else the hours its owner's heartbeat is not active. */
async function deviceQuietHoursOf(runtime: TaviRuntime, workspace: string): Promise<SensorQuietHours | undefined> {
  const { repositories } = runtime.store.asPort();
  const { settings } = await repositories.workspaceSettings.get(workspace);
  // The main admin's: when the home is quiet is no secret of theirs, and the household has no heartbeat.
  const principal = runtime.access.resolveWorkspace(workspace)?.principalId;
  const heartbeat =
    settings.sensorQuietHours === undefined && principal !== undefined
      ? await repositories.heartbeats.get(workspace, principal)
      : undefined;
  return sensorQuietHoursOf(settings.sensorQuietHours, heartbeat?.config.enabled === true ? heartbeat.config.activeHours : undefined);
}

/** How often the owner looks whether quiet hours began or ended, for the embodiment arbiter. */
const QUIET_HOURS_CHECK_MS = 60_000;

/**
 * Whose body a spoken turn moves: the owner's own device, which is the runtime itself, or one served by name, which has
 * screens, captions and a voice to follow of its own. What is kept of each below is kept under it.
 */
type Body = TaviRuntime | ServedDevice;

/** Each owner's playback clock, the device folder its stage log is in, and the lag learnt from it. */
const playbacks = new WeakMap<object, { readonly clock: PlaybackClock; lagMs?: number }>();
const playbackDirectories = new WeakMap<object, string>();

/** The owner's playback clock (`playback.ts`), made the first time it is asked for. */
export function playbackOf(runtime: object): PlaybackClock {
  const known = playbacks.get(runtime);
  if (known !== undefined) return known.clock;
  // The clock reads the lag as it is now, each time it estimates.
  const made: { readonly clock: PlaybackClock; lagMs?: number } = {
    clock: createPlaybackClock(() => made.lagMs ?? DEFAULT_PLAYBACK_LAG_MS),
  };
  playbacks.set(runtime, made);
  return made.clock;
}

/** Reads the lag again from the stage log, in the background: each turn's first chunk asks, so it follows the board. */
function refreshPlaybackLag(runtime: TaviRuntime): void {
  const directory = playbackDirectories.get(runtime);
  if (directory === undefined) return;
  playbackOf(runtime);
  void readDeviceStages(directory)
    .then((turns) => {
      const known = playbacks.get(runtime);
      const lag = playbackLagOf(turns);
      if (known !== undefined && lag !== undefined) known.lagMs = lag;
    })
    .catch((error: unknown) => {
      // Said once: the clock keeps the lag it had, or the default.
      if (playbackLogWarned.has(runtime)) return;
      playbackLogWarned.add(runtime);
      runtime.logger.warn("the device's stage log could not be read for its playback lag", { error: errorMessage(error) });
    });
}
const playbackLogWarned = new WeakSet<object>();

/** How many spoken turns each owner saw cut (a barge-in, a stop): a turn that began before the count moved was cut. */
const turnsCut = new WeakMap<object, number>();
function turnsCutOf(runtime: object): number {
  return turnsCut.get(runtime) ?? 0;
}

/** Each owner's spoken turns per task, counted as each reply's first chunk is sent: what keeps chunk ids apart. */
const spokenTurns = new WeakMap<object, Map<string, number>>();
function spokenTurnOf(runtime: object, taskId: string): number {
  return spokenTurns.get(runtime)?.get(taskId) ?? 0;
}

/** The turn each sent chunk belonged to, per task: a report on a chunk that lags into the next turn keeps its own id. */
const chunkTurns = new WeakMap<object, Map<string, Map<number, number>>>();
function chunkTurnOf(runtime: object, taskId: string, chunkIndex: number): number {
  return chunkTurns.get(runtime)?.get(taskId)?.get(chunkIndex) ?? spokenTurnOf(runtime, taskId);
}

/**
 * A chunk of `taskId`'s reply went to the device now: its loudness track, derived from its words (`speech-track.ts`),
 * goes to every body at once, timed by when it will begin to sound.
 */
function notePlaybackSent(runtime: TaviRuntime, body: Body, taskId: string, chunkIndex: number, text: string, lang: Locale): void {
  const clock = playbackOf(body);
  const now = monotonicMs();
  if (chunkIndex === 0) {
    const turns = spokenTurns.get(body) ?? new Map<string, number>();
    spokenTurns.set(body, turns);
    // The task's first turn is 0, which its chunk ids do not show.
    const known = turns.get(taskId);
    const turn = known === undefined ? 0 : known + 1;
    // Set afresh, so the task speaking now is the last one forgotten.
    turns.delete(taskId);
    turns.set(taskId, turn);
    // A few tasks speak (Home, a private chat): the oldest are forgotten past that.
    if (turns.size > 64) {
      const oldest = turns.keys().next().value as string;
      turns.delete(oldest);
      chunkTurns.get(body)?.delete(oldest);
    }
  }
  const turn = spokenTurnOf(body, taskId);
  const byTask = chunkTurns.get(body) ?? new Map<string, Map<number, number>>();
  chunkTurns.set(body, byTask);
  // The previous turn's chunks keep their turn until this one sends a chunk of the same index.
  const sentChunks = byTask.get(taskId) ?? new Map<number, number>();
  byTask.set(taskId, sentChunks);
  sentChunks.set(chunkIndex, turn);
  clock.sent(taskId, chunkIndex, now, text);
  // Its caption is shown as it begins to sound.
  captionsOf(runtime, body).sent(taskId, chunkIndex, text, lang, turn);
  if (chunkIndex === 0 && body === runtime) refreshPlaybackLag(runtime);
  dispatchSpeechTrack(body, taskId, chunkIndex);
}

/** The chunks whose track is to go to the bodies at the end of this tick, for each owner. */
const speechTracksDue = new WeakMap<object, Map<string, { readonly taskId: string; readonly chunkIndex: number }>>();

/**
 * Sends the chunk's track to the bodies, at the end of this tick, so a `device spoken` that both measured the chunk
 * and says it began sends one frame: the measured track if the device sent one, else one derived from its words,
 * its age read from the playback clock then. Nothing for a chunk never sent.
 */
function dispatchSpeechTrack(runtime: object, taskId: string, chunkIndex: number): void {
  let due = speechTracksDue.get(runtime);
  if (due === undefined) {
    const chunks = new Map<string, { readonly taskId: string; readonly chunkIndex: number }>();
    due = chunks;
    speechTracksDue.set(runtime, chunks);
    queueMicrotask(() => {
      speechTracksDue.delete(runtime);
      const nowMs = monotonicMs();
      for (const chunk of chunks.values()) sendSpeechTrack(runtime, chunk.taskId, chunk.chunkIndex, nowMs);
    });
  }
  due.set(`${taskId}\u0000${String(chunkIndex)}`, { taskId, chunkIndex });
}

function sendSpeechTrack(runtime: object, taskId: string, chunkIndex: number, nowMs: number): void {
  const clock = playbackOf(runtime);
  const start = clock.startOf(taskId, chunkIndex);
  if (start === undefined) return;
  const ageMs = nowMs - start.atMs;
  const measured = clock.measuredOf(taskId, chunkIndex);
  const text = clock.textOf(taskId, chunkIndex);
  const turn = chunkTurnOf(runtime, taskId, chunkIndex);
  const track =
    measured !== undefined
      ? speechTrackOf({ taskId, chunkIndex, ageMs, turn, ...measured })
      : text === undefined
        ? undefined
        : derivedSpeechTrack({ taskId, chunkIndex, text, ageMs, turn });
  if (track !== undefined && track.levels !== "") embodimentOf(runtime).dispatch({ kind: "speechTrack", track });
}

/** Something outside the owner's own devices was noted: who is home may be another, and an alarm is looked at at once. */
function sensorNotedOn(runtime: TaviRuntime, workspaceId: string, isAlarm: boolean): void {
  presenceChangedOn(runtime, workspaceId);
  if (isAlarm) alarmSoundedOn(runtime, workspaceId);
}

/** An alarm began to sound, whichever source said so: the heartbeats that are told of alarms look now. A device tells of it itself. */
function alarmSoundedOn(runtime: TaviRuntime, workspaceId: string): void {
  if (!runtime.memoryProfile.deviceProfile) runtime.heartbeat.alarmSounded(workspaceId);
}

/**
 * Presence changed, whichever source said so: the heartbeat is told, and if someone else came into the room, what is
 * private leaves every screen.
 */
function presenceChangedOn(runtime: TaviRuntime, workspaceId: string): void {
  runtime.heartbeat.host()?.presenceChanged(workspaceId);
  if (!othersPresent(loadedSensorHub(runtime))) return;
  withholdPrivate(screensOf(runtime));
  displayQuestions.get(runtime)?.withholdPrivate();
}

/**
 * The display hub of the owner, or of one of its devices, reporting to its log, with the owner's privacy rule: nothing
 * private to a screen a room may read.
 */
function screensOf(runtime: TaviRuntime, body: Body = runtime): DisplayHub {
  return displayHubOf(body, (message, fields) => runtime.logger.warn(message, fields), screenPrivacyOf(runtime));
}

/** The owner's privacy rule for its screens: nothing private while someone else is in the room. */
function screenPrivacyOf(runtime: TaviRuntime): PrivacyRule {
  return screenPrivacy(() => othersPresent(loadedSensorHub(runtime)));
}

/** Each owner's line to a screen's board on a port of its own (`--display-controller`), and its body's detach. */
const displayLinks = new WeakMap<object, { readonly link: MotionLink; readonly detach: () => void }>();

/**
 * A board on a line is a body of the agent: told what the agent is doing, where to attend, its voice, and whether it
 * may move on its own (an older controller hears none of it). Returns its detach.
 */
function attachBoardBody(runtime: TaviRuntime, link: MotionLink): () => void {
  return embodimentOf(runtime, (message, fields) => runtime.logger.warn(message, fields)).attach((output) => {
    if (output.kind === "attend") link.attend(output.gaze);
    else if (output.kind === "cue") link.cue(output.cue);
    else if (output.kind === "expressive") link.expressive(output.on);
    else if (output.kind === "speech") link.speech(output.track);
  });
}

/**
 * What a version 4 board's screen on the line at `path` is to the owner: a sink at the device on its display hub
 * (`line:<path>`), attached as the board says hello and let go as its line drops, whose touches pass the device's
 * `input` command and the one gate, as a socket screen's do.
 */
function lineScreenOf(
  runtime: TaviRuntime,
  state: DispatchState,
  path: string,
  requestShutdown: (reason: string) => void,
): Pick<MotionLinkOptions, "onScreen" | "onInput"> {
  const screenId = `line:${path}`;
  const screenConnection = lineScreenConnection(screenId);
  let detachScreen: (() => void) | undefined;
  let screenInputs = 0;
  let screenHellos = 0;
  return {
    onScreen: (screen) => {
      detachScreen?.();
      detachScreen = undefined;
      if (screen === undefined) return;
      // Each hello is a screen afresh: a board that rebooted numbers its touches from the start again.
      screenHellos += 1;
      lineScreenIds.set(screenConnection, `${screenId}#${String(screenHellos)}`);
      detachScreen = attachLineSink(screensOf(runtime), screenId, screen, (reason) =>
        runtime.logger.warn("the screen on the board's line could not be attached", { reason }),
      );
    },
    onInput: (input) => {
      screenInputs += 1;
      void dispatchCommand(
        runtime,
        "device",
        { action: "input", input },
        screenConnection,
        `${screenId}-input-${String(screenInputs)}`,
        requestShutdown,
        state,
      ).then((answer) => {
        if (!answer.ok) runtime.logger.warn("a touch on the board's screen was not taken", { error: answer.error?.message });
      });
    },
  };
}

/** Each screen on a serial line's stand-in connection, and the name its touches are known by: `line:<path>#<hello>`. */
const lineScreenIds = new WeakMap<object, string>();

/** Each plugin's screen's stand-in connection, and the id its input is known by: `plugin:<id>`. */
const pluginScreenIds = new WeakMap<object, string>();

/**
 * A screen on a serial line as the device command sees it: a connection of its own that is a screen's and nothing
 * else's, so its touches meet the same checks, and the same gate, as a screen's on the device's socket.
 */
function lineScreenConnection(id: string): IpcConnection {
  const connection = standInScreenConnection("a screen on a serial line");
  lineScreenIds.set(connection, id);
  return connection;
}

/** A connection that is a screen's and nothing else's, for one with no connection of its own: `what` it is. */
function standInScreenConnection(what: string): IpcConnection {
  const connection: IpcConnection = {
    createSubscription: () => {
      throw new TaviError("UNSUPPORTED", `${what} holds no subscription`);
    },
    dropSubscription: () => {},
    sendEvent: () => false,
    sendLive: () => false,
    sendInspect: () => false,
    sendSignInEnded: () => false,
    sendHubChanged: () => false,
    sendDoorChanged: () => false,
    backlogBytes: () => 0,
    subscriptions: () => [],
    onClose: () => () => {},
    flushed: async () => {},
    viaBridge: () => false,
    clientRole: () => "display",
    protocolVersion: () => undefined,
  };
  displayConnections.add(connection);
  return connection;
}

/** The captions of the owner, or of one of its devices, on its display hub, which reports to the owner's log. */
function captionsOf(runtime: TaviRuntime, body: Body = runtime): DisplayCaptions {
  return displayCaptionsOf(body, screensOf(runtime, body));
}

const inputGates = new WeakMap<object, DisplayInputGate>();

/** Each owner's one gate for what a person does on a screen, which remembers the inputs it answered. */
function inputGateOf(runtime: object): DisplayInputGate {
  let gate = inputGates.get(runtime);
  if (gate === undefined) {
    gate = createDisplayInputGate();
    inputGates.set(runtime, gate);
  }
  return gate;
}

const cardsByBody = new WeakMap<object, DisplayCards>();

/** The cards and status marks of the owner, or of one of its devices, on its display hub; the marks follow its arbiter's mute and quiet hours. */
function cardsOf(runtime: TaviRuntime, body: Body = runtime): DisplayCards {
  let cards = cardsByBody.get(body);
  if (cards === undefined) {
    const made = createDisplayCards(screensOf(runtime, body), embodimentOf(body), (taskId, deliver) => {
      const { subscription } = runtime.runEventBus.subscribe({ taskId, deliver });
      return () => subscription.unsubscribe();
    });
    cards = made;
    cardsByBody.set(body, made);
    embodimentOf(body).attach(() => made.syncStatus());
  }
  return cards;
}

/** The owner's side of `device spoken`'s `started` and `track`: the clock knows, and the bodies are told the track again. */
function playbackDepsOf(runtime: TaviRuntime, body: Body = runtime): NonNullable<DeviceCommandDependencies["playback"]> {
  return {
    started: (taskId, chunkIndex, atMs) => {
      reportsPlayback.add(body);
      heardOf.set(body, taskId);
      const held = endsHeld.get(body);
      // Its voice is late, but there: the end waits for it as long as for any.
      if (held?.taskId === taskId) holdEnd(body, held, SAID_WAIT_MS);
      playbackOf(body).started(taskId, chunkIndex, atMs);
      captionsOf(runtime, body).started(taskId, chunkIndex);
      dispatchSpeechTrack(body, taskId, chunkIndex);
    },
    measured: (taskId, chunkIndex, track) => {
      playbackOf(body).measured(taskId, chunkIndex, track);
      dispatchSpeechTrack(body, taskId, chunkIndex);
    },
    ended: (taskId, chunkIndex) => {
      const said = saidThrough.get(body);
      if (said === undefined || said.taskId !== taskId || chunkIndex > said.chunkIndex) saidThrough.set(body, { taskId, chunkIndex });
      const held = endsHeld.get(body);
      if (held !== undefined && held.taskId === taskId && chunkIndex >= held.lastChunk) releaseSaid(body);
    },
  };
}

/** The events that begin what comes after a turn: a held end is dispatched before them, so it never overwrites them. */
const TURN_OPENERS: ReadonlySet<EmbodimentEvent["kind"]> = new Set(["wake", "partial", "utterance", "bargeIn", "stop"]);

/** Each owner's furthest chunk of the current device turn the device said to its end. */
const saidThrough = new WeakMap<object, { readonly taskId: string; readonly chunkIndex: number }>();

/** Owners whose device has said when a chunk began to sound: it says, too, when each was said to its end. */
const reportsPlayback = new WeakSet<object>();

/** How long a turn's end waits on the device to say its last words, at most: a device that went quiet is not waited on. */
const SAID_WAIT_MS = 30_000;
/**
 * The same of a device served by name while nothing of the turn has begun to sound. It says some replies in text alone,
 * those to typed words or after a press, and reports nothing of them.
 */
const FIRST_SOUND_WAIT_MS = 5_000;

/** The task of the current turn, once a chunk of it began to sound: forgotten as the next turn's first words come. */
const heardOf = new WeakMap<object, string>();

/** Each owner's turn end that waits on the device to finish saying it: dispatched once it has, or a new turn begins. */
const endsHeld = new WeakMap<
  object,
  { readonly taskId: string; readonly lastChunk: number; readonly event: EmbodimentEvent; readonly timer: NodeJS.Timeout }
>();

/**
 * The end of the turn in `taskId` (`spoken`, or `turnFailed`), held until the device reports chunk `lastChunk` said
 * to its end, so a face does not go idle while the voice still speaks; dispatched at once while the device has not
 * reported when a chunk began to sound (`device spoken`'s `started`), as an older sidecar does not.
 */
function holdUntilSaid(runtime: TaviRuntime, body: Body, taskId: string, lastChunk: number, event: EmbodimentEvent): void {
  releaseSaid(body);
  const said = saidThrough.get(body);
  // The owner's device reports nothing of its playback, or either has said the last chunk already: the end comes now.
  if ((body === runtime && !reportsPlayback.has(body)) || (said?.taskId === taskId && said.chunkIndex >= lastChunk)) {
    embodimentOf(body).dispatch(event);
    return;
  }
  const mayBeSilent = body !== runtime && heardOf.get(body) !== taskId;
  holdEnd(body, { taskId, lastChunk, event }, mayBeSilent ? FIRST_SOUND_WAIT_MS : SAID_WAIT_MS);
}

/** Holds a turn's end for `body`, in place of what was held of it, for `waitMs` at most. */
function holdEnd(
  body: Body,
  { taskId, lastChunk, event }: { readonly taskId: string; readonly lastChunk: number; readonly event: EmbodimentEvent },
  waitMs: number,
): void {
  clearTimeout(endsHeld.get(body)?.timer);
  const timer = setTimeout(() => releaseSaid(body), waitMs);
  timer.unref();
  endsHeld.set(body, { taskId, lastChunk, event, timer });
}

/** Dispatches the turn end held for `runtime`, if one is. */
function releaseSaid(runtime: object): void {
  const held = endsHeld.get(runtime);
  if (held === undefined) return;
  endsHeld.delete(runtime);
  clearTimeout(held.timer);
  embodimentOf(runtime).dispatch(held.event);
}

/** The turns that a body says now, each by how to take the rest of it back. */
const spokenTurnsOf = new WeakMap<Body, Set<() => void>>();

/** Tells the arbiter of the owner, or of one of its devices, what happened there. */
const embodyOn =
  (runtime: TaviRuntime, body: Body = runtime) =>
  (event: EmbodimentEvent): void => {
    // A new turn, or the person over the voice: the last turn's end, still waiting on its words, comes first.
    if (TURN_OPENERS.has(event.kind)) releaseSaid(body);
    if (event.kind === "bargeIn" || event.kind === "stop") turnsCut.set(body, turnsCutOf(body) + 1);
    embodimentOf(body, (message, fields) => runtime.logger.warn(message, fields)).dispatch(event);
  };

/** What a screen of the owner, or of one of its devices, sends its touches with; `does` is what the device does for one. */
function screenTouchedOn(
  runtime: TaviRuntime,
  connection: IpcConnection,
  body: Body,
  does: Pick<NonNullable<DeviceCommandDependencies["screen"]>, "listen" | "hush">,
): NonNullable<DeviceCommandDependencies["screen"]> {
  const hub = screensOf(runtime, body);
  // Its inputs are named by its subscription, so a screen that attaches again counts afresh.
  return { ...screenIdentityOf(connection), gate: inputGateOf(body), scene: () => hub.state, now: () => hub.now(), ...does };
}

/** Each owner's quiet-hours check, while its watch runs (a device or a motion controller attached). */
const quietChecks = new WeakMap<object, () => Promise<void>>();

/** Looks again whether the device is in its quiet hours, as their setting changed; nothing while no watch runs. */
export async function recheckQuietHours(runtime: object): Promise<void> {
  await quietChecks.get(runtime)?.();
}

/** Each owner's quiet-hours watch, once a device or a motion controller is attached: how to stop it. */
const quietWatchStops = new WeakMap<object, () => void>();

/** Whose language and time zone the device speaks in. */
const deviceReader = (runtime: Pick<TaviRuntime, "store" | "holders">) =>
  readerFor(runtime.store.asPort().repositories.workspaceSettings, () => runtime.holders.of(OWN_DEVICE));

/** And those of a device served by name: of whom it answers as (`holder.ts`). */
const heldReader = (runtime: Pick<TaviRuntime, "store" | "holders">, deviceId: string) =>
  readerFor(runtime.store.asPort().repositories.workspaceSettings, () => runtime.holders.of(deviceId));

/** Starts the owner's quiet-hours watch, unless it already runs. */
function ensureQuietWatch(runtime: TaviRuntime, workspace: string): void {
  if (!quietWatchStops.has(runtime)) quietWatchStops.set(runtime, watchQuietHours(runtime, workspace));
}

/** Tells the arbiter now, and each minute after, whether the device is in its quiet hours; the answer stops it. */
function watchQuietHours(runtime: TaviRuntime, workspace: string): () => void {
  const check = async () => {
    try {
      const hours = await deviceQuietHoursOf(runtime, workspace);
      const zone = await deviceReader(runtime).zoneOf(workspace);
      const on = inSensorQuietHours(hours, new Date(runtime.clock.now()), zone);
      if (embodimentOf(runtime).state.quietHours !== on) {
        embodimentOf(runtime).dispatch({ kind: "quietHours", on });
        cardsOf(runtime).syncStatus();
      }
    } catch (error) {
      runtime.logger.warn("the quiet hours could not be read", { error: errorMessage(error) });
    }
  };
  quietChecks.set(runtime, check);
  void check();
  const timer = setInterval(() => void check(), QUIET_HOURS_CHECK_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    quietChecks.delete(runtime);
  };
}

async function motionReflexesOf(runtime: TaviRuntime, workspace: string): Promise<MotionReflexState> {
  const reflexes =
    (await runtime.store.asPort().repositories.workspaceSettings.get(workspace)).settings.motionReflexes ?? DEFAULT_MOTION_REFLEXES;
  return {
    faceVoice: reflexes.includes("faceVoice") && !sensorStateOf(runtime).muted,
    stopOnPickup: reflexes.includes("stopOnPickup"),
    expressive: reflexes.includes("expressive"),
  };
}

/** The fault each owner's controller last reported and that was said: said once, again only after it cleared. */
const faultsSaid = new WeakMap<object, MotionFault>();

/**
 * A fault the controller reports (version 3: a stall, overheating, too little voltage) is said once through the
 * watching sidecar, as a spoken move's end is, and again only after a frame without it says it cleared.
 */
async function sayMotionFault(runtime: TaviRuntime, workspace: string, telemetry: MotionTelemetry): Promise<void> {
  const fault = telemetry.fault;
  if (fault === undefined) {
    faultsSaid.delete(runtime);
    return;
  }
  if (faultsSaid.get(runtime) === fault) return;
  faultsSaid.set(runtime, fault);
  runtime.logger.warn("the motion controller reports a fault", { fault });
  const locale = await deviceReader(runtime).localeOf(workspace);
  devicePushes.get(runtime)?.({ kind: "effect", text: coreIn(locale)(`motion.fault.${fault}`), lang: locale, effects: [] });
}

/**
 * A controller's telemetry into the world state (its pose, battery, obstacle). A pickup while Home's turn is moving
 * the device stops that turn as a barge-in does, and its motors, so the model does not move it again.
 */
async function motionTelemetry(runtime: TaviRuntime, workspace: string, link: MotionLink, telemetry: MotionTelemetry): Promise<void> {
  const gate = telemetryGates.get(runtime) ?? createTelemetryGate();
  telemetryGates.set(runtime, gate);
  if (!gate(telemetry, monotonicMs())) return;
  (await sensorHubOf(runtime)).world.note({ kind: "telemetry", telemetry });
  if (telemetry.event !== undefined) {
    const events = controllerEvents.get(runtime) ?? new Map<NonNullable<MotionTelemetry["event"]>, { count: number; last: string }>();
    controllerEvents.set(runtime, events);
    events.set(telemetry.event, {
      count: (events.get(telemetry.event)?.count ?? 0) + 1,
      last: new Date(runtime.clock.now()).toISOString(),
    });
  }
  // Said on its own, so a settings read that fails never keeps a pickup from stopping the turn below.
  void sayMotionFault(runtime, workspace, telemetry).catch((error: unknown) =>
    runtime.logger.warn("the motion controller's fault could not be said", { error: errorMessage(error) }),
  );
  // Lifted: the head holds still until the next turn, whatever was moving it.
  if (telemetry.event === "pickup") embodimentOf(runtime).dispatch({ kind: "pickup" });
  if (telemetry.event !== "pickup" || !link.movedWithin(PICKUP_AFTER_GOAL_MS)) return;
  const principal = ownSpeaksFor(runtime);
  const home = principal === undefined ? undefined : await runtime.store.asPort().repositories.tasks.homeOf(workspace, principal);
  link.stop();
  if (home !== undefined && runtime.abortRegistry.has(home)) endTurnOf(runtime, home);
}

/** Each sidecar connection's camera subscription (`device watch`), so a repeated watch replaces it. */
const cameraWatchOf = new WeakMap<object, string>();
/** The connections that attached as a screen (`device display`), and each one's subscription and its release. */
const displayConnections = new WeakSet<object>();
/** Each connection that asked to be a named device's screen: it may never do what a sidecar does, though it was let go. */
const asScreen = new WeakSet<object>();
const displayHeldOf = new WeakMap<
  object,
  {
    readonly subscriptionId: string;
    readonly release: () => void;
    /** Its subscription passes to the screen attached in its place: let go, it leaves the subscription open. */
    readonly handOver: () => void;
  }
>();

/** A display frame as the event a screen's subscription carries. */
function displayEventOf(
  frame: DisplayFrame,
  at: Pick<ClientEvent, "protocolVersion" | "epoch" | "sequence" | "runId" | "attemptId" | "at">,
): ClientEvent {
  switch (frame.type) {
    case "scene":
      return { ...at, kind: "display.scene", scene: frame.scene };
    case "cue":
      return { ...at, kind: "device.cue", cue: frame.cue, expressive: frame.expressive, rev: frame.rev };
    case "attend":
      return { ...at, kind: "display.attend", rev: frame.rev, gaze: frame.gaze };
    case "speech":
      return { ...at, kind: "display.speech", rev: frame.rev, track: frame.track };
    case "caption":
      return { ...at, kind: "display.caption", caption: frame.caption };
    case "card":
      return { ...at, kind: "display.card", card: frame.card };
    case "status":
      return { ...at, kind: "display.status", status: frame.status };
    case "clear":
      return { ...at, kind: "display.clear", clear: frame.clear };
    case "prefs":
      return { ...at, kind: "display.prefs", prefs: frame.prefs };
  }
}

/** How often a screen on the device socket is sent `display.beat`: three to each `DISPLAY_LIVENESS_MS`. */
const SOCKET_SCREEN_BEAT_MS = DISPLAY_LIVENESS_MS / 3;

/**
 * A connection's screen, of the id and trust `make` gives it: subscribed for its frames and held by the display hub.
 * With `keepSubscription`, a screen the connection holds already is held again on the subscription it has, as it is
 * now (a paired screen set to show more or less): a subscription is opened only by the request its screen sent.
 * With `beat`, it is sent `display.beat` while it is held, so it hears the owner even while the scene is still (a
 * screen on the LAN is beaten by its relay instead).
 */
function attachConnectionScreen(
  runtime: TaviRuntime,
  connection: IpcConnection,
  requestId: string,
  make: (subscriptionId: string) => Pick<DisplaySink, "id" | "trust" | "capabilities">,
  options: {
    readonly keepSubscription?: boolean;
    readonly beat?: boolean;
    /** The device served by name that it is a screen of. */
    readonly body?: ServedDevice;
    /** Asked before each beat: one that may be held no more is let go, and hears no beat again. */
    readonly mayHold?: () => Promise<boolean>;
    /** The pages it has for what its device is asked for, and how many things one of them holds. */
    readonly pages?: { readonly deviceId: string; readonly workspaceId: string; readonly holds: number } | undefined;
  } = {},
): { readonly ok: true; readonly subscriptionId: string } | IpcRefusal {
  const keepSubscription = options.keepSubscription ?? false;
  const hub = screensOf(runtime, options.body);
  const earlier = displayHeldOf.get(connection);
  const kept = keepSubscription ? earlier?.subscriptionId : undefined;
  const subscriptionId = kept ?? prefixedId("sub");
  const made = make(subscriptionId);
  let sequence = 0;
  let handedOver = false;
  const envelope = () => {
    sequence += 1;
    return {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      epoch: "display",
      sequence,
      runId: "display",
      attemptId: "display",
      at: runtime.clock.now(),
    } as const;
  };
  const sink: DisplaySink = {
    ...made,
    send: (frame) => {
      connection.sendEvent(subscriptionId, displayEventOf(frame, envelope()));
    },
    // The hub lets go of a screen that failed: its subscription goes with it, unless a screen took it over.
    close: () => {
      if (!handedOver) connection.dropSubscription(subscriptionId);
    },
  };
  // A connection is one screen: a second `display` replaces its earlier subscription, and frees its place.
  // Dropping a subscription does not call its `onDropped`, so the earlier one is released here.
  if (earlier !== undefined) {
    if (kept !== undefined) earlier.handOver();
    earlier.release();
    if (kept === undefined) connection.dropSubscription(earlier.subscriptionId);
  }
  let detach: (() => void) | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let noPages: (() => void) | undefined;
  const release = () => {
    clearInterval(beat);
    noPages?.();
    detach?.();
    if (displayHeldOf.get(connection)?.release === release) displayHeldOf.delete(connection);
  };
  if (kept === undefined) {
    // Whichever screen holds the subscription when it ends, or the connection closes, is the one let go.
    const releaseHeld = () => displayHeldOf.get(connection)?.release();
    connection.createSubscription({ subscriptionId, requestId, onDropped: releaseHeld });
    connection.onClose(releaseHeld);
  }
  const attached = hub.attach(sink);
  if (!attached.ok) {
    connection.dropSubscription(subscriptionId);
    return {
      ok: false,
      error: { code: "UNAVAILABLE", message: `the owner holds as many screens as it may (${String(DISPLAY_MAX_SINKS)})` },
    };
  }
  detach = attached.detach;
  if (options.pages !== undefined) {
    const { deviceId, workspaceId, holds } = options.pages;
    noPages = runtime.devicePages.watch(deviceId, workspaceId, {
      holds: () => holds,
      by: connection,
      pages: (list) => connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.pages", ...list }),
      fill: (fill) => connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.fill", fill }),
    });
  }
  if (options.beat === true) {
    const { mayHold } = options;
    const sendBeat = () => connection.sendEvent(subscriptionId, { ...envelope(), kind: "display.beat" });
    const letGo = () => {
      if (displayHeldOf.get(connection)?.release !== release) return;
      release();
      connection.dropSubscription(subscriptionId);
      displayConnections.delete(connection);
    };
    beat = setInterval(() => {
      if (mayHold === undefined) sendBeat();
      else
        mayHold().then(
          (may) => (may ? sendBeat() : letGo()),
          (error: unknown) => {
            runtime.logger.warn("whether a screen may still be held could not be told: it is let go", { error: errorMessage(error) });
            letGo();
          },
        );
    }, SOCKET_SCREEN_BEAT_MS);
    beat.unref();
  }
  displayConnections.add(connection);
  displayHeldOf.set(connection, {
    subscriptionId,
    release,
    handOver: () => {
      handedOver = true;
    },
  });
  return { ok: true, subscriptionId };
}

/**
 * A screen of `device`, on the board `part` of it, attached on its connection: it is shown the device's own face, captions
 * and cards, of those that the board was approved with, and nothing private nor an approval, since anybody in the room
 * may read it. It is let go once what it was approved with is no longer in force, and may then attach again as what is.
 */
async function attachNamedScreen(
  runtime: TaviRuntime,
  device: ServedDevice,
  part: string | null,
  connection: IpcConnection,
  requestId: string,
  capabilities: DisplayCapabilities,
  pages: { readonly deviceId: string; readonly workspaceId: string; readonly holds: number } | undefined,
): Promise<{ readonly ok: true; readonly subscriptionId: string } | IpcRefusal> {
  // From here on it is a screen's, whatever comes of this.
  asScreen.add(connection);
  const inForce = async () => {
    const record = device.record();
    return record === undefined ? undefined : await screenInForce(runtime.devices, record, part);
  };
  const shows = await inForce();
  if (shows === undefined) {
    const whose = part === null ? device.id : `the board ${part} of ${device.id}`;
    const message = `${whose} was not approved with a screen: approve what it says it is, or pair the screen (tavi display pair)`;
    return { ok: false, error: { code: "NOT_AUTHORIZED", message } };
  }
  // Its marks as they are now: the mute switch may have been on since before this owner started.
  const { muted } = sensorStateOf(device);
  if (embodimentOf(device).state.muted !== muted) embodimentOf(device).dispatch({ kind: "mute", on: muted });
  cardsOf(runtime, device).syncStatus();
  return attachConnectionScreen(
    runtime,
    connection,
    requestId,
    (subscriptionId) => ({
      id: `socket:${subscriptionId}`,
      trust: "paired",
      capabilities: { ...capabilities, catalog: capabilities.catalog.filter((entry) => shows.has(entry)) },
    }),
    { body: device, beat: true, pages, mayHold: async () => isDeepStrictEqual(await inForce(), shows) },
  );
}

/** Each connection that attached a screen paired on the LAN (`display attach`), by the screen's name. */
const lanScreenOf = new WeakMap<object, DisplayScreenName>();

/** A paired screen attached now: its connection, the request that attached it, and what it said it can show. */
interface LanHeld {
  readonly connection: IpcConnection;
  readonly requestId: string;
  readonly capabilities: DisplayCapabilities;
}
const lanHeldByRuntime = new WeakMap<object, Map<DisplayScreenName, LanHeld>>();
function lanHeldOf(runtime: object): Map<DisplayScreenName, LanHeld> {
  let held = lanHeldByRuntime.get(runtime);
  if (held === undefined) {
    held = new Map();
    lanHeldByRuntime.set(runtime, held);
  }
  return held;
}

const pairingsByRuntime = new WeakMap<object, DisplayPairings>();
/** Each owner's screens paired on the LAN, read from its data directory once. */
function displayPairingsOf(runtime: TaviRuntime): DisplayPairings {
  let pairings = pairingsByRuntime.get(runtime);
  if (pairings === undefined) {
    pairings = createDisplayPairings({
      path: pairedScreensPath(runtime.dataDirectory),
      now: () => Date.parse(runtime.clock.now()),
      onUnreadable: (message) => runtime.logger.warn(message),
    });
    pairingsByRuntime.set(runtime, pairings);
  }
  return pairings;
}

/** Who a screen's connection is to the one gate: at the device (its socket or a board's line), or paired on the LAN. */
function screenIdentityOf(connection: IpcConnection): { readonly id: string; readonly trust: DisplayTrust } {
  // Only a plugin whose manifest asks for input is given a way to send it: as a paired screen.
  const plugin = pluginScreenIds.get(connection);
  if (plugin !== undefined) return { id: plugin, trust: "paired" };
  const lan = lanScreenOf.get(connection);
  if (lan !== undefined) return { id: `lan:${lan}`, trust: "paired" };
  const id = lineScreenIds.get(connection) ?? `socket:${displayHeldOf.get(connection)?.subscriptionId ?? ""}`;
  return { id, trust: namedConnections.has(connection) ? "paired" : "local" };
}

/**
 * The screens attached away from the device (on the network, or a plugin's), but for `id`: they share all but the one
 * place kept for a screen at the device, the only one that may approve.
 */
function awayScreensBesides(runtime: TaviRuntime, id: string): number {
  return screensOf(runtime).sinks.filter((sink) => sink.trust !== "local" && sink.id !== id).length;
}

/** The questions on the screens of each owner, and of each of its devices (`display.ask`), answered by a tap or by voice. */
const displayQuestions = new WeakMap<object, DisplayQuestions>();
/** What the devices of a home heard just now, so that one of them answers it. */
const heardOnceOf = new WeakMap<TaviRuntime, HeardOnce>();

/** Whether another device of the home brought the words of `device`, the owner's own when it has no id, just now. */
function heardBy(runtime: TaviRuntime, device = ""): NonNullable<DeviceCommandDependencies["heardOnce"]> {
  let heard = heardOnceOf.get(runtime);
  if (heard === undefined) heardOnceOf.set(runtime, (heard = heardOnce()));
  const { elsewhere, alone, letGo } = heard;
  /** Those that may have heard the same: each other one that answers. */
  const isOther = async (): Promise<boolean> => {
    // This computer's own speaker, while its program is there.
    if (device !== "" && devicePushes.has(runtime)) return true;
    const others = runtime.devices.list().filter(({ id }) => id !== device);
    for (const { id } of others) if (answersThere(await turnDeviceOf(runtime.devices, id))) return true;
    return false;
  };
  return {
    alone: async (key) => await alone(key, await isOther()),
    // One that answers in no way leaves the words to another.
    elsewhere: async (key, text) =>
      (device === "" || answersThere(await turnDeviceOf(runtime.devices, device))) && elsewhere(device, key, text),
    letGo,
  };
}
const namedScreens = new WeakMap<ServedDevice, DisplayScreens>();

/** The screens of a device served by name, as the tools use them. */
function namedScreensOf(runtime: TaviRuntime, device: ServedDevice): DisplayScreens {
  let screens = namedScreens.get(device);
  if (screens === undefined) {
    screens = createDisplayScreens({ hub: screensOf(runtime, device), mayShow: screenPrivacyOf(runtime) });
    namedScreens.set(device, screens);
  }
  return screens;
}

/** A device that answers as somebody else from now on says no more of what it was saying, and its screens show none of it. */
function clearHeldAnew(runtime: TaviRuntime): () => void {
  return runtime.holders.onChange((deviceId) => {
    const own = deviceId === OWN_DEVICE;
    const device = own ? undefined : servedDevices.get(runtime)?.get(deviceId);
    if (!own && device === undefined) return;
    if (device !== undefined) namedHushOf.get(device)?.forEach((hush) => hush());
    else devicePushes.get(runtime)?.({ kind: "effect", text: "", lang: DEFAULT_LOCALE, effects: [{ kind: "interrupt" }] });
    // The turn that it says is cut as a "stop" cuts it, before the screens are cleared: nothing of it is put there again.
    embodyOn(runtime, device)({ kind: "stop" });
    for (const takeBack of [...(spokenTurnsOf.get(device ?? runtime) ?? [])]) takeBack();
    const hub = screensOf(runtime, device);
    hub.dispatch({ kind: "clearCaption", atMs: hub.now() });
    for (const { shown } of hub.state.cards) hub.dispatch({ kind: "clearCard", atMs: hub.now(), cardId: shown.cardId });
    if (own) readOwnAnew(runtime);
  });
}

/** What Tavi's own device goes by of whoever it speaks for is read again: the words it listens for, and what it learned. */
function readOwnAnew(runtime: TaviRuntime): void {
  const learned = learnedSectorCache.get(runtime);
  if (learned !== undefined) learned.sectors = undefined;
  displayPreferenceReads.get(runtime)?.();
  const hints = deviceHintsStates.get(runtime);
  if (hints !== undefined) tellDeviceHints(runtime, hints);
}

/**
 * Offers what the agent may ask of a screen, once: in the chat of a device served by name of that device's screens, and
 * anywhere else of the owner's own. Each only while a screen that can show it is attached. `more` is of the owner's own device.
 */
function offerDisplayTools(runtime: TaviRuntime, more: Pick<DisplayToolDependencies, "proposePreference"> = {}): void {
  if (displayQuestions.has(runtime)) return;
  const { tasks } = runtime.store.asPort().repositories;
  displayQuestions.set(
    runtime,
    registerDisplayTools(runtime.tools, {
      ...displayToolDepsOf(runtime),
      ...more,
      named: {
        deviceOf: async (taskId) => {
          const chat = await tasks.get(taskId);
          const deviceId = chat === undefined ? undefined : deviceOfChat(chat);
          // What it spoke in for somebody it answers no more shows nothing there.
          return deviceId === undefined || runtime.holders.of(deviceId) !== chat?.principalId ? undefined : deviceId;
        },
        screensOf: (deviceId) => {
          const device = servedDevices.get(runtime)?.get(deviceId);
          return device === undefined ? undefined : namedScreensOf(runtime, device);
        },
      },
    }),
  );
}

/** The display tools' view of the owner's screens: its hub, and its privacy rule. */
function displayToolDepsOf(runtime: TaviRuntime): DisplayToolDependencies {
  return { hub: screensOf(runtime), mayShow: screenPrivacyOf(runtime) };
}

/** Each owner's plugins' screens, bound to its display hub as it starts: how to unbind them. */
const pluginScreenBinds = new WeakMap<object, () => void>();

/**
 * Plugins' screens (`provides: ["display"]`) on the owner's display hub, as each plugin starts: away from the device,
 * so they share the places screens on the network have. A person's input on one passes the device's `input` command
 * and the one gate on a stand-in connection of its own, as a `paired` screen's.
 */
function bindPluginScreens(runtime: TaviRuntime, state: DispatchState, requestShutdown: (reason: string) => void): () => void {
  const standIns = new Map<string, IpcConnection>();
  let inputs = 0;
  return runtime.pluginScreens.bind({
    attach: (sink) => {
      if (awayScreensBesides(runtime, sink.id) >= DISPLAY_MAX_SINKS - 1) return { ok: false, reason: "full" };
      return screensOf(runtime).attach(sink);
    },
    input: async (screen, input) => {
      let connection = standIns.get(screen.id);
      if (connection === undefined) {
        connection = standInScreenConnection("a plugin's screen");
        pluginScreenIds.set(connection, screen.id);
        standIns.set(screen.id, connection);
      }
      inputs += 1;
      const answer = await dispatchCommand(
        runtime,
        "device",
        { action: "input", input },
        connection,
        `${screen.id}-input-${String(inputs)}`,
        requestShutdown,
        state,
      );
      if (!answer.ok) throw new TaviError("UNAVAILABLE", answer.error?.message ?? "the screen's input was not taken");
      return answer.result as DeviceInputResult;
    },
    onRefused: (pluginId, reason) => runtime.logger.warn("a plugin's screen could not be attached", { plugin: pluginId, reason }),
  });
}

/**
 * A paired screen, attached on its connection as `lan:<name>` and sent only what it may show; a screen of that name
 * attached on another connection is let go first, so a page opened again takes its place.
 */
function attachLanScreen(
  runtime: TaviRuntime,
  connection: IpcConnection,
  requestId: string,
  screen: PairedScreenRecord,
  capabilities: DisplayCapabilities,
): { readonly ok: true; readonly subscriptionId: string } | IpcRefusal {
  const held = lanHeldOf(runtime);
  const earlier = held.get(screen.name);
  // One place is kept for a screen at the device, the only one that may approve.
  if (awayScreensBesides(runtime, `lan:${screen.name}`) >= DISPLAY_MAX_SINKS - 1)
    return {
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message: `at most ${String(DISPLAY_MAX_SINKS - 1)} screens away from the device (on the network, or a plugin's) are attached at a time`,
      },
    };
  if (earlier !== undefined && earlier.connection !== connection) letGoOfLanScreen(held, screen.name);
  const earlierName = lanScreenOf.get(connection);
  if (earlierName !== undefined && earlierName !== screen.name) letGoOfLanScreen(held, earlierName);
  lanScreenOf.set(connection, screen.name);
  const attached = attachConnectionScreen(
    runtime,
    connection,
    requestId,
    () => ({ id: `lan:${screen.name}`, trust: "paired", capabilities: pairedCapabilities(capabilities, screen) }),
    { keepSubscription: earlierName === screen.name },
  );
  if (!attached.ok) {
    lanScreenOf.delete(connection);
    displayConnections.delete(connection);
    if (held.get(screen.name)?.connection === connection) held.delete(screen.name);
    return attached;
  }
  if (held.get(screen.name)?.connection !== connection)
    connection.onClose(() => {
      if (held.get(screen.name)?.connection === connection) held.delete(screen.name);
    });
  held.set(screen.name, { connection, requestId, capabilities });
  return attached;
}

/** A paired screen let go: no more frames, and its connection may no longer send input. */
function letGoOfLanScreen(held: Map<DisplayScreenName, LanHeld>, name: DisplayScreenName): void {
  const screen = held.get(name);
  if (screen === undefined) return;
  held.delete(name);
  const subscription = displayHeldOf.get(screen.connection);
  if (subscription !== undefined) {
    subscription.release();
    screen.connection.dropSubscription(subscription.subscriptionId);
  }
  displayConnections.delete(screen.connection);
  lanScreenOf.delete(screen.connection);
}

/** A paired screen as `display list` shows it. */
function pairedScreenOf(screen: PairedScreenRecord, held: Map<DisplayScreenName, LanHeld>): PairedScreen {
  return { name: screen.name, pairedAt: screen.pairedAt, captions: screen.captions, cards: screen.cards, attached: held.has(screen.name) };
}

/** Each device owner's timer that scores its held notices again. */
const heldRescoring = new WeakMap<object, ReturnType<typeof setInterval>>();

/** The device folder a simulating owner keeps its stepped clock in (`device clock`). */
const simulatedClockFolders = new WeakMap<object, string>();

/** What the device's latest request was given: the held notices are scored again with it between requests. */
const deviceDepsOf = new WeakMap<object, DeviceCommandDependencies>();

/** Sends the watching sidecar a released notice's effect (`device.effect`); false when it could not be sent. */
type EffectPush = (effect: Extract<DeviceSensorResult, { kind: "effect" }>) => boolean;
/** How many spoken moves each owner has under way. */
const spokenMovesRunning = new WeakMap<object, number>();
/** What stops each owner's spoken moves (a motion command with no turn): a spoken stop aborts it, and a new one is made. */
const spokenMoveStops = new WeakMap<object, AbortController>();
function spokenMoveStop(runtime: object): AbortController {
  let stop = spokenMoveStops.get(runtime);
  if (stop === undefined) {
    stop = new AbortController();
    spokenMoveStops.set(runtime, stop);
  }
  return stop;
}

/** Each owner's watching sidecar, by the push its watch subscription gives. */
const devicePushes = new WeakMap<object, EffectPush>();

/**
 * Each owner's recognition hints (`createDeviceHints`), and the watches at device protocol 10 told of each change:
 * while one watches, a write to memory or to the workspace's settings compiles them again, and a list that moved is
 * sent as `device.hints`.
 */
interface DeviceHintsState {
  readonly hints: DeviceHints;
  readonly watchers: Set<(hints: RecognitionHints) => void>;
  stopListening: (() => void) | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}
const deviceHintsStates = new WeakMap<object, DeviceHintsState>();
/** How long after a write the hints are compiled again: a burst of writes is one. */
const DEVICE_HINTS_SETTLE_MS = 200;
/** Compiles them again, and tells whoever watches if they are others. */
function tellDeviceHints(runtime: TaviRuntime, state: DeviceHintsState): void {
  void (async () => {
    if (!(await state.hints.refresh())) return;
    // The counts are for `tavi device status`; the event carries the list alone (its schema is strict).
    const { cut: _cut, refused: _refused, ...hints } = await state.hints.current();
    for (const watcher of state.watchers) watcher(hints);
  })().catch((error: unknown) => runtime.logger.warn("the device's hints could not be compiled", { error: errorMessage(error) }));
}
const HINTS_WRITES = /(?:^|\.)memory\.|workspaceSettings\./u;

function deviceHintsStateOf(runtime: TaviRuntime, workspaceId: string): DeviceHintsState {
  const known = deviceHintsStates.get(runtime);
  if (known !== undefined) return known;
  const settings = runtime.store.asPort().repositories.workspaceSettings;
  const made: DeviceHintsState = {
    hints: createDeviceHints({
      own: async () => (await settings.get(workspaceId)).settings.voiceHints ?? [],
      memory: runtime.memory,
      actor: () => {
        const principalId = ownSpeaksFor(runtime);
        return principalId === undefined ? undefined : { workspaceId, principalId, caller: "device-hints", authority: "operator" };
      },
      nowMs: () => Date.parse(runtime.clock.now()),
    }),
    watchers: new Set(),
    stopListening: undefined,
    timer: undefined,
  };
  deviceHintsStates.set(runtime, made);
  return made;
}

/**
 * The sectors approved preference memories add to `voice.ignoreDirections` (`DEVICE_PREFERENCE_KEYS`), per owner:
 * read once, and again after a memory write, since speech, partials among it, asks for them each time.
 */
const learnedSectorCache = new WeakMap<object, { sectors: readonly VoiceSector[] | undefined }>();

async function learnedSectorsOf(runtime: TaviRuntime, workspaceId: string): Promise<readonly VoiceSector[]> {
  let cache = learnedSectorCache.get(runtime);
  if (cache === undefined) {
    const made: { sectors: readonly VoiceSector[] | undefined } = { sectors: undefined };
    runtime.store.onWrite((operation) => {
      if (/(?:^|\.)memory\./u.test(operation)) made.sectors = undefined;
    });
    learnedSectorCache.set(runtime, made);
    cache = made;
  }
  if (cache.sectors !== undefined) return cache.sectors;
  const actor = learningActor(runtime, workspaceId);
  const sectors = actor === undefined ? [] : learnedVoiceSectors((await runtime.memory.resolvePreferences({ actor })).preferences);
  // Read for somebody the device spoke for until just now, it is not kept.
  if (ownSpeaksFor(runtime) === actor?.principalId) cache.sectors = sectors;
  return sectors;
}

/** Whoever the device speaks for, as its learning acts for them. */
function learningActor(runtime: TaviRuntime, workspaceId: string): MemoryActor | undefined {
  const principalId = ownSpeaksFor(runtime);
  return principalId === undefined ? undefined : { workspaceId, principalId, caller: "device-learning", authority: "operator" };
}

/** How a proposal says what the person asked for, by the change. */
const DISPLAY_CHANGE_WORDS = {
  "text-larger": "display.learned.text.larger",
  "text-smaller": "display.learned.text.smaller",
  "night-dimmer": "display.learned.night.dimmer",
  "night-brighter": "display.learned.night.brighter",
} as const satisfies Record<DisplayPreferenceChange, string>;

/** Each owner whose screens are kept told what approved display preferences ask. */
const displayPreferenceReads = new WeakMap<object, () => void>();

/**
 * Keeps the owner's screens told what approved display preferences ask (`learnedDisplayPreferences`): read as the
 * owner starts and again after every memory write, one read after another; the scene sends `prefs` only when they
 * changed, so a person approving, rejecting or revoking one reaches every screen that takes them.
 */
function keepDisplayPreferences(runtime: TaviRuntime, workspaceId: string): void {
  if (displayPreferenceReads.has(runtime)) return;
  let reading: Promise<void> = Promise.resolve();
  const refresh = () => {
    reading = reading
      .then(async () => {
        const actor = learningActor(runtime, workspaceId);
        const prefs =
          actor === undefined ? {} : learnedDisplayPreferences((await runtime.memory.resolvePreferences({ actor })).preferences);
        const screens = screensOf(runtime);
        screens.dispatch({ kind: "prefs", atMs: screens.now(), prefs });
      })
      .catch((error: unknown) => runtime.logger.warn("the display preferences could not be read", { error: errorMessage(error) }));
  };
  displayPreferenceReads.set(runtime, refresh);
  runtime.store.onWrite((operation) => {
    if (/(?:^|\.)memory\./u.test(operation)) refresh();
  });
  refresh();
}

/**
 * Proposes the display preference the person asked for (`display.prefer`) as a memory they approve or reject. Not
 * while one under the same key still waits for them: they answer that first.
 */
async function proposeDisplayPreference(runtime: TaviRuntime, workspaceId: string, proposal: DisplayPreferenceProposal): Promise<boolean> {
  const actor = learningActor(runtime, workspaceId);
  if (actor === undefined) return false;
  const scope = { kind: "personal", principalId: actor.principalId } as const;
  const waiting = await runtime.memory.list({ actor, scope, kinds: ["preference"], statuses: ["proposed"] });
  if (waiting.some((record) => record.preferenceKey === proposal.key)) return false;
  const t = coreIn(await deviceReader(runtime).localeOf(workspaceId));
  const text = proposal.key === DISPLAY_TEXT_MIN_PX_KEY;
  const change = t(DISPLAY_CHANGE_WORDS[proposal.change]);
  const proposed = await runtime.deviceMemory.propose({
    actor: { ...actor, authority: "model" },
    scope,
    kind: "preference",
    preferenceKey: proposal.key,
    preference: { valueType: "json", value: proposal.value },
    title: text ? t("display.learned.text.title", { px: proposal.value }) : t("display.learned.night.title", { pct: proposal.value }),
    body: [
      text
        ? t("display.learned.text.body", { px: proposal.value, change })
        : t("display.learned.night.body", { pct: proposal.value, change }),
      ...(proposal.provenance === undefined ? [] : [t("display.learned.followsRead")]),
    ].join(" "),
    ...(proposal.provenance === undefined ? {} : { provenance: proposal.provenance }),
  });
  runtime.logger.info("proposed a display preference", { key: proposal.key, value: proposal.value, recordId: proposed.recordId });
  return true;
}

/**
 * Proposes `sector`, which `dismissals` requests from it were dismissed in, as a memory the person approves or rejects (`VOICE_IGNORE_DIRECTION_KEY_PREFIX`). Not while one
 * overlapping it waits or is in force, nor within `VOICE_LEARN_WINDOW_DAYS` of the person rejecting one that does.
 */
async function proposeVoiceSector(runtime: TaviRuntime, workspaceId: string, sector: VoiceSector, dismissals: number): Promise<void> {
  const actor = learningActor(runtime, workspaceId);
  if (actor === undefined) return;
  const scope = { kind: "personal", principalId: actor.principalId } as const;
  const known = await runtime.memory.list({ actor, scope, kinds: ["preference"], statuses: ["proposed", "approved", "rejected"] });
  const since = Date.parse(runtime.clock.now()) - VOICE_LEARN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  for (const record of known) {
    const other = sectorOfVoiceIgnoreDirectionKey(record.preferenceKey ?? "");
    if (other === undefined || !voiceSectorsOverlap(other, sector)) continue;
    if (record.status !== "rejected" || Date.parse(record.updatedAt) >= since) return;
  }
  const t = coreIn(await deviceReader(runtime).localeOf(workspaceId));
  const named = formatVoiceSector({ fromDeg: sector.fromDeg, toDeg: sector.toDeg });
  const proposed = await runtime.deviceMemory.propose({
    actor: { ...actor, authority: "model" },
    scope,
    kind: "preference",
    preferenceKey: voiceIgnoreDirectionKey(sector),
    preference: { valueType: "json", value: sector },
    title: t("voice.learned.title", { sector: named }),
    body: t("voice.learned.body", { sector: named, count: dismissals }),
  });
  runtime.logger.info("proposed a sector to ignore speech from", { sector: named, recordId: proposed.recordId });
}

/**
 * The person set `voice.ignoreDirections` by hand: their sectors win, so the memories that added learned ones are
 * revoked, each with the reason. A pending proposal stays for them to approve or reject.
 */
async function revokeLearnedSectors(runtime: TaviRuntime, workspaceId: string): Promise<void> {
  const actor = learningActor(runtime, workspaceId);
  if (actor === undefined) return;
  const scope = { kind: "personal", principalId: actor.principalId } as const;
  for (const record of await runtime.memory.list({ actor, scope, kinds: ["preference"], statuses: ["approved"] })) {
    if (sectorOfVoiceIgnoreDirectionKey(record.preferenceKey ?? "") === undefined) continue;
    await runtime.memory.revoke({ actor, recordId: record.recordId, reason: "voice.ignoreDirections was set by hand, and wins" });
  }
}
/** Adds a watch at device protocol 10 to those told of a change; answers its removal. */
function watchDeviceHints(runtime: TaviRuntime, workspaceId: string, send: (hints: RecognitionHints) => void): () => void {
  const state = deviceHintsStateOf(runtime, workspaceId);
  state.watchers.add(send);
  state.stopListening ??= runtime.store.onWrite((operation) => {
    if (!HINTS_WRITES.test(operation)) return;
    clearTimeout(state.timer);
    state.timer = setTimeout(() => tellDeviceHints(runtime, state), DEVICE_HINTS_SETTLE_MS);
    state.timer.unref?.();
  });
  return () => {
    state.watchers.delete(send);
    if (state.watchers.size > 0) return;
    state.stopListening?.();
    state.stopListening = undefined;
    clearTimeout(state.timer);
  };
}

/** Scores the held notices again and sends what is released to the watching sidecar; nothing while none watches. */
export async function rescoreHeldNotices(runtime: TaviRuntime): Promise<void> {
  const deps = deviceDepsOf.get(runtime);
  const push = devicePushes.get(runtime);
  if (deps === undefined || push === undefined) return;
  const effect = await rescoreHeld(deps);
  if (effect !== undefined && !push(effect)) throw new Error("the released notice could not be sent to the device");
}

/** The sidecar connections open now, by owner: a request that only a sidecar sends marks its connection as one. */
const liveSidecars = new WeakMap<object, Set<object>>();
const SIDECAR_ACTIONS: ReadonlySet<string | undefined> = new Set(["sensor", "watch", "utterance", "partial", "wake"]);

/**
 * Notes a sidecar's connection. When the last one closes, what the device's sensors said goes stale, as a home
 * system's does while its connection is down: presence is unknown, not the last thing seen, until one reports again.
 */
function noteSidecar(runtime: object, connection: { onClose(listener: () => void): unknown }, action: string | undefined): void {
  if (!SIDECAR_ACTIONS.has(action)) return;
  const live = liveSidecars.get(runtime) ?? new Set<object>();
  liveSidecars.set(runtime, live);
  if (live.has(connection)) return;
  live.add(connection);
  connection.onClose(() => {
    live.delete(connection);
    if (live.size > 0) return;
    const hub = loadedSensorHub(runtime);
    hub?.world.down(
      hub.ingress
        .sources()
        .map(({ source }) => source)
        .filter((source) => source === "device" || source.startsWith("device:")),
    );
  });
}

/** What `inspect snapshot` reads, on this owner: the newest 200 tasks, the operator's last heartbeat tick, the device's load. */
function inspectSnapshotDependencies(
  runtime: TaviRuntime,
  repositories: ReturnType<TaviRuntime["store"]["asPort"]>["repositories"],
): InspectSnapshotDependencies {
  return {
    tasks: async () => await repositories.tasks.list(200),
    task: async (taskId) => await repositories.tasks.get(taskId),
    label: async (task) => await taskContextLabel(runtime, task),
    plugins: async () =>
      (await runtime.plugins.registry.list()).map((plugin) => ({
        pluginId: plugin.id,
        state: snapshotPluginState(plugin),
      })),
    modelCalls: async (runId) => await runtime.modelAccounting.list(runId),
    modelCallEvent: async (row) => await runtime.modelAccounting.feedEvent(row),
    contexts: (taskId) => runtime.inspectHub.contexts(taskId),
    liveRevisions: async (revisionIds) => await repositories.memory.liveRevisionIds(revisionIds),
    lastTick: async () => {
      const principalId = runtime.access.resolveWorkspace(DEFAULT_WORKSPACE_ID)?.principalId;
      if (principalId === undefined) return undefined;
      const [tick] = await repositories.heartbeats.listTicks({ workspaceId: DEFAULT_WORKSPACE_ID, principalId, limit: 1 });
      return tick;
    },
    tickEvent: heartbeatTickEvent,
    device: () => {
      // Only an owner that reads its board has a load to tell: a device's.
      const qos = deviceQoses.get(runtime);
      if (qos === undefined) return undefined;
      const hub = loadedSensorHub(runtime);
      const switches = sensorStateOf(runtime);
      return deviceStateEvent(
        qos.current,
        hub === undefined
          ? undefined
          : {
              sources: hub.ingress.sources(),
              muted: switches.muted,
              paused: switches.paused,
              ignoredSpeech: switches.ignoredSpeech.total,
            },
      );
    },
  };
}

/** Tells the inspector feed the device's state (`device.state`): the load `qos`, and the sensors' counts and switches, while someone watches. */
function tellDeviceState(runtime: TaviRuntime, qos: QosState): void {
  if (!runtime.inspectHub.active("device.state")) return;
  const hub = loadedSensorHub(runtime);
  const switches = sensorStateOf(runtime);
  inspectDeviceState(
    runtime.inspectHub,
    qos,
    hub === undefined
      ? undefined
      : {
          sources: hub.ingress.sources(),
          muted: switches.muted,
          paused: switches.paused,
          ignoredSpeech: switches.ignoredSpeech.total,
        },
  );
}

/** Each owner's reading of its board's load, told to whichever sidecar connection watches (`device watch`). */
const deviceQoses = new WeakMap<object, DeviceQos>();
export function deviceQosOf(runtime: TaviRuntime): DeviceQos {
  const known = deviceQoses.get(runtime);
  if (known !== undefined) return known;
  const made = createDeviceQos(
    undefined,
    undefined,
    (reading) => {
      loadedSensorHub(runtime)?.world.note({ kind: "throttled", throttled: reading.throttled });
      embodimentOf(runtime).dispatch({ kind: "boardPressure", minimal: qosLevelOf(reading).level === "minimal" });
    },
    undefined,
    // The inspector feed is told each change of the load, with the sensors' counts as `tavi device status` shows them.
    (state) => tellDeviceState(runtime, state),
  );
  deviceQoses.set(runtime, made);
  return made;
}

/**
 * The longer side of the frame a device's camera is asked for now: sized to what `tavi models bench --vision`
 * measured of Home's model, within the workspace's `camera.glanceBudgetMs`, and smaller while the board is pressed.
 */
async function cameraGlanceEdge(runtime: TaviRuntime, workspace: string): Promise<number> {
  const { bench, budgetMs } = await homeVisionOf(runtime, workspace);
  return glanceEdgeOf(bench, budgetMs, deviceQosOf(runtime).current.level);
}

/** Each owner's device camera, reached through whichever sidecar connection watches it (`device watch`). */
const deviceCameras = new WeakMap<object, DeviceCamera>();
export function deviceCameraOf(runtime: object): DeviceCamera {
  const known = deviceCameras.get(runtime);
  if (known !== undefined) return known;
  const made = createDeviceCamera();
  deviceCameras.set(runtime, made);
  return made;
}

/** A device turn's speech stream, its stages logged when the owner keeps a log (`state.deviceStages`). */
function timedTurn(state: DispatchState, transform: SpeechTransform, operationKey: string): SpeechTransform {
  const record = state.deviceStages;
  return record === undefined ? transform : timedSpeech(transform, record, operationKey);
}

/** How a workspace shapes its device turns' speech. */
type VoiceSpeech = Required<Pick<SpeechStreamOptions, "shortFirstChunk" | "moodTag">>;

/** A device turn's speech as its workspace sets it: the first words cut short (`voice.shortFirstChunk`), the mood tag taken off (`voice.moodTag`). */
function voiceSpeechOf(settings: WorkspaceSettings): VoiceSpeech {
  return { shortFirstChunk: shortFirstChunkOn(settings), moodTag: moodTagOn(settings) };
}

/**
 * The options of a device turn's speech stream, its approvals recorded as asked and its chunks noted as the turn
 * `operationKey` admitted (`spokenReplies`), when it is known.
 */
function spokenOptions(
  runtime: TaviRuntime,
  state: DispatchState,
  fromStart: boolean,
  voice: VoiceSpeech,
  operationKey?: string,
  connection?: IpcConnection,
): SpeechStreamOptions {
  const device = connection === undefined ? undefined : namedConnections.get(connection);
  const named = device !== undefined;
  // A card reaches a device that watches, which it may begin, or stop, in the middle of a turn.
  const takesCards = connection !== undefined && named && deviceProtocolVersionOf(connection) >= CARDS_SINCE;
  const onCard = (): boolean => takesCards && runtime.deviceCards.watched(device.id);
  return {
    fromStart,
    ...voice,
    ...(operationKey === undefined
      ? {}
      : {
          spoken: (taskId: string) => {
            // A new turn's chunks are numbered from 0 under Home's task, which every turn shares: the last turn's are
            // forgotten as its first words come, so this one's are timed and tracked from their own words. A device
            // rejoining a turn under way names no operation key, and keeps what was noted of it.
            playbackOf(device ?? runtime).forget(taskId);
            // What the device said of the last turn's chunks is not this turn's: they are numbered from 0 again.
            saidThrough.delete(device ?? runtime);
            heardOf.delete(device ?? runtime);
            return runtime.spokenReplies.begin(taskId, operationKey);
          },
        }),
    voiceApprovable: named ? () => false : voiceApprovableOn(runtime),
    filler: { delayMs: FILLER_DELAY_MS, choose: fillerChooserOf(runtime), stillWorkingMs: STILL_WORKING_AFTER_MS },
    onCard,
    asked: (event) => {
      // A named device answers on a card, where it has one, and never with `device decide`.
      if (device !== undefined) {
        if (onCard()) runtime.deviceCards.asked(device.id, event);
        return;
      }
      const { approvalId } = event;
      state.deviceAsked.delete(approvalId);
      state.deviceAsked.add(approvalId);
      for (const oldest of state.deviceAsked) {
        if (state.deviceAsked.size <= DEVICE_ASKED_MAX) break;
        state.deviceAsked.delete(oldest);
      }
    },
  };
}

/** What `decideRound` needs from the owner's runtime. */
function decisionDependencies(runtime: TaviRuntime, target: OwnerModelTarget): DecideRoundDependencies {
  return {
    ...(runtime.channelName === undefined ? {} : { channelName: runtime.channelName }),
    repositories: runtime.store.asPort().repositories,
    workflow: runtime.workflow,
    scheduleFires: runtime.scheduleFires,
    ownerSession: runtime.ownerSession,
    target,
    targetForTask: async (task) => {
      const target = await runtime.taskRouting.effectiveTarget?.(
        { workspaceId: task.workspaceId, principalId: task.principalId },
        task.taskId,
      );
      return target === undefined ? undefined : { ...target, source: "saved-task-route" };
    },
    streamHead: (taskId) => runtime.runEventBus.head(taskId),
  };
}

/** An owner's answer to one command. */
type CommandAnswer = { ok: boolean; result?: unknown; error?: IpcRefusal["error"] };

/**
 * Reads again who acts in each workspace, after `change`. Its failure is logged, never the command's answer: the
 * change itself was made, and the next message from a channel reads it again.
 */
const peopleReadAgain = (runtime: TaviRuntime, change: string): Promise<void> =>
  runtime
    .refreshPeople()
    .catch((error: unknown) =>
      runtime.logger.error(`who may act here could not be read again after ${change}`, { error: errorMessage(error) }),
    );

/**
 * After somebody left a chat or the home: a turn of theirs still running there is stopped, and what the others wrote
 * while it was theirs is sent on.
 */
const stopOutsiders = async (runtime: TaviRuntime, workspaceId: string): Promise<void> => {
  const { repositories } = runtime.store.asPort();
  try {
    for (const taskId of await repositories.tasks.outsidersTurns(workspaceId)) runtime.abortRegistry.abort(taskId);
    for (const taskId of await repositories.transcripts.steeredTasks(workspaceId))
      await handOnSteers(
        {
          repositories,
          localMessaging: runtime.localMessaging,
          now: () => runtime.clock.now(),
          log: (level, message, fields) => runtime.logger[level](message, fields),
        },
        taskId,
      );
  } catch (error) {
    runtime.logger.error("the turns of somebody who left could not be stopped", { error: errorMessage(error) });
  }
};

/**
 * Whether a request reaches only what is its person's. The terminal, and the page of a home with one person, see
 * everybody's in the workspace, the people allowed from a channel among them.
 */
const reachesOwnOnly = (state: DispatchState, caller: Caller): boolean =>
  caller.via === "sign-in" || (caller.via === "link" && state.accounts?.hub.mode() === "hub");

async function accountsOf(state: DispatchState): Promise<Accounts> {
  if (state.openAccounts === undefined) throw new TaviError("UNAVAILABLE", "the owner is still starting");
  return state.accounts ?? (await state.openAccounts());
}

async function doorOf(runtime: TaviRuntime, state: DispatchState): Promise<Door> {
  const open = async (): Promise<Door> => {
    const { openDoor } = await import("../features/door/owner.js");
    const door = await openDoor({
      settings: {
        get: async (key) => await runtime.store.getMeta(key),
        set: async (key, value) => await runtime.store.setMeta(key, value, runtime.clock.now()),
      },
      secrets: createDoorSecretStore(runtime.dataDirectory),
      devices: {
        ...runtime.devices,
        // The door keeps the device's own connection for a while, for a board that comes back: this says at once that one went.
        wasHere: async (id, part) => {
          lastValuesOf(runtime).went(id);
          await runtime.devices.wasHere(id, part);
        },
      },
      asks: async (unit) => await (await joinerOf(runtime, state)).asks(unit),
      reveals: async (said) => (await joinerOf(runtime, state)).reveals(said),
      folderOf: (id) => namedDeviceFolder(runtime.dataDirectory, id),
      now: () => new Date(runtime.clock.now()),
      newId: (prefix) => runtime.clock.newId(prefix),
      onError: (message, error) => runtime.logger.warn(message, { error: errorMessage(error) }),
    });
    if (state.shutdown.signal.aborted) door.close();
    else state.shutdown.signal.addEventListener("abort", door.close, { once: true });
    return door;
  };
  state.door ??= open().catch((error: unknown) => {
    delete state.door;
    throw error;
  });
  return await state.door;
}

/** The one there is: the door tells it of the units that ask, and a person sees them there. */
async function joinerOf(runtime: TaviRuntime, state: DispatchState): Promise<UnitJoiner> {
  state.joiner ??= unitJoiner(runtime).catch((error: unknown) => {
    delete state.joiner;
    throw error;
  });
  return await state.joiner;
}

async function unitJoiner(runtime: TaviRuntime): Promise<UnitJoiner> {
  const [{ createUnitJoiner }, { HOST_ADDRESSES, homeAddresses }] = await Promise.all([
    import("../features/join/owner.js"),
    import("../features/hub/addresses.js"),
  ]);
  return createUnitJoiner({
    addresses: () => homeAddresses(HOST_ADDRESSES),
    own: () => Object.values(HOST_ADDRESSES.interfaces()).flatMap((entries) => (entries ?? []).map(({ address }) => address)),
    now: () => Date.parse(runtime.clock.now()),
    warn: (message, error) => runtime.logger.warn(message, { error: errorMessage(error) }),
  });
}

/** What a request comes with beside its payload, from the owner itself: nothing here is ever a client's word. */
interface RequestOrigin {
  /** A device's turn (`device utterance`): its `run` subscription carries what to say, in this language. */
  readonly speech?: Locale;
  /** What the owner itself asks of a `run` it starts (`OwnerRunRequest`). */
  readonly ownerRun?: OwnerRunRequest | undefined;
  /** Who it is from, checked before it is run; absent, the main admin at the front end the connection is. */
  readonly caller?: Caller;
}

/**
 * Commands an authenticated client may invoke.
 *
 * This handles exactly the commands the handshake advertises
 * (`DISPATCHED_IPC_COMMANDS`), and it answers them through the same document builders and
 * the same cancellation transaction as the direct CLI path, so an attached
 * caller cannot receive a different answer than an unattached one.
 */
async function dispatchCommand(
  runtime: TaviRuntime,
  command: string,
  payload: unknown,
  connection: IpcConnection,
  requestId: string,
  requestShutdown: (reason: string) => void,
  state: DispatchState,
  { speech, ownerRun, caller = hostCaller(connection?.viaBridge() === true) }: RequestOrigin = {},
): Promise<CommandAnswer> {
  // Once shutdown begins nothing new starts. A client may still release what it
  // holds, and may still `abort` — it only stops work, and during a drain it is
  // how an operator ends the run holding shutdown up. Its subscriptions keep
  // receiving the ends of runs that finish inside the drain.
  if (state.stopping && command !== "unsubscribe" && command !== "abort") {
    return refuseKeyed("UNAVAILABLE", "error.owner.shuttingDown");
  }
  const repositories = runtime.store.asPort().repositories;
  const principalOf = actingAs(runtime.access, caller);
  /** Whoever this connection is, as somebody who asks what the home has. */
  const catalogueOfCaller = (workspaceId: string = state.target.workspaceId): CatalogueAsker =>
    catalogueAskerOf(runtime, workspaceId, { isAdmin: caller.role === "admin", id: principalOf(workspaceId) ?? HOUSEHOLD_PRINCIPAL_ID });
  /** What of the home they have: all that a chat's page or its export names of it to them. */
  const homeOfCaller = async (workspaceId?: string): Promise<readonly CatalogueEntry[]> => {
    const { entriesFor } = await import("../features/catalogue/command.js");
    return await entriesFor(catalogueOfCaller(workspaceId));
  };
  /** Of what a chat's event shows of the home, what they have: read when the event comes, since a home changes. */
  const shownToCaller =
    (workspaceId: string) =>
    async (shows: readonly Shown[]): Promise<readonly Shown[]> =>
      shownIn(await homeOfCaller(workspaceId), shows);
  const ownOnly = reachesOwnOnly(state, caller);
  // The target this owner runs now, in the workspace the command names,
  // read once a command needs it.
  let target: Promise<OwnerModelTarget> | undefined;
  const ownerTarget = (): Promise<OwnerModelTarget> =>
    (target ??= liveTarget(runtime.store.services.modelConfig, {
      ...state.target,
      workspaceId: commandWorkspace ?? state.target.workspaceId,
    }));
  // Parse before any handler reads the payload: every schema lives in
  // contracts, and reading through `as` casts would let a handler ignore its
  // own `action` or pass an unbounded `limit` straight to the repository.
  // The providers and routine bindings, read again after a `models`, `credentials` or `search` write, so the first model
  // or search provider takes effect with no restart. Its failure is logged, never the command's answer.
  const refreshProvidersAfterWrite = (): Promise<void> =>
    runtime
      .refreshProviders()
      .catch((error: unknown) =>
        runtime.logger.error("providers could not be read again after a configuration change", { error: errorMessage(error) }),
      );
  // A page names no principal: a routine it names is addressed as its owner's —
  // the workspace's, or a person's from Settings → People — and a list is the workspace's.
  let routinesOfWorkspace = false;
  let routineOwnerRevoked = false;
  if (command === "routines" && isRecord(payload) && ownOnly) {
    // Their own, whoever the page names: another person's routine is not found.
    const workspaceId = typeof payload["workspaceId"] === "string" ? payload["workspaceId"] : DEFAULT_WORKSPACE_ID;
    const principalId = principalOf(workspaceId);
    if (principalId === undefined)
      return refuseKeyed("NOT_AUTHORIZED", "error.access.notAllowedInWorkspace", { principalId: actorOf(caller), workspaceId });
    payload = { ...payload, principalId };
  } else if (command === "routines" && isRecord(payload)) {
    const input = payload;
    const workspaceId = input["workspaceId"];
    // A principal named by the caller acts in the workspace — its own, or a person allowed there — or is refused:
    // a routine is never made for, nor run as, anyone else, nor reached past the revoked-owner check below.
    if (
      typeof input["principalId"] === "string" &&
      typeof workspaceId === "string" &&
      !runtime.access.actsIn(workspaceId, input["principalId"])
    ) {
      return refuseKeyed("NOT_AUTHORIZED", "error.access.notAllowedInWorkspace", { principalId: input["principalId"], workspaceId });
    }
    if (input["principalId"] === undefined && typeof workspaceId === "string") {
      const ref: { routineId?: string; runId?: string; jobId?: string } = {};
      for (const key of ["routineId", "runId", "jobId"] as const) {
        const value = input[key];
        if (typeof value === "string") ref[key] = value;
      }
      // A copy (Duplicate) is made for the owner of the routine it copies, as a reminder's copy is.
      const copied = input["copyOf"];
      if (ref.routineId === undefined && typeof copied === "string") ref.routineId = copied;
      const owner = Object.keys(ref).length === 0 ? undefined : await runtime.routines.ownerOf(workspaceId, ref);
      // A revoked person's routine is kept, so it can be seen and archived, and nothing more.
      routineOwnerRevoked = owner !== undefined && !runtime.access.actsIn(workspaceId, owner);
      if (routineOwnerRevoked && !REVOKED_OWNER_ROUTINE_ACTIONS.has(String(input["action"]))) {
        return refuseKeyed("NOT_AUTHORIZED", "error.routine.ownerRevoked", { owner: String(owner), action: String(input["action"]) });
      }
      payload = { ...input, principalId: owner ?? runtime.access.resolveWorkspace(workspaceId)?.principalId };
      routinesOfWorkspace = input["action"] === "list" && Object.keys(ref).length === 0;
    }
  }
  const parsed = parseCommandPayload(command as IpcCommand, payload);
  if (!parsed.ok) {
    return { ok: false, error: { code: parsed.code ?? "INVALID_INPUT", message: parsed.message } };
  }
  // A turn is shown as said to the device its key names: only the owner starts one under such a key.
  const runKey = command === "run" ? (parsed.value as IpcParsedPayload<"run">).operationKey : "";
  if (ownerRun === undefined && isDeviceOperationKey(runKey))
    return { ok: false, error: { code: "INVALID_INPUT", message: RESERVED_OPERATION_KEY_MESSAGE } };
  const beyond = refusedLevel(
    caller,
    command as IpcCommand,
    parsed.value as IpcParsedPayload<IpcCommand>,
    state.accounts?.hub.mode() === "hub",
  );
  if (beyond !== undefined) return beyond;
  const viewer: ChatViewer = { principalOf, ownOnly, admin: caller.role === "admin" };
  /** The language this page reads plugins' words in; none for a terminal, whose listings stay English. */
  const pluginLocaleOf = async (workspaceId = DEFAULT_WORKSPACE_ID) =>
    await canvasPluginLocale(repositories.workspaceSettings, workspaceId, isPage(caller), principalOf(workspaceId));
  // One gate for every command: whatever chat a request names is its person's, or one they were added to, or is not found.
  const elsewhere = await refusedChatReference(viewer, repositories, command, parsed.value);
  if (elsewhere !== undefined) return elsewhere;
  /** Whose things a list holds: all of the one chat it is narrowed to, which the gate just let by, else the caller's own. */
  const listedOf = (workspaceId: string, narrowedTo: string | undefined): string | undefined =>
    narrowedTo === undefined ? listedFor(viewer, workspaceId) : undefined;
  /** Whether a request is about what is the household's, and whom it is answered for: `levels.ts` said who may ask it. */
  const isOfHousehold = (value: object): boolean => "household" in value && value.household === true;
  const whoseOf = (value: object): typeof principalOf =>
    isOfHousehold(value)
      ? (workspaceId) => (runtime.access.actsIn(workspaceId, HOUSEHOLD_PRINCIPAL_ID) ? HOUSEHOLD_PRINCIPAL_ID : undefined)
      : principalOf;
  const named = (parsed.value as { readonly workspaceId?: unknown } | null)?.workspaceId;
  const commandWorkspace = typeof named === "string" ? named : undefined;
  // One handler per command: the table is exhaustive over `IpcCommand`, so a
  // command the contract declares and the owner does not answer stops the build.
  const routes: { readonly [C in IpcCommand]: (value: IpcParsedPayload<C>) => Promise<CommandAnswer> } = {
    approvals: async (approvalsInput) => {
      if (approvalsInput.action === "show") {
        // The audit trail of one task's rounds, in the caller's workspace only.
        const task = approvalsInput.taskId === undefined ? undefined : await repositories.tasks.get(approvalsInput.taskId);
        if (task === undefined || task.workspaceId !== (approvalsInput.workspaceId ?? DEFAULT_WORKSPACE_ID)) {
          return approvalsInput.taskId === undefined
            ? refuseKeyed("NOT_FOUND", "error.task.notInWorkspaceUnnamed")
            : refuseKeyed("NOT_FOUND", "error.task.notInWorkspace", { taskId: approvalsInput.taskId });
        }
        const shown: ApprovalsShowResult = {
          taskId: task.taskId,
          rounds: await repositories.approvalRounds.listForTask(task.taskId),
          events: await repositories.approvalRounds.listEvents(task.taskId),
          calls: approvalCallsOf(
            await repositories.approvals.listForTask(task.taskId),
            toolResultRedactionOn((await repositories.workspaceSettings.get(task.workspaceId)).settings),
          ),
        };
        return { ok: true, result: shown };
      }
      if (approvalsInput.action === "approve" || approvalsInput.action === "reject") {
        // The offline command's semantics over IPC: one verdict for
        // every call of the pending round, `--call`/a row id only asserting
        // that it is the round's one call. Decided through `approve`'s path,
        // so the two cannot answer differently.
        const taskId =
          approvalsInput.taskId ??
          (approvalsInput.approvalId === undefined ? undefined : (await repositories.approvals.get(approvalsInput.approvalId))?.taskId);
        if (taskId === undefined) {
          return {
            ok: false,
            error: {
              code: approvalsInput.approvalId === undefined ? "INVALID_INPUT" : "NOT_FOUND",
              message:
                approvalsInput.approvalId === undefined
                  ? `approvals ${approvalsInput.action} needs a task id or an approval id`
                  : `approval ${approvalsInput.approvalId} does not exist`,
            },
          };
        }
        return await decideRound(decisionDependencies(runtime, await ownerTarget()), {
          taskId,
          ...(approvalsInput.expectTarget === undefined ? {} : { expectTarget: approvalsInput.expectTarget }),
          workspaceId: approvalsInput.workspaceId ?? DEFAULT_WORKSPACE_ID,
          verdict: approvalsInput.action,
          ...definedOnly({
            callId: approvalsInput.callId,
            approvalId: approvalsInput.approvalId,
            decidedBy: deciderOf(caller, approvalsInput.decidedBy),
            note: approvalsInput.note,
            scope: approvalsInput.scope,
          }),
          // The page may decide through this family too.
          via: isPage(caller) ? "bridge" : "cli",
        });
      }
      const workspaceId = approvalsInput.workspaceId ?? DEFAULT_WORKSPACE_ID;
      // The canvas reads the inbox's labels (where a round was asked, what its chat read) in the reader's language;
      // a terminal's list and `--format json` keep them English.
      const inboxWords = async (): Promise<CoreT> =>
        isPage(caller)
          ? await channelWords(workspaceLocaleOf(repositories.workspaceSettings), { workspaceId, principalId: principalOf(workspaceId) })
          : coreEnglish;
      if (approvalsInput.action === "answer") {
        // A question answered from the web or a terminal, whichever
        // channel its task started from.
        const principalId = principalOf(workspaceId);
        if (principalId === undefined || approvalsInput.taskId === undefined || approvalsInput.answer === undefined) {
          return { ok: false, error: { code: "INVALID_INPUT", message: "approvals answer needs a task, an answer and a known workspace" } };
        }
        const via = isPage(caller) ? "bridge" : "cli";
        return await answerNeed(
          {
            repositories,
            channelApprovals: runtime.channelApprovals,
            operatorOf: (id) => runtime.access.resolveWorkspace(id)?.principalId,
            admin: caller.role === "admin",
          },
          {
            actor: { workspaceId, principalId, caller: via, authority: "operator" },
            taskId: approvalsInput.taskId,
            answer: approvalsInput.answer,
            via,
            ...(approvalsInput.waitId === undefined ? {} : { waitId: approvalsInput.waitId }),
          },
        );
      }
      if (approvalsInput.action === "needs") {
        // Everything waiting on a person, as one queue.
        const needs = await listNeeds(
          repositories,
          {
            workspaceId,
            principalId: listedOf(workspaceId, approvalsInput.taskId ?? approvalsInput.rootTaskId),
            household: withHousehold(viewer),
            ...(approvalsInput.taskId === undefined ? {} : { taskId: approvalsInput.taskId }),
            // A root chat's workers' questions and handoffs, answered from the root.
            ...(approvalsInput.rootTaskId === undefined ? {} : { rootTaskId: approvalsInput.rootTaskId }),
            ...(approvalsInput.limit === undefined ? {} : { limit: approvalsInput.limit }),
          },
          runtime.channelName,
          await inboxWords(),
        );
        return { ok: true, result: needs };
      }
      if (approvalsInput.action === "history") {
        // Every decision made before, across the workspace's tasks:
        // approvals, reviews and questions,
        // newest first. Nothing in it carries a call's input or an artifact's body.
        const {
          action: _action,
          workspaceId: _workspaceId,
          limit,
          cursor,
          kinds,
          states,
          since,
          until,
          toolId,
          principalId,
          taskId,
        } = approvalsInput;
        const history = await repositories.approvalInbox.history({
          workspaceId,
          limit: limit ?? APPROVAL_HISTORY_DEFAULT_LIMIT,
          ...definedOnly({
            cursor,
            kinds,
            states,
            since,
            until,
            toolId,
            principalId: listedOf(workspaceId, taskId) ?? principalId,
            taskId,
          }),
          household: withHousehold(viewer),
        });
        return { ok: true, result: withChannels(history, runtime.channelName, await inboxWords()) };
      }
      // The queue an operator needs to see *while* the daemon runs, without
      // stopping `serve` to look at it. `list` is the read-only half;
      // `approve`/`reject` are decided above, through `decideRound`. Scoped to
      // the workspace in SQL, oldest first, so another workspace's rows can
      // never crowd this one's out. With `taskId`, that task's rows only: an
      // attached run lists the round it is about to ask.
      const pending = await repositories.approvalInbox.pending({
        workspaceId,
        ...definedOnly({ principalId: listedOf(workspaceId, approvalsInput.taskId) }),
        household: withHousehold(viewer),
        // Already bounded by `ApprovalsPayloadSchema` (`.max(1000)`).
        limit: approvalsInput.limit ?? 50,
        ...(approvalsInput.taskId === undefined ? {} : { taskId: approvalsInput.taskId }),
        ...(approvalsInput.cursor === undefined ? {} : { cursor: approvalsInput.cursor }),
      });
      // A Home's or a messaging chat's rounds, asked once per task: a round's calls share their chat.
      const taskIds = [...new Set(pending.rows.map((row) => row.taskId))];
      // A display badge only ("Allow until tomorrow"): one that cannot be judged is not shown; granting judges it again, and refuses.
      const lasting = new Map(
        await Promise.all(taskIds.map(async (taskId) => [taskId, await lastingChat(repositories, taskId).catch(() => false)] as const)),
      );
      const listedWords = await inboxWords();
      const listed: ApprovalsListResult = {
        // Projected, never the whole `TaskRecord` or the call's input: the
        // prompt, the final text and the input are unbounded enough to
        // overflow the IPC frame. A card reads the
        // call's one-line headline instead.
        rows: pending.rows.map((row) => ({
          ...approvalListRowOf(row, runtime.channelName, listedWords),
          ...(lasting.get(row.taskId) === true ? { lastingChat: true as const } : {}),
        })),
        truncated: pending.truncated,
        ...(pending.nextCursor === undefined ? {} : { nextCursor: pending.nextCursor }),
      };
      return { ok: true, result: listed };
    },
    tasks: async (value) => {
      // The parsed value, not the raw payload: whatever the schema checks or defaults is what is read.
      const taskInput = value;
      if ("action" in taskInput && taskInput.action === "list") {
        const { action: _action, ...asked } = taskInput;
        const listedIn = asked.workspaceId ?? DEFAULT_WORKSPACE_ID;
        // A page lists what is there for its person, whoever it names.
        const reader = listedFor(viewer, listedIn);
        const { principalId: _whose, ...theirs } = asked;
        const filters = reader === undefined ? asked : { ...theirs, workspaceId: listedIn };
        // Asked for their own alone, as a page asks for their Home: the household's is no admin's own.
        const alsoHousehold = withHousehold(viewer) && !(reader !== undefined && asked.principalId === reader);
        const page = await runtime.store.listTaskSessions(filters, {
          reader,
          household: alsoHousehold,
          marksOf: principalOf(listedIn),
          accounts: await accountsAreOn(runtime.store),
        });
        // A chat's notes are counted as the operator keeps them, as its panel lists them: by the memory
        // service, after the page query, never by the list's own SQL.
        // A list without a workspace spans every one: each workspace's rows are counted as its operator keeps them.
        const byWorkspace = new Map<string, string[]>();
        for (const row of page.rows) byWorkspace.set(row.workspaceId, [...(byWorkspace.get(row.workspaceId) ?? []), row.taskId]);
        const counted = await Promise.all(
          [...byWorkspace].map(async ([workspaceId, taskIds]) => {
            const principalId = principalOf(workspaceId);
            if (principalId === undefined) return {};
            return (await runtime.memory.counts({ actor: { principalId, workspaceId, caller: "tasks", authority: "operator" }, taskIds }))
              .chatNotes;
          }),
        );
        const notes: Readonly<Record<string, number>> = Object.assign({}, ...counted);
        const listed = {
          ...page,
          rows: page.rows.map((row) => (notes[row.taskId] === undefined ? row : { ...row, chatNotes: notes[row.taskId] })),
        };
        return { ok: true, result: listed };
      }
      if ("action" in taskInput && taskInput.action === "sidebar") {
        const workspaceId = taskInput.workspaceId ?? DEFAULT_WORKSPACE_ID;
        const reader = listedFor(viewer, workspaceId);
        const principalId = principalOf(workspaceId);
        if (principalId === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
        const accountsOn = await accountsAreOn(runtime.store);
        const [{ chats, devices: marks }, layout, { sidebarDevices }, listened, { settings }] = await Promise.all([
          runtime.store.sidebarChats(workspaceId, {
            reader,
            household: withHousehold(viewer),
            marksOf: principalId,
            accounts: accountsOn,
          }),
          repositories.sidebar.layout({ workspaceId, principalId }),
          import("../features/device/sidebar.js"),
          listenedOf(runtime, state),
          repositories.workspaceSettings.get(workspaceId),
        ]);
        // Devices are served in one workspace: another one's sidebar has none.
        const devices =
          workspaceId !== state.target.workspaceId
            ? []
            : await sidebarDevices(
                {
                  registry: runtime.devices,
                  holderOf: (id) => runtime.holders.of(id),
                  accountsOn,
                  watched: async (device) => await watchedNow(runtime, state, device),
                  listened,
                  rooms: settings.home?.rooms.map(({ name }) => name) ?? [],
                },
                viewer,
                principalId,
                marks,
              );
        const result: TaskSidebarResult = {
          action: "sidebar",
          ...chats,
          devices: [...devices],
          layout,
        };
        return { ok: true, result };
      }
      if ("action" in taskInput && taskInput.action === "prompts") {
        const { action: _action, ...filters } = taskInput;
        const prompts = await runtime.store.taskPrompts(filters);
        // One answer for a task that does not exist and one in another workspace, so a read never says which.
        if (prompts === undefined) return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: filters.taskId });
        return { ok: true, result: prompts };
      }
      if ("action" in taskInput && taskInput.action === "transcript") {
        // As `prompts`: a task in another workspace reads as one that does not exist.
        const record = await repositories.tasks.get(taskInput.taskId);
        const missing = taskNotFound(record, taskInput);
        if (missing !== undefined) return missing;
        const page = await repositories.transcripts.page(taskInput.taskId, {
          ...(taskInput.before === undefined ? {} : { before: taskInput.before }),
          limit: taskInput.limit ?? TRANSCRIPT_PAGE_DEFAULT,
        });
        // A chat is read by everybody who may open it, and what it showed of the home only by whoever has that: it is
        // stored as the one who asked saw it, and somebody added since is sent what is theirs of it.
        return { ok: true, result: pageShows(page) ? pageShownIn(page, await homeOfCaller(record?.workspaceId)) : page };
      }
      if ("action" in taskInput && taskInput.action === "notices") {
        // A chat's newest notices, read as its transcript is.
        const missing = taskNotFound(await repositories.tasks.get(taskInput.taskId), taskInput);
        if (missing !== undefined) return missing;
        return {
          ok: true,
          result: {
            notices: [...(await repositories.transcripts.notices(taskInput.taskId, { limit: taskInput.limit ?? NOTICES_LIST_DEFAULT }))],
          },
        };
      }
      if ("action" in taskInput && taskInput.action === "label") {
        // The chat's context label, as the gate reads it now: the header's taint chip.
        const task = await repositories.tasks.get(taskInput.taskId);
        if (task === undefined || (taskInput.workspaceId !== undefined && task.workspaceId !== taskInput.workspaceId)) {
          return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: taskInput.taskId });
        }
        const answer: TaskLabelAnswer = { taskId: task.taskId, contextLabel: await taskContextLabel(runtime, task) };
        return { ok: true, result: answer };
      }
      if ("action" in taskInput && taskInput.action === "stop-handoff") {
        const task = await repositories.tasks.get(taskInput.taskId);
        if (task === undefined || (taskInput.workspaceId !== undefined && task.workspaceId !== taskInput.workspaceId)) {
          return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: taskInput.taskId });
        }
        const withdrawn = await runtime.withdrawHandoffs(task.taskId, actorOf(caller));
        if (withdrawn === 0)
          return { ok: false, error: { code: IPC_NOT_RUNNING, message: `Task ${task.taskId} is not waiting on a browser handoff` } };
        return { ok: true, result: { taskId: task.taskId, withdrawn } };
      }
      if ("action" in taskInput) {
        const workspaceId = taskInput.workspaceId ?? DEFAULT_WORKSPACE_ID;
        const closePages = async (taskIds: readonly string[], reason: string): Promise<void> => {
          const { closeSession } = browserDependencies(runtime, repositories, viewer);
          for (const { sessionId } of await repositories.browserHistory.sessions({ workspaceId, taskIds, open: true, limit: 100 }))
            if ((await closeSession?.(sessionId, reason)) !== true)
              await repositories.browserHistory.close({ sessionId, closedAt: runtime.clock.now(), reason });
        };
        if (taskInput.action === "delete") {
          const operator = deciderOf(caller, undefined) ?? "operator";
          return await deleteChatCommand(
            {
              viewer,
              repositories,
              store: runtime.store,
              memory: runtime.memory,
              author: actorOf(caller),
              now: () => runtime.clock.now(),
              dropRetainedEvents: (taskId, before) => void runtime.runEventBus.dropRetained(taskId, before),
              stop: async (taskId) => {
                await recordCancellation(runtime.store, { taskId, reason: "its chat was deleted", operator }, () => runtime.clock.now());
                runtime.abortRegistry.abort(taskId);
                // A scheduled run that will not go on now frees its schedule at once, not at its wait's deadline.
                if (runtime.scheduleDependencies !== undefined) await releaseEndedHolds(runtime.scheduleDependencies, runtime.clock.now());
              },
              localModelOf: async (id, taskId) =>
                (await runtime.localChats.isLocal(id, taskId))
                  ? ((await runtime.localChats.localTargetOf(id, taskId).catch(() => undefined)) ?? null)
                  : undefined,
              closePages: async (taskIds) => await closePages(taskIds, BROWSER_CLOSE_REASON_DELETED),
              deleteFiles: (taskIds) => {
                deleteChatFolders(runtime.chatFolders, runtime.dataDirectory, workspaceId, taskIds);
              },
              onDeleted: async (taskIds) => {
                for (const taskId of taskIds) runtime.runEventBus.forget(taskId);
                await state.followers.recheck();
              },
            },
            taskInput,
            workspaceId,
          );
        }
        return await sharingCommand(
          {
            viewer,
            tasks: repositories.tasks,
            people: repositories.people,
            hubOn: () => state.accounts?.hub.mode() === "hub",
            now: () => runtime.clock.now(),
            // Its open pages are signed in as its person: nobody else is shown them.
            onShared: async (taskId) => {
              const { taskTree } = browserDependencies(runtime, repositories, viewer);
              await closePages((await taskTree?.(workspaceId, taskId)) ?? [taskId], BROWSER_CLOSE_REASON_SHARED);
            },
            onTakenOut: async () => {
              await state.followers.recheck();
              await stopOutsiders(runtime, workspaceId);
            },
          },
          taskInput,
          workspaceId,
        );
      }
      const input = taskInput;
      // This owner holds the lock, so reading its record would answer none: it names itself, as the record does.
      const self = { session_id: runtime.ownerSession, pid: process.pid };
      if (input?.taskId === undefined) {
        // Every workspace's newest tasks, whoever's they are: for the host.
        if (ownOnly) return refuseKeyed("NOT_AUTHORIZED", "error.people.terminalOnly");
        return {
          ok: true,
          result: await buildTaskDocument(runtime.store, runtime.dataDirectory, runtime.clock.now(), self),
        };
      }
      const now = runtime.clock.now();
      const shown = await buildTaskShowDocument(runtime.store, runtime.dataDirectory, input.taskId, now, self);
      if (shown["found"] !== true) {
        return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.taskId });
      }
      return { ok: true, result: shown };
    },
    subscribe: async (input) => {
      // Refused for an unknown task, as `abort` is: subscribing used to create
      // an event ring for any id a client named, and nothing evicted it.
      const followed = await repositories.tasks.get(input.taskId);
      if (followed === undefined) {
        return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.taskId });
      }
      const subscription = openSubscription(runtime, state, connection, requestId, undefined, shownToCaller(followed.workspaceId));
      // Read in the same turn as the attach, so no event lands between them.
      const cursor = input.from === undefined ? runtime.runEventBus.head(input.taskId) : undefined;
      const attached = subscription.attach(input.taskId, input.from);
      const { subscriptionId } = subscription;
      if (!(await state.followers.add(subscriptionId, { taskId: input.taskId, viewer, drop: () => subscription.release() })))
        return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.taskId });
      const firing = runtime.scheduleFires.scheduleOf(input.taskId);
      const schedule = firing === undefined ? undefined : await repositories.schedules.get(firing);
      const result: SubscribeResult = {
        subscriptionId,
        ...attached,
        ...(cursor === undefined ? {} : { cursor }),
        // A round the owner answers itself is not the subscriber's to ask.
        roundsAnsweredBy: state.answeringRuns.has(input.taskId) || firing !== undefined ? "owner" : "client",
        ...(firing === undefined ? {} : { schedule: { scheduleId: firing, name: schedule?.name ?? firing } }),
      };
      return { ok: true, result };
    },
    unsubscribe: async (input) => {
      const holder = holderOf(connection, input.subscriptionId);
      // A live browser-view watch is the hub's: released there, screencasts and all.
      if (runtime.liveHub.owns(holder, input.subscriptionId)) {
        runtime.liveHub.unwatch(holder, input.subscriptionId);
        return { ok: true, result: { unsubscribed: true } };
      }
      // So is an inspector watch: the inspect hub's.
      if (runtime.inspectHub.owns(connection, input.subscriptionId)) {
        runtime.inspectHub.unwatch(connection, input.subscriptionId);
        return { ok: true, result: { unsubscribed: true } };
      }
      // A screen's subscription frees its place in the owner's display hub.
      const screen = displayHeldOf.get(connection);
      const isScreen = screen?.subscriptionId === input.subscriptionId;
      if (isScreen) screen.release();
      const registry = state.busSubscriptions.get(holder);
      const bus = registry?.get(input.subscriptionId);
      const held = holder.subscriptions().includes(input.subscriptionId);
      holder.dropSubscription(input.subscriptionId);
      bus?.unsubscribe();
      registry?.delete(input.subscriptionId);
      state.followers.end(input.subscriptionId);
      return { ok: true, result: { unsubscribed: held || bus !== undefined || isScreen } };
    },
    run: async (value) => {
      // A device turn's speech as its workspace sets it (`voice.shortFirstChunk`, `voice.moodTag`).
      const voice = voiceSpeechOf(speech === undefined ? {} : (await repositories.workspaceSettings.get(value.workspaceId)).settings);
      // Answered once the task is admitted; the turn arrives on the
      // subscription `run` opens on this connection.
      return await startRun(
        {
          workflow: runtime.workflow,
          repositories,
          agents: repositories.agents,
          artifacts: repositories.artifacts,
          access: runtime.access,
          target: await ownerTarget(),
          taskRouting: runtime.taskRouting,
          // A side chat of a local chat stays on a local model.
          localChats: runtime.localChats,
          ownerSession: runtime.ownerSession,
          reserveSubscription: () =>
            openSubscription(
              runtime,
              state,
              connection,
              requestId,
              speech === undefined
                ? undefined
                : timedTurn(
                    state,
                    speechStream(speech, spokenOptions(runtime, state, true, voice, value.operationKey, connection)),
                    value.operationKey,
                  ),
              // It stays on the chat after its own turn, when somebody else's may run there.
              speech === undefined ? shownToCaller(value.workspaceId) : undefined,
            ),
          log: (level, message, fields) => runtime.logger[level](message, fields),
          answering: state.answeringRuns,
          // An `approve` run releases its review rounds as it approves its calls.
          reviews: { artifacts: repositories.artifacts, materializeArtifact: runtime.materializeArtifact },
          // Where the loop says it stopped answering a round, so an attached run ends on it.
          stream: runtime.runEventBus,
          // Decided by the connection, not the payload.
          origin: isPage(caller) ? "web" : "ipc",
          author: actorOf(caller),
          homeCall: homeCallOf(runtime),
          homeOf: async (workspaceId, principalId) => await repositories.tasks.homeOf(workspaceId, principalId),
          homeOn: async (workspaceId) => homeChatOn((await repositories.workspaceSettings.get(workspaceId)).settings),
          // A side chat begins from its parent's latest epoch summary and newest saved turns.
          sideChatSeed: async (parent, notice) => {
            const [page, epochSummary] = await Promise.all([
              repositories.transcripts.page(parent.taskId, { limit: SIDE_CHAT_SEED_TURNS }),
              runtime.workflow?.checkpoints.latestEpochSummary?.(parent.threadId),
            ]);
            const seed = buildSideChatSeed({
              parentChatId: parent.taskId,
              turns: page.entries,
              ...(page.nextBefore === undefined ? {} : { older: true }),
              ...(epochSummary === undefined ? {} : { epochSummary }),
              // A reply to a notice quotes the run's output too.
              ...(notice === undefined ? {} : { notice }),
            });
            if (seed === undefined) return undefined;
            // What it quotes carries its sources' labels: the parent's, and the notice's run's.
            const source = notice === undefined ? [] : [(await repositories.tasks.get(notice.sourceTaskId))?.threadId];
            const checkpoints = runtime.workflow?.checkpoints;
            const label = await sideChatSeedLabel(
              [parent.threadId, ...source],
              checkpoints?.contextLabel === undefined ? undefined : async (threadId) => await checkpoints.contextLabel?.(threadId),
            );
            return { ...seed, label };
          },
          noticeSource: (noticeId, parent) => runtime.chatNotices.noticeSource(noticeId, parent),
          // *Do it* and *Chat about this* on a heartbeat item: seeded from the person's own ledger row.
          heartbeatSeed: async (workspaceId, principalId, itemId, action) =>
            await heartbeatItemSeed(repositories.heartbeats, { workspaceId, principalId, itemId }, action, nowTimestamp()),
          // A new Home begins with its "Earlier chats" notice.
          onHomeCreated: (home) => runtime.chatNotices.postEarlierChats(home),
          // A chat an idea's *Try it* started: ideas are the operator's.
          ideaSeeded: async (seed) =>
            await ideaChatSeeded(
              {
                repositories,
                principalOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
                now: () => new Date(runtime.clock.now()),
                memoryModeOf: async (taskId) => (await repositories.tasks.get(taskId))?.memoryMode,
              },
              seed,
            ),
          ideaPrepared: async (workspaceId, principalId, ideaId) =>
            await ideaPreparedAnswer(
              {
                repositories,
                principalOf: (workspace) => runtime.access.resolveWorkspace(workspace)?.principalId,
                now: () => new Date(runtime.clock.now()),
              },
              workspaceId,
              principalId,
              ideaId,
            ),
          // A new chat's folder or the client's directory; a picker token only on the connection that was issued it.
          folders: runtime.chatFolders,
          redeemPick: (token) => picksOf(state, connection)?.redeem(token),
          conversations: {
            connectionFor: (workspaceId) => runtime.localMessaging.connectionFor(workspaceId),
            holderOf: async (connectionId, conversationId) => {
              const held = state.conversationHolds.get(`${connectionId}\u0000${conversationId}`);
              if (held !== undefined) return held;
              const recorded = await repositories.messagingConversations.get(connectionId, conversationId);
              return recorded === undefined ? undefined : (await repositories.tasks.get(recorded.taskId))?.principalId;
            },
            hold: (connectionId, conversationId, principalId) => {
              const key = `${connectionId}\u0000${conversationId}`;
              state.conversationHolds.set(key, principalId);
              return () => {
                if (state.conversationHolds.get(key) === principalId) state.conversationHolds.delete(key);
              };
            },
            open: async ({ connectionId, conversationId, taskId, principalId, workspaceId }) => {
              const now = runtime.clock.now();
              await bindSender({ repositories, now: () => now }, connectionId, principalId, workspaceId);
              const providerId = runtime.messaging.providerOf(connectionId);
              await repositories.messagingConversations.record({
                connectionId,
                externalConversationId: conversationId,
                taskId,
                createdAt: now,
                ...(providerId === undefined ? {} : { providerId }),
                conversationKind: "direct",
              });
              // A conversation of this task an earlier local `/new` ended (before it was text there) is opened again.
              await repositories.messagingConversations.reopen(connectionId, conversationId, taskId, now);
            },
          },
        },
        // A page runs as its person, whoever its payload names.
        isPage(caller)
          ? { ...value, principal: caller.via === "sign-in" ? caller.principalId : (principalOf(value.workspaceId) ?? value.principal) }
          : value,
        ownerRun,
      );
    },
    reply: async (value) => {
      // Answered once the message is recorded; its turn goes on, on the
      // conversation's task's stream.
      return await replyToConversation(
        {
          repositories,
          localMessaging: runtime.localMessaging,
          now: () => runtime.clock.now(),
          log: (level, message, fields) => runtime.logger[level](message, fields),
          principalOf,
          ownOnly,
          admin: caller.role === "admin",
          // Decided by the connection, not the payload.
          frontEnd: isPage(caller) ? "web" : "ipc",
        },
        value,
      );
    },
    agents: async (value) => {
      return await agentsCommand(configDependencies(runtime, state, state.target, caller), value);
    },
    routines: async (routinesInput) => {
      // The canvas never names a host path (I-web): a routine's folder is pinned from a terminal.
      if (isPage(caller)) await refuseBridgeRoutineFolder(runtime, routinesInput);
      if (!routinesOfWorkspace) {
        const fromChat = await routineFromChat(routinesInput, {
          task: async (taskId) => await repositories.tasks.get(taskId),
          label: async (task) => await taskContextLabel(runtime, task),
        });
        const result = await routineAction(runtime.routineControl, fromChat);
        return {
          ok: true,
          result:
            routineOwnerRevoked && routinesInput.action === "get" && result !== null && typeof result === "object"
              ? { ...result, ownerRevoked: true }
              : result,
        };
      }
      // Everyone's in the workspace, newest first: the principal's own, each allowed person's, and a revoked person's, marked so.
      const workspaceId = routinesInput.workspaceId;
      const principals = [
        ...new Set([routinesInput.principalId, ...runtime.access.peopleOf(workspaceId), ...(await runtime.routines.owners(workspaceId))]),
      ];
      const lists = await Promise.all(
        principals.map(async (principalId) => {
          const listed = (await routineAction(runtime.routineControl, { ...routinesInput, principalId })) as {
            readonly routines: readonly { readonly routineId: string; readonly updatedAt: string }[];
          };
          return runtime.access.actsIn(workspaceId, principalId)
            ? listed.routines
            : listed.routines.map((routine) => ({ ...routine, ownerRevoked: true }));
        }),
      );
      const routines = lists
        .flat()
        .sort((a, b) => (a.updatedAt === b.updatedAt ? a.routineId.localeCompare(b.routineId) : b.updatedAt.localeCompare(a.updatedAt)));
      return { ok: true, result: { routines: routines.slice(0, routinesInput.limit ?? 100) } };
    },
    router: async (value) => {
      return {
        ok: true,
        result: await routerCommand(
          {
            repository: runtime.routerRepository,
            service: runtime.router,
            accounting: runtime.modelAccounting,
            readSecret: runtime.readSecret,
            now: () => runtime.clock.now(),
            providerState: async (providerId) =>
              await routerProviderState(runtime.plugins.registry, providerId, { ...runtime.plugins, providers: runtime.routerProviders }),
            providerCandidate: async (providerId) => await routerProviderCandidate(runtime.plugins.registry, providerId),
            providerReadiness: runningProviderReadiness(runtime.routerProviders),
            providerPricing: async (providerId) =>
              await routerProviderPricing(runtime.plugins.registry, providerId, runtime.routerProviders),
          },
          value,
        ),
      };
    },
    models: async (input) => {
      const answer = await modelsCommand(configDependencies(runtime, state, await ownerTarget(), caller), input);
      if (answer.ok && !MODELS_READS.has(input.action)) await refreshProvidersAfterWrite();
      return answer;
    },
    channels: async (value) => {
      const spokenFor = await newlySpokenFor(repositories.messagingIdentityBindings, value);
      if (spokenFor !== undefined) {
        const password = "password" in value ? value.password : undefined;
        const refused = await (await accountsOf(state)).people.refusedToSpeakFor(spokenFor, caller, password);
        if (refused !== undefined) return refused;
      }
      try {
        // The canvas's channel setup reads a plugin channel's words in its reader's language.
        const locale = value.action === "catalog" ? await pluginLocaleOf(value.workspaceId) : undefined;
        const dependencies = channelsDependencies(runtime, caller);
        const snapshotOf =
          locale === undefined
            ? undefined
            : await pluginSnapshots({
                list: () => runtime.plugins.registry.list(),
                snapshotDirectory: (pluginId, version) => runtime.plugins.registry.snapshotDirectory(pluginId, version),
              });
        return await channelsCommand(
          locale === undefined || snapshotOf === undefined
            ? dependencies
            : { ...dependencies, localizeCatalog: (descriptors) => localizedChannelDescriptors(descriptors, locale, snapshotOf) },
          value,
        );
      } catch (error) {
        // Its refusal's words are the terminal's; the facts the page words it from go along (QA 2033).
        const details = channelsPageDetails(TaviError.from(error));
        if (details === undefined) throw error;
        return refusalFrom(error, details);
      } finally {
        await refreshAccountTools(runtime);
        // Allowing, revoking, pairing or removing a connection changes who acts in the workspace, even part way.
        if (PEOPLE_ACTIONS.has(value.action)) await peopleReadAgain(runtime, "a change to Settings → People");
      }
    },
    "ui-preferences": async (value) =>
      await uiPreferencesCommand({ viewer, repositories, holderOf: (id) => runtime.holders.of(id), now: () => runtime.clock.now() }, value),
    credentials: async (input) => {
      const answer = await credentialsCommand(
        {
          ...configDependencies(runtime, state, state.target, caller),
          // A key is still listed, by its reference, when what uses it cannot be read.
          credentialUses: async (references) => {
            try {
              return credentialUses(references, await credentialUsers(runtime, state.launcherBindings, await pluginLocaleOf()));
            } catch (error) {
              runtime.logger.warn("what uses each stored key could not be read", { error: errorMessage(error) });
              return undefined;
            }
          },
        },
        input,
      );
      if (answer.ok && input.action !== "list") await refreshProvidersAfterWrite();
      return answer;
    },
    projects: async (value) => {
      return await projectsCommand(configDependencies(runtime, state, state.target, caller), value);
    },
    reports: async (value) => {
      return await reportsCommand(configDependencies(runtime, state, state.target, caller), value);
    },
    schedules: async (value) => {
      return await schedulesCommand(configDependencies(runtime, state, await ownerTarget(), caller), value);
    },
    search: async (input) => {
      const answer = await searchCommand(configDependencies(runtime, state, state.target, caller), input);
      if (answer.ok && input.action !== "list" && input.action !== "test") await refreshProvidersAfterWrite();
      return answer;
    },
    permissions: async (value) => {
      return permissionsCommand(
        {
          repositories: runtime.store.asPort().repositories,
          rulesInForce: runtime.toolRulesInForce,
          now: () => runtime.clock.now(),
          chatGrants: runtime.chatGrants,
          // A rule for an app's tool is shown by the app's name and the tool's, in the reader's language; by its
          // pattern when the apps cannot be read, as a rule can be taken back without its name.
          appTools: async (patterns) => {
            const unread = (error: string): NamedTools => {
              runtime.logger.warn("connected apps could not be read to name their tools in the rules", { error });
              return {};
            };
            try {
              const locale = await pluginLocaleOf(value.workspaceId);
              const apps = await appsOfWorkspace(runtime, value.workspaceId, {
                readerOf: principalOf,
                ...(locale === undefined ? {} : { locale }),
              });
              return apps === undefined ? unread("the listing was refused") : namedTools(apps, patterns);
            } catch (error) {
              return unread(errorMessage(error));
            }
          },
          principalId: listedFor(viewer, value.workspaceId),
          removesOwnOnly: caller.via === "sign-in" && caller.role !== "admin",
          fromBridge: isPage(caller),
          via: isPage(caller) ? "bridge" : "ipc",
        },
        value,
      );
    },
    plugins: async (value) => {
      // Operator-only (CLI or canvas), never a tool: plugin code runs with the owner's privileges.
      // The canvas reads a plugin's words in its reader's language; the terminal's listing stays English.
      const locale = await pluginLocaleOf("workspaceId" in value ? value.workspaceId : undefined);
      const answer = await pluginsCommand(runtime, value, actorOf(caller), locale);
      // Turning the home systems' sources off or on stops or starts them now, not at the next start.
      if ("pluginId" in value && value.pluginId === SENSORS_PLUGIN_ID) await refreshHome(runtime, state);
      return answer;
    },
    mcp: async (value) => {
      // Operator-only as plugins are: probing runs a server's code, approving trusts its tools.
      return await mcpCommand(runtime, value, actorOf(caller));
    },
    apps: async (value) => {
      // Operator-only like `mcp` and `plugins`, whose commands it calls: a page meets their refusals.
      // A shared client changes through the channels command, which signs a channel's older sign-ins out.
      try {
        const locale = await pluginLocaleOf("workspaceId" in value ? value.workspaceId : undefined);
        return await appsOwnerCommand(runtime, value, actorOf(caller), {
          channels: (payload) => channelsCommand(channelsDependencies(runtime, caller), payload),
          declineConnect: (waitId, workspaceId) =>
            runtime.connectWaits.decline(
              waitId,
              workspaceId,
              deciderOf(caller, undefined),
              (task) => chatAccess(viewer, task) !== undefined,
            ),
          listedFor: (workspaceId) => listedFor(viewer, workspaceId),
          readerOf: principalOf,
          ...(locale === undefined ? {} : { locale }),
        });
      } finally {
        // A mailbox opt-in, or a connection added or signed out, changes which accounts have tools.
        await refreshAccountTools(runtime);
        // A channel's connection taken back unlinks whoever was allowed on it.
        if (value.action === "discard") await peopleReadAgain(runtime, "an app was taken back");
      }
    },
    "system-prompt": async (value) => {
      return await systemPromptCommand(configDependencies(runtime, state, state.target, caller), value);
    },
    "workspace-settings": async (value) => {
      const answer = await workspaceSettingsCommand(configDependencies(runtime, state, state.target, caller), value);
      // The controller is told at once, not at its next reconnect.
      if (answer.ok && value.key === "motionReflexes" && value.action !== "get") await motionLinks.get(runtime)?.refreshReflexes();
      // Sectors set by hand win over learned ones: the memories they came from are revoked.
      if (answer.ok && value.key === "voiceIgnoreDirections" && value.action !== "get")
        await revokeLearnedSectors(runtime, workspaceOf(value));
      // New quiet hours (or a zone they are read in) hold, or free, the head's own motion at once, not at the next minute.
      if (answer.ok && (value.key === "sensorQuietHours" || value.key === "timezone") && value.action !== "get")
        await recheckQuietHours(runtime);
      // The OS probes turned on or off are read, or not, from now.
      if (answer.ok && value.key === "sensorOs" && value.action !== "get" && !runtime.memoryProfile.deviceProfile)
        await refreshOsProbes(runtime, state);
      // A device's owner reads no desktop signals: saved, it is said to do nothing here (SER8 DEV-18).
      if (answer.ok && value.key === "sensorOs" && value.action === "set" && runtime.memoryProfile.deviceProfile) {
        const result = answer.result;
        if (result !== undefined && (result.settings.sensorOs ?? []).length > 0)
          return {
            ...answer,
            result: {
              ...result,
              notice:
                "sensor.os is saved, but this owner runs the device profile and reads no desktop signals (idle, microphone, power, focus): it takes effect on a desktop owner of this data directory",
            },
          };
      }
      // What it has now is heard from now on, and what it has no more is let go of.
      if (answer.ok && value.key === "home" && value.action !== "get") {
        await runtime.devices.roomsChanged();
        await refreshHome(runtime, state);
      }
      // A camera listed or taken off is in camera.look's description from the next turn.
      if (answer.ok && value.key === "cameraListed" && value.action !== "get") await offerCameraTool(runtime, state);
      const home = answer.ok && caller.role !== "admin" ? answer.result?.settings.home : undefined;
      if (home === undefined || !answer.ok || answer.result === undefined) return answer;
      const theirs = homeFor(home, principalOf(workspaceOf(value)) ?? HOUSEHOLD_PRINCIPAL_ID, runtime.atHome().isHere);
      return { ...answer, result: { ...answer.result, settings: { ...answer.result.settings, home: theirs } } };
    },
    center: async (value) => {
      // A `watch` may wait up to 25 s: it ends early when its client goes
      // away or the owner starts to shut down.
      const closed = new AbortController();
      const release = connection.onClose(() => closed.abort());
      try {
        return await centerCommand(
          {
            repositories,
            memory: runtime.memory,
            principalOf,
            ownOnly,
            household: withHousehold(viewer),
            ofHousehold: runtime.access.actsIn(DEFAULT_WORKSPACE_ID, HOUSEHOLD_PRINCIPAL_ID)
              ? { admin: caller.role === "admin" }
              : undefined,
            now: () => new Date(runtime.clock.now()),
            repairs: caller.role === "admin",
            appRepairs: async (workspaceId) => {
              const apps = await appsOfWorkspace(runtime, workspaceId);
              return apps === undefined ? undefined : appRepairList(apps);
            },
            healthWarnings: () => state.health.growth().map((growth) => growth.warning),
            signal: AbortSignal.any([closed.signal, state.shutdown.signal]),
            // A waiting watch answers as soon as a write moves the Center, not at its next one-second read.
            onWrite: (listener) => runtime.store.onWrite(listener),
          },
          value,
        );
      } finally {
        release();
      }
    },
    skills: async (value) => {
      // As the caller, and a change is theirs.
      return await skillsOwnerCommand(
        {
          service: new SkillService(runtime.store.asPort()),
          skills: repositories.skills,
          readArtifactBody: async (artifactId) => await runtime.store.readArtifactBody(artifactId),
          principalOf,
          readTaskTools: storeTaskTools(runtime.store),
          now: () => runtime.clock.now(),
          fromBridge: isPage(caller),
          actor: actorOf(caller),
        },
        value,
      );
    },
    memory: async (value) => {
      // Recorded as the caller's (`actorOf`).
      return await memoryCommand(
        {
          memory: runtime.memory,
          repositories,
          principalOf: whoseOf(value),
          fromBridge: isPage(caller),
          caller: actorOf(caller),
          now: () => new Date(runtime.clock.now()),
          memorySettings: runtime.memorySettings,
          // A *Keep longer* date holds through its day in its person's zone.
          timeZoneOf: workspaceZoneOf(repositories.workspaceSettings),
          // A card's Keep all posts its receipt card.
          newId: (prefix) => runtime.clock.newId(prefix),
          // The workspace's memory provider and its egress.
          providers: { settings: repositories.workspaceSettings, providers: runtime.memoryProviders, sync: runtime.memoryProviderSync },
          // The memory host's jobs on demand (`tavi memory reindex`, `review-now`, `consolidate-now`).
          jobs: runtime.memoryJobs,
          // A forget's receipt names the channels whose card messages cannot be edited.
          channelNote: async (recordId) => memoryUnreachedNote((await runtime.memoryChannelCards.beforeForget(recordId)).unreached),
        },
        value,
      );
    },
    reminders: async (value) => {
      // The operator's view of every person's reminders, and the operator's edits; or one person's own.
      return await remindersCommand(
        {
          repositories,
          principalOf: whoseOf(value),
          ownOnly: ownOnly || isOfHousehold(value),
          now: () => new Date(runtime.clock.now()),
          conversationAllowed: runtime.reminderConversationAllowed,
        },
        value,
      );
    },
    heartbeat: async (value) => {
      // The caller's heartbeat: Check now reaches this owner's host. Its active hours are a device's quiet hours
      // when it has none of its own, so the head's own motion is held or freed at once as they change.
      const answer = await heartbeatCommand(
        {
          repositories,
          principalOf,
          options: runtime.heartbeat.options,
          providers: () => runtime.heartbeat.providers.list(),
          providerStates: runtime.heartbeat.providerStates,
          toolChoices: () => runtime.heartbeat.toolChoices(),
          sources: () =>
            runtime.heartbeat.signals.list().map(({ id, kind, label }) => (label === undefined ? { id, kind } : { id, kind, label })),
          host: () => runtime.heartbeat.host(),
          // The first-run offer, when a built-in source has something to watch for this person.
          offerInstructions: async (scope, t) => await heartbeatOfferInstructions(runtime.heartbeat.signals, scope, t),
          author: caller.via === "sign-in" ? actorOf(caller) : "ipc",
          now: () => new Date(runtime.clock.now()),
        },
        value,
      );
      await recheckQuietHours(runtime);
      return answer;
    },
    ideas: async (value) => {
      // Ideas: the tab, the empty chat's suggested prompts and `tavi ideas`.
      // Refresh asks the selected provider through the host, which also runs each workspace daily.
      // They are made from the main admin's own chats and memory, so nobody else is shown them.
      const workspaceId = value.workspaceId ?? DEFAULT_WORKSPACE_ID;
      if (ownOnly && principalOf(workspaceId) !== runtime.access.resolveWorkspace(workspaceId)?.principalId)
        return refuseKeyed("NOT_AUTHORIZED", "error.ideas.mainAdminOnly");
      return await ideasCommand(
        {
          repositories,
          principalOf: (workspaceId) => runtime.access.resolveWorkspace(workspaceId)?.principalId,
          now: () => new Date(runtime.clock.now()),
          census: runtime.ideas.census,
          providers: () => ideasProviderViews(runtime.ideas.providers.list()),
          refresh: async (workspaceId) => await runtime.ideas.host.refresh(workspaceId),
          nextRunAt: async (workspaceId) => await runtime.ideas.host.nextAt(workspaceId),
          continueChat: runtime.ideas.continueChat,
          digestReachable: runtime.ideas.digestReachable,
          ideaWords: runtime.ideas.ideaWords,
          chatTitle: async (workspaceId, taskId) => {
            const task = await repositories.tasks.get(taskId);
            // The operator's own chat only: anyone else's is never named to them.
            const own = task?.workspaceId === workspaceId && task.principalId === runtime.access.resolveWorkspace(workspaceId)?.principalId;
            return own && typeof task.title === "string" && task.title !== "" ? task.title : undefined;
          },
          routineExists: async (workspaceId, principalId, routineId) => {
            try {
              await runtime.routines.get({ workspaceId, principalId }, routineId);
              return true;
            } catch (error) {
              if (TaviError.from(error).code === "NOT_FOUND") return false;
              throw error;
            }
          },
          modelSet: async (workspaceId) => (await runtime.localChats.fastModel(workspaceId)) !== undefined,
          fromBridge: isPage(caller),
        },
        value,
      );
    },
    onboarding: async (value) => {
      // Onboarding: the operator's status, flow and marks; it writes only its own tables.
      // A connection or key it added is read like one `models` or `credentials` added, once the call is done.
      let wrote = false;
      let answered = false;
      try {
        const { onboardingCommand } = await import("../features/onboard/owner.js");
        return await onboardingCommand(
          onboardingDependencies(runtime, state, await ownerTarget(), caller, () => {
            wrote = true;
            // A download or a sign-in connects its model long after its command was answered.
            if (answered) void refreshProvidersAfterWrite();
          }),
          value,
        );
      } finally {
        answered = true;
        if (wrote) await refreshProvidersAfterWrite();
      }
    },
    approve: async (value) => {
      // A round, decided under its own key with the round as the in-queue
      // precondition; answered once the decision is claimed.
      // `via` names the front end for the audit trail and for the origin an
      // `always` rule records: the canvas's bridge, or any other IPC client.
      return await decideRound(decisionDependencies(runtime, await ownerTarget()), {
        ...value,
        decidedBy: deciderOf(caller, value.decidedBy),
        via: isPage(caller) ? "bridge" : "ipc",
      });
    },
    artifacts: async (payload) => {
      // `read` serves browser thumbnails only; a list has no action.
      if ("action" in payload && payload.action === "upload") {
        const putStagedArtifact = repositories.artifacts.putStagedArtifact;
        if (putStagedArtifact === undefined)
          return { ok: false, error: { code: "UNSUPPORTED", message: "this owner's store takes no uploads" } };
        return await artifactsUploadCommand(
          {
            artifacts: { putStagedArtifact: putStagedArtifact.bind(repositories.artifacts) },
            stagingDirectory: join(runtime.dataDirectory, "artifacts", ARTIFACT_STAGING_DIRECTORY),
            principalOf,
            now: () => runtime.clock.now(),
            pdfEnabled: async (workspaceId) => pdfToolsOn((await repositories.workspaceSettings.get(workspaceId)).settings),
            // Only where the video tools are offered (FFmpeg found) and on in the workspace: else nothing could read it.
            videoEnabled: async (workspaceId) =>
              runtime.tools.get("video.frames") !== undefined &&
              videoToolsOn((await repositories.workspaceSettings.get(workspaceId)).settings),
            uploads: uploadsOf(state, connection),
            checkSpace: () => runtime.folderSpace.checkFloor(),
          },
          payload,
        );
      }
      if ("action" in payload)
        return await artifactsReadCommand(browserDependencies(runtime, repositories, { principalOf, ownOnly }), payload);
      return {
        ok: true,
        result: await runtime.store.listArtifacts(payload, listedOf(payload.workspaceId, payload.taskId ?? payload.artifactIds?.[0])),
      };
    },
    browser: async (value) => {
      // Browser history (scrubbed URLs and titles, per task), and the operator's close.
      return await browserCommand(browserDependencies(runtime, repositories, { principalOf, ownOnly }), value);
    },
    people: async (value) => await (await accountsOf(state)).people.people(value, caller),
    "sign-in": async (value) => await (await accountsOf(state)).people.signIn(value, { connection, requestId }),
    hub: async (value) => await (await accountsOf(state)).people.reach(value, caller),
    door: async (value) => await (await doorOf(runtime, state)).command(value, { caller, connection, requestId }),
    things: async (value) => {
      const [{ thingsCommand }, { firstFailing }, { createKeptWifi }] = await Promise.all([
        import("../features/things/command.js"),
        import("../features/things/checks.js"),
        import("../features/things/kept-wifi.js"),
      ]);
      return await thingsCommand(
        {
          ...homeThingsOf(runtime),
          home: async () => (await repositories.workspaceSettings.get(state.target.workspaceId)).settings.home,
          asker: {
            isAdmin: caller.role === "admin",
            id: principalOf(state.target.workspaceId) ?? HOUSEHOLD_PRINCIPAL_ID,
            isHere: runtime.atHome().isHere,
          },
          takers: async () => await takersOf(await accountsAreOn(runtime.store), repositories.people),
          changeHome: async (edit, moved) => {
            await changeHome(homeChangeOf(runtime, state.target.workspaceId, actorOf(caller)), edit, moved);
            await refreshHome(runtime, state);
          },
          power: async (home) => await powerNow(runtime, state.target.workspaceId, home),
          savePower: async () => await homeThingsOf(runtime).power.save(),
          by: `${caller.via} ${actorOf(caller)}`,
          checks: firstFailing,
          wifi: createKeptWifi(() => createDoorSecretStore(runtime.dataDirectory)),
          unproven: unprovenOf(state, caller),
          words: async () => coreIn(await workspaceLocaleOf(repositories.workspaceSettings)(state.target.workspaceId)),
          standIn: () => runtime.devices.list().map(({ area }) => area),
          wordedBy: async () => {
            const { workspaceId } = state.target;
            const isShared = await accountsAreOn(runtime.store);
            const admins = (await repositories.people.list(workspaceId)).filter(
              ({ role, state: is, primary }) => role === "admin" && is === "active" && (primary || isShared),
            );
            // The asker's own first: that is whom they are told by.
            const whose = new Set([principalOf(workspaceId), ...admins.map(({ principalId }) => principalId)]);
            const states = await Promise.all(
              [...whose].map(async (one) => (one === undefined ? undefined : await repositories.heartbeats.get(workspaceId, one))),
            );
            return await wordedAway(
              states.map((one) => one?.config),
              {
                fast: (await repositories.modelConfig.getRoleBinding(workspaceId, "fast"))?.target,
                isLocal: async (connectionId) => (await runtime.localChats.locality(connectionId)) === "local",
              },
            );
          },
        },
        value,
      );
    },
    catalogue: async (value) => {
      const { catalogueCommand } = await import("../features/catalogue/command.js");
      return await catalogueCommand(
        {
          ...catalogueOfCaller(),
          answers: async (id) => (await state.namedEndpoints)?.has(id) === true,
          things: homeThingsOf(runtime).things,
          // Through the same gate and the same handler as a request of their own: what it may tell and do is decided there.
          ask: async (asked, said) => {
            const taken = parseCommandPayload(asked, said);
            if (!taken.ok) return { ok: false, error: { code: taken.code ?? "INVALID_INPUT", message: taken.message } };
            const refused = refusedLevel(
              caller,
              asked,
              taken.value as IpcParsedPayload<typeof asked>,
              state.accounts?.hub.mode() === "hub",
            );
            if (refused !== undefined) return refused;
            const { ok, result, error } = await (routes[asked] as (parsed: unknown) => Promise<CommandAnswer>)(taken.value);
            if (ok) return { ok: true, result };
            if (error === undefined) throw new Error(`${asked} refused without saying why`);
            return { ok: false, error };
          },
          clocks: { nowMs: () => Date.parse(runtime.clock.now()), monotonicMs },
          sensed: (sensor, is) => loadedSensorHub(runtime)?.home.now(sensor, is),
          // What a thing draws is kept by the meters' own history, which alone has the ten minutes that are running.
          kept: async (of, from) =>
            isMeterTrait(of.is)
              ? (await homeThingsOf(runtime).power.drew(state.target.workspaceId, [{ sensor: of.sensor }], from))?.[0]
              : await homeHistoryOf(runtime).stretches(state.target.workspaceId, of, from),
          // Whoever asks reads the home in their own language, with its times as their settings write them.
          words: async () => {
            const { workspaceId } = state.target;
            const asker = principalOf(workspaceId);
            // Every open card asks again and again: their settings are read once for both.
            const { settings } = await repositories.workspaceSettings.get(workspaceId, asker);
            const locale = localeOf(settings);
            return { core: coreIn(locale), locale, zone: settings.timezone ?? hostTimeZone() };
          },
        },
        value,
      );
    },
    hardware: async (value) => {
      const [{ hardwareCommand }, { homePart }, { homeWatches }] = await Promise.all([
        import("../features/device/hardware.js"),
        import("../features/device/home-part.js"),
        import("../features/device/home-watches.js"),
      ]);
      const reports = async (device: DeviceRecord): Promise<ServedDeviceInfo["reports"]> => {
        const { deviceReports } = await import("../features/device/reports.js");
        return deviceReports(await askedAfter(runtime, device), (await doorOf(runtime, state)).healthOf(device.id), runtime.clock.now());
      };
      const states = async (id: string): Promise<readonly StateNow[]> => {
        const device = runtime.devices.get(id);
        return device === undefined ? [] : statesOn(runtime, id, await approvedOf(runtime.devices, device));
      };
      const ofHome: Pick<HomePartDependencies, "registry" | "now" | "home" | "changeHome"> = {
        registry: runtime.devices,
        now: () => runtime.clock.now(),
        home: async () => {
          const { home } = (await repositories.workspaceSettings.get(state.target.workspaceId)).settings;
          return {
            home: home === undefined ? undefined : withRoomPower(placesOf(home), home),
            reads: await sensorsOn(runtime),
            gives: kindsOfThings(home),
          };
        },
        changeHome: async (edit) => {
          await changeHome(homeChangeOf(runtime, state.target.workspaceId, actorOf(caller)), (home) => sensorsEdited(home, edit));
          await refreshHome(runtime, state);
        },
      };
      const answer = await hardwareCommand(
        {
          registry: runtime.devices,
          dataDirectory: runtime.dataDirectory,
          platform: process.platform,
          answers: async (id) => (await state.namedEndpoints)?.has(id) === true,
          hasSidecar: (id) => runtime.deviceCards.watched(id),
          states,
          unproven: unprovenOf(state, caller),
          reports,
          door: async () => (await doorOf(runtime, state)).state(),
          server: async (name) => {
            const said = await (await doorOf(runtime, state)).server(name);
            if (!said.ok) return said;
            const { hiddenFromNetwork } = await import("../features/door/hidden.js");
            return { ok: true, result: { ...said.result, ...definedOnly({ hidden: await hiddenFromNetwork() }) } };
          },
          doorRuns: async () => (await doorOf(runtime, state)).running(),
          turnDoor: async (on) => {
            const { turnDoor } = await import("../features/start/door.js");
            return await turnDoor(await doorOf(runtime, state), on, runtime.dataDirectory);
          },
          tools: () => runtime.tools.list().map(({ id }) => id),
          ports: {
            free: async (taken) => await (await import("../features/device/ports.js")).freePorts(taken),
            same: async (port, ports) => await (await import("../features/device/ports.js")).samePort(port, ports),
            own: [motionPortOf(runtime), displayPortOf(runtime)].filter((port) => port !== undefined),
          },
          listening: async () => await doorOf(runtime, state),
          pair: async (id, replaces) => (await doorOf(runtime, state)).pair(id, replaces),
          ticket: async (client) => await (await doorOf(runtime, state)).ticket(client),
          joiner: await joinerOf(runtime, state),
          repositories,
          whose: {
            holderOf: ({ id }) => runtime.holders.of(id) ?? HOUSEHOLD_PRINCIPAL_ID,
            accountsOn: async () => await accountsAreOn(runtime.store),
            answersNow: async (id) => {
              const chat = await chatOfDevice(runtime, DEFAULT_WORKSPACE_ID, id);
              if (chat === undefined) return false;
              // One that waits for somebody goes on under what it began with.
              const { status } = (await repositories.tasks.get(chat)) ?? {};
              return status === "waiting" || (await repositories.executions.current(chat))?.state === "active";
            },
            afresh: async (id) => {
              const chat = await chatOfDevice(runtime, DEFAULT_WORKSPACE_ID, id);
              return chat === undefined ? undefined : await beginChatAfresh(runtime, chat);
            },
          },
          left: leftReminders({ repositories, holderOf: (id) => runtime.holders.of(id), now: () => runtime.clock.now() }),
          rules: rulesOf(runtime, state),
          settings: settingsOf(runtime),
          faults: faultsOf(runtime),
          rooms: deviceRooms(homeChangeOf(runtime, DEFAULT_WORKSPACE_ID, actorOf(caller)), async () => await refreshHome(runtime, state)),
          watches: homeWatches({ ...ofHome, states }),
          home: homePart({
            ...ofHome,
            settings: settingsOf(runtime),
            reports,
            // In turn with what is measured for a page: a board does one thing at a time.
            call: async (deviceId, board, tool, maxMs) => await homeLiveOf(runtime).call({ deviceId, board, tool, maxMs }),
          }),
          pages: runtime.devicePages,
          now: () => runtime.clock.now(),
          by: principalOf(DEFAULT_WORKSPACE_ID),
          sees: viewer,
        },
        value,
        caller,
      );
      // Though it was refused: what was kept is told on, even where the answer to it then failed.
      if (["permit", "add-rule", "remove-rule"].includes(value.action)) peersMayDiffer(runtime);
      return answer;
    },
    inspect: async (value) => {
      // The inspector feed is the owner's own: never through the web bridge, even were the bridge to let it by.
      if (isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.inspect.notThroughBridge");
      if (value.action === "watch")
        return { ok: true, result: runtime.inspectHub.watch({ connection, requestId, taskId: value.taskId, kinds: value.kinds }) };
      // Checked as strictly as each live event is: an answer that does not fit its schema is never sent.
      const taken = InspectSnapshotSchema.safeParse(
        await inspectSnapshot(inspectSnapshotDependencies(runtime, repositories), value.taskId),
      );
      if (!taken.success) return refuseKeyed("UNAVAILABLE", "error.inspect.snapshotInvalid");
      return { ok: true, result: taken.data };
    },
    "browser-live": async (value) => {
      // The live browser view: watch, credit, unwatch.
      return await browserLiveCommand(
        {
          hub: runtime.liveHub,
          knownWorkspace: (workspaceId) => runtime.access.resolveWorkspace(workspaceId) !== undefined,
          actor: actorOf(caller),
          ...(viewer.ownOnly ? { asking: viewer.principalOf } : {}),
          unavailable: () => (builtinInstalled(BROWSER_ENGINE_PLUGIN_ID) ? undefined : browserNotInstalled()),
        },
        value,
        // The bridge gives back the credit of a frame it skipped for a slow tab, in nobody's name.
        value.action === "ack" ? holderOf(connection, value.subscriptionId) : connection,
        requestId,
      );
    },
    "chat-context": async (value) => {
      // A chat's own instructions, saved as the caller.
      return await chatContextCommand(
        {
          repositories,
          holderOf: (deviceId) => runtime.holders.of(deviceId),
          author: actorOf(caller),
          principalOf,
          now: () => runtime.clock.now(),
          pruneCheckpoints: (threadId) => runtime.store.checkpoints.pruneThread({ threadId, keep: CHECKPOINTS_KEPT }),
          requestFreshContext: runtime.requestFreshContext,
          beginAfresh: async (taskId) => await beginChatAfresh(runtime, taskId),
          epochSummary: async (threadId) => runtime.workflow?.checkpoints.latestEpochSummary?.(threadId),
          // A forget also takes the chat's fold archives and the memory it made.
          memory: runtime.memory,
          dropRetainedEvents: (taskId, before) => void runtime.runEventBus.dropRetained(taskId, before),
          folderOf: async (workspaceId, taskId) => await measureFolder(await runtime.chatFolders.managedFolderPath(workspaceId, taskId)),
          home: homeOfCaller,
        },
        value,
      );
    },
    chats: async (value) => {
      const answer = await chatsCommand(
        {
          viewer,
          repositories,
          holderOf: ({ id }) => runtime.holders.of(id) ?? HOUSEHOLD_PRINCIPAL_ID,
          now: () => runtime.clock.now(),
        },
        value,
      );
      if (value.action === "permit") peersMayDiffer(runtime);
      return answer;
    },
    folder: async (value) => {
      // A chat's working folder: shown, changed from the chat's next message, listed and downloaded.
      const picks = picksOf(state, connection);
      return await folderCommand(
        {
          folders: runtime.chatFolders,
          repositories,
          principalOf,
          frontEnd: isPage(caller) ? "web" : "ipc",
          readScope: runtime.folderReads,
          space: runtime.folderSpace,
          ...(picks === undefined ? {} : { picks }),
        },
        value,
      );
    },
    device: async (value) => {
      // A spoken device's utterance: a fast intent answered at once, else a turn in Home whose
      // subscription on this connection says the reply. Admitted through `run`, as any turn is.
      const workspaceId = state.target.workspaceId;
      // It speaks to whoever it answers as.
      const reader = deviceReader(runtime);
      const action = (value as { readonly action?: string }).action;
      const named = namedConnections.get(connection);
      const refusal = named === undefined ? undefined : await namedDeviceRefusal(runtime.devices, named, value);
      if (refusal !== undefined) return refusal;
      // A screen on the LAN sends its input through `display`, and nothing else of the device's: never `display`, which
      // would attach it as a screen at the device.
      if (lanScreenOf.has(connection) && action !== "input")
        return { ok: false, error: { code: "NOT_AUTHORIZED", message: "a paired screen's connection may send only its input" } };
      // A screen's connection speaks as a screen only: never as the sidecar.
      if (
        (displayConnections.has(connection) || asScreen.has(connection)) &&
        !(DEVICE_SCREEN_ACTIONS as readonly unknown[]).includes(action)
      )
        return {
          ok: false,
          error: { code: "NOT_AUTHORIZED", message: "a screen's connection may send only display, input, seen, arrange and unsubscribe" },
        };
      // Nor does the sidecar's connection become a screen: it keeps its camera, its load and its effects.
      const sidecar = cameraWatchOf.has(connection) || liveSidecars.get(runtime)?.has(connection) === true;
      // A screen's input comes from a screen's connection only.
      if (action === "input" && !displayConnections.has(connection))
        return { ok: false, error: { code: "NOT_AUTHORIZED", message: "only a screen's connection sends a screen's input" } };
      if (action === "display" && !displayConnections.has(connection) && sidecar)
        return { ok: false, error: { code: "NOT_AUTHORIZED", message: "the sidecar's connection cannot attach as a screen" } };
      if (named === undefined) noteSidecar(runtime, connection, action);
      const deviceChats = deviceChatDependencies(runtime, workspaceId);
      const motionLink = motionLinks.get(runtime);
      const protocolVersion = deviceProtocolVersionOf(connection);
      // A frame is shown only to a local model that reads images: the chat's own, else the default it starts on.
      const seesFrames = async (workspace: string, chat: string | undefined): Promise<boolean> => {
        const model = await runtime.localChats.chatModelOf(workspace, chat);
        return (
          model !== undefined &&
          (await runtime.localChats.readsImages(workspace, chat)) &&
          (await runtime.localChats.locality(model.connectionId)) === "local"
        );
      };
      const pagesOn = (deviceId: string) =>
        ({
          seen: ({ action: _action, ...seen }) => {
            homeLiveOf(runtime).seen(seen, connection);
            return runtime.devicePages.seen(deviceId, seen, connection);
          },
          arrange: ({ action: _action, ...arrange }) => runtime.devicePages.arrange(deviceId, arrange, connection),
          pageSaid: {
            means: (command) => runtime.devicePages.means(deviceId, workspaceId, command),
            do: (command, key) => runtime.devicePages.said(deviceId, workspaceId, command, key),
            other: () => runtime.devicePages.spokeOf(deviceId),
          },
        }) satisfies Partial<DeviceCommandDependencies>;
      const deps: DeviceCommandDependencies = {
        workspaceId,
        protocolVersion,
        hintsOf: async () => await deviceHintsStateOf(runtime, workspaceId).hints.current(),
        principalId: ownSpeaksFor(runtime),
        localeOf: reader.localeOf,
        turnTakingOf: async (workspace) => voiceTurnTakingOf((await repositories.workspaceSettings.get(workspace)).settings),
        replyWithinMsOf: async (workspace) => await localReplyWithinMs(runtime, state.startupConnections, workspace),
        // The person's own sectors, then those approved memories learned (`DEVICE_PREFERENCE_KEYS`).
        voiceDirectionsOf: async (workspace) =>
          withLearnedSectors(
            voiceDirectionRulesOf((await repositories.workspaceSettings.get(workspace)).settings),
            await learnedSectorsOf(runtime, workspace),
          ),
        ...(state.deviceDirections === undefined
          ? {}
          : {
              voiceDirections: state.deviceDirections,
              proposeVoiceSector: async (sector: VoiceSector, dismissals: number) =>
                await proposeVoiceSector(runtime, workspaceId, sector, dismissals),
            }),
        speechIgnored: () => tellDeviceState(runtime, deviceQosOf(runtime).current),
        schedulerStatus: () => runtime.modelScheduler?.status(),
        // A test's forced load (`--simulate`): the device endpoint refuses the action, so only the owner's own reaches it.
        ...(simulatingOwners.has(runtime)
          ? {
              simulateQos: async (level: DeviceQosLevel | null) => {
                const qos = deviceQosOf(runtime);
                qos.readWith(level === null ? async () => await readBoard() : async () => SIMULATED_QOS_READINGS[level]);
                if (level === null) forcedQos.delete(runtime);
                else forcedQos.add(runtime);
                await qos.check({ immediately: true });
                return { qos: qos.current.level, forced: level !== null };
              },
            }
          : {}),
        ...(simulatingOwners.has(runtime)
          ? {
              stepClock: async (step: { readonly setMs?: number; readonly advanceMs?: number; readonly reset?: true }) => {
                if (step.reset === true) OWNER_TIME.reset();
                else if (step.setMs !== undefined) OWNER_TIME.set(step.setMs);
                else OWNER_TIME.advance(step.advanceMs ?? 0);
                const folder = simulatedClockFolders.get(runtime);
                if (folder !== undefined && step.reset === true) removeSimulatedClock(folder);
                else if (folder !== undefined) writeSimulatedClock(folder, OWNER_TIME.offsetMs());
                return { now: runtime.clock.now(), offsetMs: Math.round(OWNER_TIME.offsetMs()) };
              },
            }
          : {}),
        qosStatus: () => ({ level: deviceQosOf(runtime).current.level, ...(forcedQos.has(runtime) ? { forced: true as const } : {}) }),
        ...(motionLink === undefined
          ? {}
          : {
              motionStatus: () => {
                const events = controllerEvents.get(runtime);
                return {
                  ...motionLink.status(),
                  ...(events === undefined || events.size === 0
                    ? {}
                    : { events: [...events].map(([event, { count, last }]) => ({ event, count, last })) }),
                };
              },
            }),
        zoneOf: reader.zoneOf,
        now: () => new Date(runtime.clock.now()),
        monotonicMs,
        sensorRulesOf: async (workspace) => {
          const { settings } = await repositories.workspaceSettings.get(workspace);
          return {
            quietHours: await deviceQuietHoursOf(runtime, workspace),
            ...definedOnly({
              debounceMs: settings.sensorDebounceMs,
              turnsPerHour: settings.sensorTurnsPerHour,
              decide: settings.sensorDecide,
            }),
            ...(settings.sensorLearn === "on" || settings.sensorLearn === "frozen" ? { learn: settings.sensorLearn } : {}),
          };
        },
        homeOf: async (workspace, principal) => await repositories.tasks.homeOf(workspace, principal),
        transcripts: repositories.transcripts,
        homeSeesFrames: async (workspace, principal) => await seesFrames(workspace, await repositories.tasks.homeOf(workspace, principal)),
        startTurn: async (turn) => {
          const admit = async (into: Partial<IpcPayload<"run">>, intoChat?: string) => {
            const answer = await dispatchCommand(
              runtime,
              "run",
              {
                prompt: turn.prompt,
                workspaceId: turn.workspaceId,
                principal: turn.principalId,
                operationKey: turn.operationKey,
                // A round waits for a person: on the device (`device decide`) or on the web UI.
                approval: "client",
                ...into,
              } satisfies IpcPayload<"run">,
              connection,
              requestId,
              requestShutdown,
              state,
              {
                speech: turn.locale,
                ownerRun: {
                  // A new utterance moves past a round left waiting (a turn the person walked away from): never refused for it.
                  supersedeRound: true,
                  // A Bulgarian question in an English workspace is answered in Bulgarian (SER8 DEV-18).
                  ...definedOnly({ replyLanguage: turn.heardIn }),
                  ...(turn.firstCalls === undefined ? {} : { firstCalls: turn.firstCalls }),
                  ...(intoChat === undefined ? {} : { intoChat }),
                },
              },
            );
            return answer.ok
              ? ({ ok: true, result: answer.result as RunResult } as const)
              : ({ ok: false, error: answer.error ?? { code: "INTERNAL", message: "the turn was not admitted" } } as const);
          };
          if (named !== undefined)
            return await startDeviceTurn(
              deviceChats,
              named,
              turn,
              async (intoChat) => await admit({}, intoChat),
              async (work) => await oneAtATime(`device\u0000${named.stateFolder}`, work),
            );
          const chat = turn.chat;
          if (chat === undefined) return await admit({ target: "home" });
          if (chat.taskId !== undefined) return await admit({}, chat.taskId);
          // A sensor's side chat opened once: two events close together wait their turn here, so the second finds
          // the chat the first opened and titled. With no Home yet, this turn begins Home and the next opens it.
          return await oneAtATime(`${turn.workspaceId}\u0000${turn.principalId}`, async () => {
            const home = await repositories.tasks.homeOf(turn.workspaceId, turn.principalId);
            if (home === undefined) return await admit({ target: "home" });
            const side = await sideChatTitled(runtime, turn.workspaceId, turn.principalId, home, chat.title);
            if (side !== undefined) return await admit({}, side);
            const answer = await admit({ parentChatId: home });
            // Titled whether this admission made it or a retry found it: the title is how the next turn finds it.
            // A title not given leaves the turn running; the next sensor turn opens another.
            if (answer.ok) {
              await repositories.taskSummaries.rename({ taskId: answer.result.taskId, title: chat.title }).catch((error: unknown) => {
                runtime.logger.warn("a sensor's side chat could not be given its title", {
                  taskId: answer.result.taskId,
                  reason: errorMessage(error),
                });
              });
            }
            return answer;
          });
        },
        sensorChatOf: async (workspace, principal) => {
          const title = (await repositories.workspaceSettings.get(workspace)).settings.sensorChat;
          if (title === undefined) return undefined;
          const home = await repositories.tasks.homeOf(workspace, principal);
          const taskId = home === undefined ? undefined : await sideChatTitled(runtime, workspace, principal, home, title);
          return taskId === undefined ? { title } : { title, taskId };
        },
        followTurn: async ({ home, operationKey, locale }) => {
          const admission = await repositories.tasks.getAdmission(home, operationKey);
          if (admission === undefined) return undefined;
          const voice = voiceSpeechOf((await repositories.workspaceSettings.get(workspaceId)).settings);
          const replay = { taskId: home, created: false, replay: true } as const;
          if (admission.state === "committed") {
            // Waiting on a person: the device is asked again, from Home's replayed events, and says the reply.
            const waitingOn = new Set(
              (await repositories.approvals.listForTask(home))
                .filter((row) => row.admissionId === admission.admissionId && row.state === "pending")
                .map((row) => row.approvalId),
            );
            if (waitingOn.size > 0) {
              // Joined partway: what the person heard of it cannot be known, so the reply stands whole.
              runtime.spokenReplies.forget(home);
              const options = spokenOptions(runtime, state, false, voice, undefined, connection);
              let askedAgain = false;
              const subscription = openSubscription(
                runtime,
                state,
                connection,
                requestId,
                speechStream(locale, {
                  ...options,
                  waitingOn,
                  asked: (event) => {
                    askedAgain = true;
                    options.asked(event);
                  },
                }),
              );
              subscription.attach(home, "beginning");
              // Home's events no longer hold the request (the owner restarted, or they were let go): it is asked
              // on the web UI, and the subscription, which would never start, is not kept.
              if (askedAgain) return { ok: true, result: { ...replay, subscriptionId: subscription.subscriptionId } };
              subscription.release();
            }
          }
          // Over (answered, failed or refused): nothing left on its way to say.
          if (admission.state !== "pending" && admission.state !== "claimed") return { ok: true, result: replay };
          // Queued behind another Home turn, it is said from its start, and noted as said; running, from where it
          // is now, joined partway, so the reply stands whole.
          const queued = admission.state === "pending";
          if (!queued) runtime.spokenReplies.forget(home);
          const subscription = openSubscription(
            runtime,
            state,
            connection,
            requestId,
            speechStream(locale, spokenOptions(runtime, state, queued, voice, queued ? operationKey : undefined, connection)),
          );
          subscription.attach(home);
          return { ok: true, result: { ...replay, subscriptionId: subscription.subscriptionId } };
        },
        // As `abort`, as a barge-in: the turn ends `task.stopped`, a side-effecting tool already running finishing.
        stopTurn: async (home) => endTurnOf(runtime, home),
        stopMotion: () => {
          spokenMoveStop(runtime).abort();
          spokenMoveStops.delete(runtime);
          return motionLinks.get(runtime)?.stop() ?? false;
        },
        embody: embodyOn(runtime),
        playback: playbackDepsOf(runtime),
        captions: captionsOf(runtime),
        cards: cardsOf(runtime),
        ...definedOnly({ questions: displayQuestions.get(runtime) }),
        heardOnce: heardBy(runtime),
        homeSaid: {
          ask: async (said, alone) => await homeThingsOf(runtime).quick.atBoard({ ...said, workspaceId, deviceId: OWN_DEVICE }, alone),
          late: (text, lang) => void devicePushes.get(runtime)?.({ kind: "effect", text, lang, effects: [] }),
        },
        // A screen on the device's socket, or on a board's line, is someone at the device: it may answer what the
        // device was asked. One paired on the LAN may wake, stop and answer a question, never an approval.
        ...(displayConnections.has(connection)
          ? {
              screen: screenTouchedOn(runtime, connection, runtime, {
                listen: (lang) => devicePushes.get(runtime)?.({ kind: "effect", text: "", lang, effects: [{ kind: "listen" }] }) ?? false,
              }),
            }
          : {}),
        stopSpokenMove: () => {
          if ((spokenMovesRunning.get(runtime) ?? 0) === 0) return false;
          // Aborting its signal stops the controller and waits, bounded, for the move to say it ended.
          spokenMoveStop(runtime).abort();
          spokenMoveStops.delete(runtime);
          return true;
        },
        presenceChanged: () => presenceChangedOn(runtime, workspaceId),
        // The reflexes, for the sidecar's own body and for a motion controller.
        reflexesOf: async () => await motionReflexesOf(runtime, workspaceId),
        ...(motionLinks.has(runtime) ? { refreshReflexes: async () => await motionLinks.get(runtime)?.refreshReflexes() } : {}),
        spokenReplies: runtime.spokenReplies,
        briefs: runtime.spokenBriefs,
        ...definedOnly({
          logStages: state.deviceStages,
          logDecision: state.deviceDecisions,
          learnedWeights: state.deviceLearned,
        }),
        markHeard: async (home, operationKey, chars) => {
          // Saved already (a reply said after its turn ended); a turn still running is marked as it is saved.
          const admission = await repositories.tasks.getAdmission(home, operationKey);
          if (admission !== undefined) await repositories.transcripts.markHeard(home, admission.admissionId, chars);
        },
        prefill: async (workspace, text) =>
          speculativePrefillOn((await repositories.workspaceSettings.get(workspace)).settings) &&
          runtime.voicePrefill(workspace, text, (taskId, messageId) => runtime.spokenReplies.heardText(taskId, messageId)),
        homeBusy: (home) => runtime.abortRegistry.has(home),
        motionCommand: async (workspace, motion, locale) => {
          const link = motionLinks.get(runtime);
          if (link === undefined) return false;
          if (!motionAllowedBy(await runtime.toolRulesInForce(workspace, ownSpeaksFor(runtime), OWN_DEVICE), motion.toolId)) return false;
          // Said as it starts. It stops with a spoken stop, talking over it, or shutdown; how else it ends is said
          // once the controller says so, since no turn is waiting to hear it.
          const signal = AbortSignal.any([state.shutdown.signal, spokenMoveStop(runtime).signal]);
          const sayEnded = (key: "command.ended.blocked" | "command.ended.limit" | "command.ended.failed") => {
            if (signal.aborted) return;
            devicePushes.get(runtime)?.({ kind: "effect", text: coreIn(locale)(key), lang: locale, effects: [] });
          };
          spokenMovesRunning.set(runtime, (spokenMovesRunning.get(runtime) ?? 0) + 1);
          link
            .goal(motion.goal, { timeoutMs: MOTION_GOAL_TIMEOUT_MS, signal })
            .then(
              (outcome) => {
                if (outcome === "blocked" || outcome === "limit") sayEnded(`command.ended.${outcome}`);
              },
              (error: unknown) => {
                runtime.logger.warn("a spoken motion command did not reach the controller", { error: errorMessage(error) });
                sayEnded("command.ended.failed");
              },
            )
            .finally(() => spokenMovesRunning.set(runtime, (spokenMovesRunning.get(runtime) ?? 1) - 1));
          return true;
        },
        stopTurnOf: async (home, operationKey) => {
          // The running turn's controller, read before and after the admission: unchanged, it is that admission's.
          const running = runtime.abortRegistry.signalFor(home);
          if (running === undefined) return false;
          const admission = await repositories.tasks.getAdmission(home, operationKey);
          if (admission?.state !== "claimed" || runtime.abortRegistry.signalFor(home) !== running) return false;
          return endTurnOf(runtime, home);
        },
        sensorPromptOf: async (workspace, event) =>
          (await repositories.workspaceSettings.get(workspace)).settings[SENSOR_PROMPT_SETTINGS[event]],
        sensors: sensorStateOf(runtime),
        sensorHub: async () => await sensorHubOf(runtime),
        ...(state.saveSwitches === undefined ? {} : { saveSwitches: state.saveSwitches }),
        camera: deviceCameraOf(runtime),
        // The camera is this connection's from now on, until it closes or another watch takes it; so is the board's load.
        watchCamera: (withCamera, cameras) => {
          const camera = deviceCameraOf(runtime);
          const qos = deviceQosOf(runtime);
          const subscriptionId = prefixedId("sub");
          let sequence = 0;
          /** The next event's envelope on this subscription. */
          const envelope = () => {
            sequence += 1;
            return {
              protocolVersion: CLIENT_PROTOCOL_VERSION,
              epoch: "camera",
              sequence,
              runId: "camera",
              attemptId: "camera",
              at: runtime.clock.now(),
            } as const;
          };
          const tell: QosSend = ({ level, reasons }) =>
            connection.sendEvent(subscriptionId, {
              ...envelope(),
              kind: "device.qos",
              level,
              reasons: [...reasons],
            });
          const ask: CaptureRequest = (captureId, capture) =>
            connection.sendEvent(subscriptionId, {
              ...envelope(),
              kind: "camera.capture",
              captureId,
              ...capture,
            });
          const push: EffectPush = (effect) =>
            connection.sendEvent(subscriptionId, {
              ...envelope(),
              kind: "device.effect",
              text: effect.text,
              lang: effect.lang,
              effects: [...effect.effects],
              ...definedOnly({ phrase: effect.phrase }),
            });
          // The sidecar is a body of the agent too: its cue and whether it may move on its own, the levels as the watch
          // opens and each change after; a gesture once, never repeated with a later change.
          let levels: { cue: EmbodimentCue; expressive: boolean } | undefined;
          let opening = true;
          const showCue = (cue: EmbodimentCue) => {
            if (levels !== undefined)
              connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.cue", cue, expressive: levels.expressive });
          };
          const hub = embodimentOf(runtime);
          const detachBody = hub.attach((output) => {
            if (output.kind === "cue") {
              // The hub's state is already the event's: a cue and the hold it comes with go out together, as one.
              const { gesture: _gesture, ...level } = output.cue;
              levels = { cue: level, expressive: expressiveAllowed(hub.state) };
              if (!opening) showCue(output.cue);
            } else if (output.kind === "expressive" && levels !== undefined && levels.expressive !== output.on) {
              levels = { ...levels, expressive: output.on };
              if (!opening) showCue(levels.cue);
            }
          });
          // At device protocol 10, the hints as they change.
          const unwatchHints =
            protocolVersion >= 10
              ? watchDeviceHints(runtime, workspaceId, (hints) =>
                  connection.sendEvent(subscriptionId, { ...envelope(), kind: "device.hints", hints }),
                )
              : undefined;
          const release = () => {
            unwatchHints?.();
            detachBody();
            if (camera.detach(ask) && !camera.attached) loadedSensorHub(runtime)?.world.note({ kind: "cameraAttached", attached: false });
            if (qos.sendIs(tell)) qos.attach(undefined);
            if (devicePushes.get(runtime) === push) devicePushes.delete(runtime);
          };
          // A connection watches once: a repeated watch replaces its earlier subscription rather than holding both.
          const earlier = cameraWatchOf.get(connection);
          if (earlier !== undefined) connection.dropSubscription(earlier);
          connection.createSubscription({ subscriptionId, requestId, onDropped: release });
          cameraWatchOf.set(connection, subscriptionId);
          // A closed connection drops its subscriptions without `onDropped`: it lets go of the camera here.
          connection.onClose(release);
          if (withCamera) {
            camera.attach(ask, cameras);
            loadedSensorHub(runtime)?.world.note({ kind: "cameraAttached", attached: true });
          }
          qos.attach(tell);
          devicePushes.set(runtime, push);
          // The levels in force as it opens: the transport holds them until the watch's answer is out.
          opening = false;
          if (levels !== undefined) showCue(levels.cue);
          return { subscriptionId };
        },
        attachDisplay: (capabilities, { holds }) => {
          const attached = attachConnectionScreen(
            runtime,
            connection,
            requestId,
            (subscriptionId) => ({ id: `socket:${subscriptionId}`, trust: "local", capabilities }),
            { beat: true, pages: holds === undefined ? undefined : { deviceId: OWN_DEVICE, workspaceId, holds } },
          );
          return attached.ok ? { ok: true, result: { subscriptionId: attached.subscriptionId } satisfies DeviceDisplayResult } : attached;
        },
        ...pagesOn(OWN_DEVICE),
        approvalOf: async (approvalId) => await repositories.approvals.get(approvalId),
        voiceApprovable: voiceApprovableOn(runtime),
        asked: (approvalId) => state.deviceAsked.has(approvalId),
        // By the row, so the decision is for exactly the request the device was asked, in the round it was asked in.
        decide: async ({ home, row, approved, decidedBy }) => {
          const answer = await decideRound(decisionDependencies(runtime, await ownerTarget()), {
            taskId: home,
            workspaceId,
            approvalId: row.approvalId,
            expectedSteps: row.steps,
            verdict: approved ? "approve" : "reject",
            decidedBy,
            via: "device",
          });
          if (!answer.ok) return answer;
          state.deviceAsked.delete(row.approvalId);
          cardsOf(runtime).decided(row.approvalId);
          return { ok: true };
        },
      };
      if (named !== undefined && value.action === "manifest" && protocolVersion >= MANIFESTS_SINCE)
        return await takeManifest(runtime.devices, named.id, value);
      if (named !== undefined) {
        const spokenAs = (): string => {
          const { language, voice } = runtime.devices.get(named.id) ?? {};
          return JSON.stringify([language, voice]);
        };
        let asked = spokenAs();
        let isGone = false;
        const answers = async () =>
          await deviceCommand(
            namedDeviceDependencies(deps, named, {
              principalId: runtime.holders.of(named.id),
              localeOf: async (workspace) => await heldReader(runtime, named.id).localeOf(workspace),
              zoneOf: async (workspace) => await heldReader(runtime, named.id).zoneOf(workspace),
              homeOf: async (workspace, principal) => await deviceChatOf(deviceChats, named, workspace, principal),
              startTurn: async (...turn) => {
                // Something new was said: what waited for a yes is refused by it, and its card goes at once.
                runtime.deviceCards.talked(named.id);
                return await deps.startTurn(...turn);
              },
              // One that moves as somebody talks to it holds still, whoever moves it.
              spokenTo: () => {
                motionOf(runtime, state).movers.spoken(named.id);
                if (mayMove(runtime, state, named.id)) stopMoving(runtime, state, named.id);
              },
              stopMotion: () => {
                stopMoving(runtime, state, named.id);
                return true;
              },
              stopSpokenMove: () => {
                const moves = mayMove(runtime, state, named.id);
                if (moves) stopMoving(runtime, state, named.id);
                return moves;
              },
              stopTurn: async (home) => {
                // "Stop" is no yes either: what waits is the app's from now on.
                runtime.deviceCards.talked(named.id);
                return await deps.stopTurn(home);
              },
              watchCamera: (withCamera, cameras) => {
                // It left while it waited its turn: nothing would let go of what it watches.
                if (isGone) throw new TaviError("UNAVAILABLE", "this connection is closed");
                watchedOn.set(named, connection);
                connection.onClose(() => {
                  if (watchedOn.get(named) !== connection) return;
                  letGoOfSources(named, []);
                  lastValuesOf(runtime).went(named.id);
                  void homeBoardsOf(runtime).connected(named.id, []);
                });
                const watch = watchNamedDevice(
                  runtime,
                  connection,
                  requestId,
                  named.id,
                  workspaceId,
                  protocolVersion,
                  () => sensorStateOf(named).cardsTaken,
                  () => sensorStateOf(named).homeTaken,
                  () => sensorStateOf(named).thingsTaken,
                  () => sensorStateOf(named).pagesHold,
                  deviceCameraOf(named),
                  withCamera ? cameras : [],
                  async (device) => await watchedNow(runtime, state, device),
                );
                // Offered in this device's own chat alone, once a person approved the camera (`offeredOn`).
                if (aNamedCamera(runtime) && !namedCameraOffered.has(runtime))
                  offerCameraTool(runtime, state).catch((error: unknown) =>
                    runtime.logger.warn("a device's camera could not be offered to its chat", { error: errorMessage(error) }),
                  );
                return watch;
              },
              camera: deviceCameraOf(named),
              homeSeesFrames: async (workspace, principal) =>
                (await namedCameraOf(runtime, named.id)) !== undefined &&
                (await seesFrames(workspace, await deviceChatOf(deviceChats, named, workspace, principal))),
              answerCall: (answer) => runtime.deviceCalls.answered(named.id, answer),
              happened: (event) => {
                if (event.kind === "motion.pickup") stopMoving(runtime, state, named.id);
                rulesOf(runtime, state).happened(named.id, event);
              },
              takeCatalog: ({ action: _action, part = null, ...piece }) => {
                const parts = runtime.devices.get(named.id)?.parts ?? [];
                const isIts = part === null ? parts.length === 0 : parts.some((one) => one.part === part);
                return isIts && runtime.deviceCatalogs.taken(named.id, part, piece, runtime.clock.now());
              },
              takeFaults: async ({ action: _action, part = null, ...piece }) => await faultsOf(runtime).taken(named.id, part, piece),
              chart: async ({ action: _action, ...chart }) => await homeScreensOf(runtime).chart(named.id, workspaceId, chart),
              switchLight: async ({ light, on }) => {
                // Only what it shows is switched there.
                if (!homeScreensOf(runtime).shows(named.id, workspaceId, "lights")) return false;
                const principalId = runtime.holders.of(named.id);
                if (principalId === undefined) return false;
                const chat = async (): Promise<string | undefined> => await deviceChatOf(deviceChats, named, workspaceId, principalId);
                return await homeThingsOf(runtime).quick.atScreen({ workspaceId, principalId, deviceId: named.id }, chat, light, on);
              },
              ...pagesOn(named.id),
              pagesHoldChanged: () => runtime.devicePages.holdsChanged(named.id),
              thingsTakenChanged: () => homeScreensOf(runtime).pagesChanged(),
              takeSetting: async ({ action: _action, part = null, ...said }) => await settingsOf(runtime).said(named.id, part, said),
              loudness: async (change) => {
                const device = named.record();
                return device === undefined ? undefined : await settingsOf(runtime).loudness(device, change);
              },
              answerNotice: async (noticeId, answer) => await runtime.deviceNotices.answer(named.id, workspaceId, noticeId, answer),
              answerCard: async (cardId, answer) =>
                await runtime.deviceCards.answer(named.id, workspaceId, cardId, answer, async ({ taskId, steps, approved }) => {
                  const decided = await decideRound(decisionDependencies(runtime, await ownerTarget()), {
                    taskId,
                    workspaceId,
                    expectedSteps: steps,
                    verdict: approved ? "approve" : "reject",
                    decidedBy: `device:${named.id}`,
                    via: "device",
                  });
                  if (!decided.ok)
                    runtime.logger.warn("a card's answer was not taken", { device: named.id, taskId, code: decided.error.code });
                  return decided.ok;
                }),
              attachDisplay: async (capabilities, { part, holds }) => {
                const pages = holds === undefined ? undefined : { deviceId: named.id, workspaceId, holds };
                const attached = await attachNamedScreen(runtime, named, part ?? null, connection, requestId, capabilities, pages);
                if (!attached.ok) return attached;
                return { ok: true, result: { subscriptionId: attached.subscriptionId } satisfies DeviceDisplayResult };
              },
              ...(displayConnections.has(connection)
                ? {
                    screen: screenTouchedOn(runtime, connection, named, {
                      // It has no way to have a board listen: that is a button's there.
                      listen: () => false,
                      hush: () => namedHushOf.get(named)?.forEach((hush) => hush()),
                    }),
                  }
                : {}),
              questions: namedScreensOf(runtime, named),
              heardOnce: heardBy(runtime, named.id),
              homeSaid: {
                ask: async (said, alone) => await homeThingsOf(runtime).quick.atBoard({ ...said, workspaceId, deviceId: named.id }, alone),
                late: (text, _lang, key) =>
                  void runtime.deviceCalls
                    .say({ deviceId: named.id, workspaceId, text, key })
                    .catch((error: unknown) =>
                      runtime.logger.warn("a device could not say that a light did not answer", { error: errorMessage(error) }),
                    ),
              },
              embody: embodyOn(runtime, named),
              playback: playbackDepsOf(runtime, named),
              captions: captionsOf(runtime, named),
              cards: {
                timer: (seconds) => {
                  const { timer } = cardsOf(runtime, named);
                  if (seconds === undefined) return timer(undefined);
                  // One that nothing there can ring was not begun.
                  void speaksInForce(runtime.devices, named.record()).then(
                    (rings) => rings && timer(seconds),
                    (error: unknown) => runtime.logger.warn("a timer could not be shown", { error: errorMessage(error) }),
                  );
                },
              },
              warn: deviceChats.warn,
            }),
            value,
          );
        const cameMs = monotonicMs();
        const arrives = value.action === "display" || value.action === "watch";
        const heard = arrives ? connection.onClose(() => (isGone = true)) : undefined;
        let answer = arrives ? await takenInTurn(runtime)(answers).finally(heard) : await answers();
        if (value.action === "sensor" && answer.ok && wasTaken(answer.result as DeviceSensorResult)) {
          lastValuesOf(runtime).said(named.id);
          void homeBoardsOf(runtime)
            .reported(named.id, named.record()?.parts.length === 0 ? null : (value.source ?? null), {
              ...value,
              kind: value.event === undefined ? value.kind : SENSOR_EVENT_KINDS[value.event],
              paused: sensorStateOf(named).paused,
              cameMs,
            })
            .then((alarmBegins) => alarmBegins && alarmSoundedOn(runtime, workspaceId));
        }
        if (value.action === "applied" && answer.ok) void homeBoardsOf(runtime).set(named.id, value.part ?? null);
        if (value.action !== "settings" || !answer.ok || protocolVersion < MANIFESTS_SINCE) return answer;
        let device = await standingOf(runtime.devices, named.id, value.capabilities?.manifests);
        // Given another language or voice meanwhile: the words and the name are of one and the same moment.
        while (spokenAs() !== asked) {
          asked = spokenAs();
          answer = await answers();
          if (!answer.ok) return answer;
          device = await standingOf(runtime.devices, named.id, value.capabilities?.manifests);
        }
        const here = value.capabilities?.manifests?.map(({ part }) => part) ?? [];
        letGoOfSources(named, here);
        lastValuesOf(runtime).went(named.id);
        void homeBoardsOf(runtime).connected(named.id, here);
        const settings = answer.result as DeviceSettingsResult;
        if (device === undefined) return { ok: true, result: settings };
        return { ok: true, result: { ...settings, device: { ...device, timezone: await reader.zoneOf(workspaceId) } } };
      }
      // The held notices are scored again between requests with what the device's requests are given.
      deviceDepsOf.set(runtime, deps);
      return await deviceCommand(deps, value);
    },
    display: async (value) => {
      // Pairing, listing, removing and setting are the person's, never a page's through the web bridge.
      if (isPage(caller) && DISPLAY_PERSON_ACTIONS.includes(value.action))
        return { ok: false, error: { code: "NOT_AUTHORIZED", message: `display ${value.action} is the person's: run tavi display` } };
      const pairings = displayPairingsOf(runtime);
      const held = lanHeldOf(runtime);
      switch (value.action) {
        case "pair": {
          const code = pairings.pair(value.name);
          if (code === undefined)
            return {
              ok: false,
              error: {
                code: "BUDGET_EXCEEDED",
                message: `as many screens are paired as may be (${String(DISPLAY_PAIRED_MAX)}): remove one first`,
              },
            };
          return { ok: true, result: { action: "pair", name: value.name, ...code } satisfies DisplayResult };
        }
        case "list": {
          const waiting = pairings.waiting();
          return {
            ok: true,
            result: {
              action: "list",
              screens: pairings.list().map((screen) => pairedScreenOf(screen, held)),
              ...(waiting.length === 0 ? {} : { waiting }),
            } satisfies DisplayResult,
          };
        }
        case "remove": {
          const removed = pairings.remove(value.name);
          letGoOfLanScreen(held, value.name);
          return { ok: true, result: { action: "remove", removed } satisfies DisplayResult };
        }
        case "set": {
          const screen = pairings.set(value.name, definedOnly({ captions: value.captions, cards: value.cards }));
          if (screen === undefined) return { ok: false, error: { code: "NOT_FOUND", message: `no screen is paired as ${value.name}` } };
          // Attached now: attached again, on its own connection, with what it may now be shown.
          const now = held.get(value.name);
          if (now !== undefined) attachLanScreen(runtime, now.connection, now.requestId, screen, now.capabilities);
          return { ok: true, result: { action: "set", screen: pairedScreenOf(screen, held) } satisfies DisplayResult };
        }
        case "redeem": {
          const redeemed = pairings.redeem(value.code);
          if (redeemed === undefined)
            return {
              ok: false,
              error: { code: "NOT_AUTHORIZED", message: "that code is not one waiting: ask for a new one with tavi display pair" },
            };
          return { ok: true, result: { action: "redeem", ...redeemed } satisfies DisplayResult };
        }
        case "attach": {
          const screen = pairings.screenOf(value.token);
          if (screen === undefined) return { ok: false, error: { code: "NOT_AUTHORIZED", message: "this screen is not paired" } };
          if (!runtime.memoryProfile.deviceProfile)
            return { ok: false, error: { code: "UNSUPPORTED", message: "a screen shows a device: run tavi serve --profile device" } };
          if (displayConnections.has(connection) && !lanScreenOf.has(connection))
            return { ok: false, error: { code: "NOT_AUTHORIZED", message: "a screen at the device cannot attach as a paired one" } };
          const attached = attachLanScreen(runtime, connection, requestId, screen, value.capabilities);
          return attached.ok
            ? { ok: true, result: { action: "attach", name: screen.name, subscriptionId: attached.subscriptionId } satisfies DisplayResult }
            : attached;
        }
        case "held":
          return { ok: true, result: { action: "held", held: lanScreenOf.has(connection) } satisfies DisplayResult };
        case "input": {
          if (!lanScreenOf.has(connection))
            return { ok: false, error: { code: "NOT_AUTHORIZED", message: "only a paired screen's connection sends its input" } };
          // Through the device's own input and its one gate, as the paired screen it is.
          const answer = await routes.device({ action: "input", input: value.input });
          return answer.ok
            ? { ok: true, result: { action: "input", ...(answer.result as DeviceInputResult) } satisfies DisplayResult }
            : answer;
        }
      }
    },
    browse: async (value) => {
      // The canvas's attach picker: folders under the roots, each by a token issued on this connection (I-web).
      const picks = picksOf(state, connection);
      return await browseCommand(
        {
          folders: runtime.chatFolders,
          principalOf,
          ...(picks === undefined ? {} : { picks }),
        },
        value,
      );
    },
    review: async (value) => {
      // Artifact decisions, and with `resume` the review suspension's
      // acknowledgement under its own key.
      return await reviewRound(
        {
          ...decisionDependencies(runtime, await ownerTarget()),
          now: () => runtime.clock.now(),
          materializeArtifact: runtime.materializeArtifact,
        },
        { ...value, reviewedBy: deciderOf(caller, value.reviewedBy) },
      );
    },
    abort: async (value) => {
      // Signals the *current* admission's controller from the decorator's
      // registry, so it reaches a resumed turn and not only an
      // IPC-started one. Distinct from `cancel`, which also ends the task on the ledger.
      const input = value;
      if ((await repositories.tasks.get(input.taskId)) === undefined) {
        return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.taskId });
      }
      // A turn a barge-in stopped while a side-effecting tool finishes is reached too: this ends the tool.
      if (!runtime.abortRegistry.abort(input.taskId)) {
        return {
          ok: false,
          error: {
            code: IPC_NOT_RUNNING,
            message: `Task ${input.taskId} has no running admission; use \`tavi cancel ${input.taskId}\` to cancel it`,
          },
        };
      }
      return { ok: true, result: { aborted: true } };
    },
    doctor: async () => {
      // `skip`: either integrity check (quick or `--deep`) reads every page synchronously, and this runs in
      // the daemon's own event loop — an attached `doctor` would freeze IPC and
      // the scheduler for the duration. The report says the
      // check was skipped, and the direct path still runs it.
      return { ok: true, result: await buildDoctorDocument(runtime, { integrity: "skip", health: await state.health.trend() }) };
    },
    cancel: async (value) => {
      // Required by the schema: a payload without them never reaches here.
      const input = value;
      const cancelled = await repositories.tasks.get(input.taskId);
      if (cancelled === undefined) {
        return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.taskId });
      }
      // Home never ends: Stop aborts its turn, and nothing cancels the chat.
      if (cancelled.chatKind === "home") return refuseKeyed("CONFLICT", "error.task.homeNeverCancelled");
      const { record, cancelledApprovals } = await recordCancellation(
        runtime.store,
        {
          taskId: input.taskId,
          reason: input.reason,
          operator: deciderOf(caller, input.operator) ?? "operator",
        },
        () => runtime.clock.now(),
      );
      // The record stops what comes next; a turn running now hears of it here, or it would answer in full.
      runtime.abortRegistry.abort(input.taskId);
      // A scheduled run that will not go on now frees its schedule at once, not at its wait's deadline.
      if (runtime.scheduleDependencies !== undefined) await releaseEndedHolds(runtime.scheduleDependencies, runtime.clock.now());
      return { ok: true, result: { ...record, cancelledApprovals } };
    },
    recover: async (value) => {
      // `taskId` and `generation` are required by the schema.
      const input = value;
      const document = await terminateExecution(
        runtime.store,
        {
          taskId: input.taskId,
          generation: input.generation,
          reason: input.reason ?? "",
          operator: deciderOf(caller, input.operator) ?? "operator",
        },
        () => runtime.clock.now(),
      );
      return { ok: true, result: document };
    },
    shutdown: async (input) => {
      // Acknowledged before it is acted on: the client must not wait for the
      // server it is talking to to disappear.
      setImmediate(() => requestShutdown(input?.reason ?? "requested over IPC"));
      return { ok: true, result: { stopping: true } };
    },
    "plugin-commands": async (value) => {
      // Plugins' slash commands: listed for a front end's help, and run — answered by the plugin, never a turn.
      const payload = value;
      // Tavi's own commands are described in the reader's language.
      if (payload.action === "list") {
        const listing = payload.workspaceId ?? DEFAULT_WORKSPACE_ID;
        const t = await channelWords(workspaceLocaleOf(repositories.workspaceSettings), {
          workspaceId: listing,
          principalId: principalOf(listing),
        });
        return { ok: true, result: { commands: commandsIn(runtime.turnHooks.commands(), t) } satisfies PluginCommandsAnswer };
      }
      const workspaceId = payload.workspaceId ?? "default";
      const principalId = principalOf(workspaceId);
      if (principalId === undefined)
        return { ok: false, error: { code: "NOT_AUTHORIZED", message: `no operator acts in workspace ${workspaceId}` } };
      // The chat's task only when it is this workspace's and this person's, as `approvals show` holds it.
      const named = payload.taskId === undefined ? undefined : await repositories.tasks.get(payload.taskId);
      const taskId =
        named !== undefined && named.workspaceId === workspaceId && named.principalId === principalId
          ? named.taskId
          : prefixedId("command");
      const viaBridge = isPage(caller);
      const envelope: ModEnvelope = Object.freeze({
        workspaceId,
        principalId,
        taskId,
        runId: taskId,
        source: viaBridge ? "web" : "ipc",
        frontEnd: viaBridge ? ("web" as const) : ("ipc" as const),
        attended: true,
        // The person's language: the command answers in it.
        locale: localeOf((await repositories.workspaceSettings.get(workspaceId, principalId)).settings),
      });
      const answer = await runtime.turnHooks.runCommand(payload.name.toLowerCase(), { envelope, args: payload.args });
      if (answer === undefined) return refuseKeyed("NOT_FOUND", "error.plugin.noCommand", { name: payload.name });
      return { ok: true, result: { text: maskPluginText(answer.text, MOD_COMMAND_TEXT_MAX_CHARS) } satisfies PluginCommandsAnswer };
    },
    "reset-instance": async () => {
      // The payload schema already demanded the typed confirmation. Deleting
      // waits for the owner to stop: its database is open until then.
      const leavesThings = hasMatterServer(runtime.dataDirectory);
      // Said while there is somebody to tell, and before anything is stopped.
      if (leavesThings) await (await import("../features/matter/leave.js")).mayLeaveMatter(runtime.dataDirectory);
      state.resetRequested = true;
      // Read before the stop: an external memory provider's own index is not the reset's to reach.
      const memoryProviders = await runtime.memoryProviderSync.selectedExternal().catch(() => []);
      setImmediate(() => requestShutdown("instance reset requested"));
      return {
        ok: true,
        result: {
          resetting: true,
          ...(memoryProviders.length === 0 ? {} : { memoryProviders }),
          ...(leavesThings ? { leavesThings } : {}),
        } satisfies ResetInstanceResult,
      };
    },
  };
  try {
    // The schema parsed the payload for this command: the route takes it as its own.
    return await (routes[command as IpcCommand] as (value: unknown) => Promise<CommandAnswer>)(parsed.value);
  } catch (error) {
    return refusalFrom(error);
  }
}

/**
 * The error for an owner socket, or a device's, whose path is too long to bind, or undefined when both fit (and on
 * Windows, where both are named pipes).
 */
export function socketPathsTooLong(
  options: Pick<ServeOptions, "dataDirectory" | "deviceDirectory">,
  deviceProfile: boolean,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): TaviError | undefined {
  if (platform === "win32") return undefined;
  return (
    (socketDirectory(env) === undefined
      ? socketPathTooLong(ipcPaths(options.dataDirectory).socketPath, "The data directory", "--data-dir")
      : socketPathTooLong(ownerSocket(options.dataDirectory, env), "The socket folder", SOCKET_DIRECTORY_VARIABLE)) ??
    (deviceProfile ? deviceSocketTooLong(deviceDirectoryOf(options)) : undefined)
  );
}

const SOCKET_DIRECTORY_VARIABLE = "TAVI_SOCKET_DIR";

function socketDirectory(env: NodeJS.ProcessEnv): string | undefined {
  const named = env[SOCKET_DIRECTORY_VARIABLE];
  return named === undefined || named.trim() === "" ? undefined : resolve(named);
}

function ownerSocket(dataDirectory: string, env: NodeJS.ProcessEnv): string {
  const named = socketDirectory(env);
  if (named === undefined) return ipcPaths(dataDirectory).socketPath;
  // Named after the data directory, so that its ownership covers the socket and owners may share the folder.
  let directory = resolve(dataDirectory);
  try {
    directory = realpathSync(directory);
  } catch {
    // Not made yet: only the path's length is being asked.
  }
  return join(named, `ipc-${sha256Hex(directory).slice(0, 12)}.sock`);
}

/** The folder `TAVI_SOCKET_DIR` names, made private when missing; refused when it is a link, someone else's or open to others. */
function socketFolder(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stats = lstatSync(directory);
  const refused = (problem: string): TaviError =>
    new TaviError(
      "NOT_AUTHORIZED",
      `the socket folder ${directory} ${problem}; set ${SOCKET_DIRECTORY_VARIABLE} to a private folder, such as ${join(directory, "tavi")}`,
    );
  if (!stats.isDirectory()) throw refused("is a link, not a folder");
  if (!ownedHere(directory, stats)) throw refused("belongs to another user");
  const problem = privacyProblem(directory, stats);
  if (problem !== undefined) throw refused(`is open to other users (${problem})`);
}

/**
 * Where the owner binds: a socket file in the private `runtime/` directory, or in `TAVI_SOCKET_DIR`, for a data
 * directory whose drive holds no sockets (exFAT) or whose path is too long for one; on Windows a named pipe under a
 * fresh random name. Published through discovery wherever it is, which is what every client reads.
 */
function ownerEndpoint(dataDirectory: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? newPipeEndpoint() : ownerSocket(dataDirectory, process.env);
}

/** Run a promise under a deadline; `"timeout"` means the deadline expired. */
async function withDeadline<T>(work: Promise<T>, deadlineMs: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadlineMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    // `finally`, not a trailing statement: a rejecting `work` used to throw
    // straight past the clear, leaving the timer scheduled.
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The one answer for a task that does not exist and one in another workspace, so a read never says which. */
function taskNotFound(
  task: { readonly workspaceId: string } | undefined,
  input: { readonly taskId: string; readonly workspaceId?: string | undefined },
): IpcRefusal | undefined {
  if (task !== undefined && (input.workspaceId === undefined || task.workspaceId === input.workspaceId)) return undefined;
  return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.taskId });
}

/**
 * How long a device reply may take to begin (`DeviceSettingsResult.replyWithinMs`): the first-byte timeout of the
 * workspace's chat model when its connection is local, which may load the model first; undefined for a remote one,
 * which answers within the simulator's own default (SER8 DEV-1).
 */
async function localReplyWithinMs(
  runtime: TaviRuntime,
  startupProviders: readonly ProviderConnection[],
  workspaceId: string,
): Promise<number | undefined> {
  const target = await runtime.localChats.chatModelOf(workspaceId, undefined);
  if (target === undefined || (await runtime.localChats.locality(target.connectionId)) !== "local") return undefined;
  // The stored connection first, as the runtime reads it; else the one the command line configured.
  const stored = (await runtime.store.asPort().repositories.modelConfig.listConnections()).find(
    (entry) => entry.connectionId === target.connectionId,
  );
  const connection =
    stored === undefined
      ? startupProviders.find((provider) => provider.connectionId === target.connectionId)
      : providerConnectionOf(stored);
  return connection === undefined ? undefined : streamDeadlinesOf(connection, { model: target.model }).firstByteMs;
}

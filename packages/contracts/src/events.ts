import { sinceDeviceProtocol } from "./device-since.js";
import { DEVICE_PEERS_MAX, DevicePeerSchema } from "./link-manifest.js";
import { z } from "zod";

import { IdSchema, TimestampSchema } from "./ids.js";
import { ApprovalRowIdSchema, IPC_MAX_MESSAGE_CHARS, MAX_REVIEW_EVENT_REQUESTS } from "./ipc-limits.js";
import { ApprovalDisplaySchema } from "./approval-card.js";
import { ApprovalProvenanceSchema, ApprovalScopeSchema, GateVerdictSchema } from "./tool-policy.js";
import { AgentWaitOutcomeSchema, AskUserChoicesSchema } from "./agent-communication.js";
import { BrowserHandoffSchema, BrowserHandoffSettlementSchema } from "./browser-handoff.js";
import { ConnectRequestSchema, ConnectSettlementSchema } from "./app-connect.js";
import { TOOL_OUTPUT_REDACTION_KINDS } from "./redaction.js";
import { ToolShowsSchema } from "./shown.js";
import { boundTurnKnownUrls, TurnKnownUrlsSchema } from "./known-url.js";
import { clip } from "./util.js";
import { callAsked, CallRefSchema, deviceSay, deviceShow } from "./device-calls.js";
import { settingAsked } from "./device-settings.js";
import { DEVICE_FILL_MESSAGE, DEVICE_PAGES, DEVICE_PAGES_MESSAGE, DeviceFillSchema, fillsOne, pagesAgree } from "./device-pages.js";
import { DeviceHomeSchema, HomePageSchema } from "./home-sensors.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
import { LinkNameSchema } from "./link-manifest.js";
import { DEVICE_FILLER_NAMES } from "./voice-fillers.js";
import { CAMERA_ZONES } from "./sensor-kinds.js";
import { EmbodimentCueSchema, EmbodimentGazeSchema, SpeechTrackSchema } from "./embodiment.js";
import {
  DisplayCaptionSchema,
  DisplayCardSchema,
  DisplayClearSchema,
  DisplayPrefsSchema,
  DisplaySceneSchema,
  DisplayStatusSchema,
} from "./display.js";
import {
  CameraIdSchema,
  DEVICE_PHRASE_NAMES,
  DEVICE_QOS_LEVELS,
  DEVICE_QOS_REASONS,
  DeviceEffectSchema,
  DEVICE_LIVE_MAX,
  DeviceLiveNumberSchema,
  DeviceNamedSchema,
  DeviceNoticeIdSchema,
  DEVICE_CARD_ASK_SECONDS,
  DEVICE_CARD_NOTE_MAX,
  DEVICE_CARD_TITLE_MAX,
  DEVICE_CARDS,
} from "./device-ipc.js";
import { RecognitionHintsSchema } from "./recognition-hints.js";
// Acyclic: mods.ts imports only tool-policy.js, task-origins.js and types.
import { MAX_TURN_SUGGESTIONS, TURN_SUGGESTION_MAX_CHARS } from "./mods.js";

/**
 * Client event contract.
 *
 * Events are runtime-validated, versioned and strictly ordered within a stream
 * epoch. Raw graph state and provider reasoning never appear here; a streaming
 * test asserts private fields stay out.
 */

/** Client v3 adds task.spawned, v4 wait.settled, v5 browser.controlled, v6 turn.steered, v7 plugin.status, plugin.notice, plugin.state and turn.suggested, v8 task.stopped, v9 a device sensor's `effect` answer and `volume.set` and `chime` effects; older strict event consumers are refused at handshake. IPC frames version separately. */
export const CLIENT_PROTOCOL_VERSION = 9;

/**
 * A screen's frames: sent only on a device's `display` subscription, never into a run's stream, whose bus refuses
 * them.
 */
export const DISPLAY_EVENT_KINDS = [
  "display.scene",
  "display.attend",
  "display.speech",
  "display.caption",
  "display.card",
  "display.status",
  "display.clear",
  "display.prefs",
  "display.beat",
] as const;

export const CLIENT_EVENT_KINDS = [
  "run.started",
  "text.delta",
  "speech.chunk",
  "camera.capture",
  "device.qos",
  "device.effect",
  "device.cue",
  "device.hints",
  "device.notice",
  "device.live",
  "device.home",
  "device.page",
  "device.pages",
  "device.fill",
  "device.card",
  "device.named",
  "device.peers",
  "device.say",
  "device.show",
  "device.call",
  "device.cancel",
  "device.set",
  ...DISPLAY_EVENT_KINDS,
  "tool.started",
  "tool.completed",
  "tool.failed",
  "approval.required",
  "approval.settled",
  "attempt.replaced",
  "task.spawned",
  "task.waiting",
  "wait.settled",
  "browser.controlled",
  "turn.steered",
  "plugin.status",
  "plugin.notice",
  "plugin.state",
  "turn.suggested",
  "task.review_required",
  "task.completed",
  "task.failed",
  "task.stopped",
  "resync.required",
] as const;

export const ClientEventKindSchema = z.enum(CLIENT_EVENT_KINDS);
export type ClientEventKind = z.infer<typeof ClientEventKindSchema>;

/**
 * The bound on every externally sourced text field of an event, named once.
 *
 * The schema below uses these and `boundEventPayloads` clamps to them, so a
 * bound changed in one place cannot turn clamping back into refusal. Their
 * content comes from outside the producer's control — a tool's error body, a
 * provider's failure message, a model's final text, a tool name the model made
 * up — so a producer cannot promise to stay inside them, and an event the
 * schema refuses used to throw out of the graph's own event handler and fail
 * the task it was only reporting on. Identity fields (`IdSchema`) are not here:
 * clamping an id would break the correlation it exists for.
 */
export const EVENT_TEXT_BOUNDS = {
  text: 64 * 1024,
  // A notice's words as a device says them.
  say: 64 * 1024,
  finalText: 128 * 1024,
  message: IPC_MAX_MESSAGE_CHARS,
  summary: IPC_MAX_MESSAGE_CHARS,
  reason: 500,
  on: 500,
  question: 4000,
  toolName: 128,
  errorCode: 64,
  effect: 64,
  decidedBy: 128,
  scopeGroup: 128,
  via: 128,
  replyText: 4000,
  context: 280,
  // A plugin's status line and notice.
  line: 200,
  notice: 2_000,
  // What a card on a small screen says, and the line under it.
  title: DEVICE_CARD_TITLE_MAX,
  note: DEVICE_CARD_NOTE_MAX,
} as const;

/** A plugin's status line: at most this long; an empty or absent line clears it. */
export const PLUGIN_STATUS_MAX_CHARS = EVENT_TEXT_BOUNDS.line;
/** A plugin's notice: at most this long. */
export const PLUGIN_NOTICE_MAX_CHARS = EVENT_TEXT_BOUNDS.notice;
/** A value a plugin publishes for its canvas contribution: at most this much JSON. */
export const PLUGIN_STATE_MAX_CHARS = 16_384;

/**
 * A wait's id on an event. An identity, so never clamped (a clipped id no
 * longer names its wait); bounded above every id `waitRowId` builds.
 */
const WaitIdSchema = z.string().min(1).max(512);

/** Fields among `EVENT_TEXT_BOUNDS` whose schema also requires at least one character. */
const NON_EMPTY_TEXT_FIELDS: ReadonlySet<string> = new Set(["on", "toolName", "errorCode", "decidedBy", "via"]);

/** Provider-reported totals for the execution that emitted this outcome. */
export const ExecutionMetricsSchema = z.object({
  models: z.array(z.string().max(512)).max(64),
  totalTokens: z.number().int().nonnegative(),
  partial: z.boolean(),
  /** The input tokens providers reported reading from their prompt cache, when any did. */
  cacheReadTokens: z.number().int().nonnegative().optional(),
  /** The prompt tokens a local server read past its cache, and the milliseconds it took, summed over the turn (`ModelUsage.promptEvalTokens`). */
  promptEvalTokens: z.number().int().nonnegative().optional(),
  promptEvalMs: z.number().nonnegative().optional(),
});
export type ExecutionMetrics = z.infer<typeof ExecutionMetricsSchema>;

const envelope = {
  protocolVersion: z.literal(CLIENT_PROTOCOL_VERSION),
  /** Stream epoch: a new epoch means cursors from the old one cannot be replayed gaplessly. */
  epoch: IdSchema,
  /** Monotonically ordered sequence within `epoch`. */
  sequence: z.number().int().nonnegative(),
  runId: IdSchema,
  attemptId: IdSchema,
  at: TimestampSchema,
};

/**
 * The run's owner stopped answering this round under the run's `--approval`
 * policy (`approve`/`deny`), and why: the round is left for a person. Carried
 * by the round's suspension events (`approval.required`, `task.review_required`)
 * when the owner publishes them again on giving up, so a client that left the
 * round to the owner stops waiting for it. Additive: an older client strips it
 * and sees the round announced twice, which every reducer folds into one.
 * `reason` is a short code (`not-own-artifact`, `decided-elsewhere`,
 * `unavailable`, `round-limit`), free text so a new one is never unreadable.
 */
export const PolicyStoppedSchema = z.object({
  reason: z.string().min(1).max(64),
  message: z.string().max(EVENT_TEXT_BOUNDS.reason),
});
export type PolicyStopped = z.infer<typeof PolicyStoppedSchema>;

/**
 * The turn read untrusted data, and the URLs its conversation already holds
 * (`boundTurnKnownUrls`): the canvas names the host of, and asks before
 * opening, a link in the answer that is none of them (`isKnownNavigation`). Carried by the first `text.delta` after a model call of a tainted
 * turn begins (`knownUrls` only when they changed since the last sent) and by
 * `task.completed`. Sticky for the stream: a later event without them keeps
 * what was sent. Additive: an older client strips them and draws plain links.
 */
const turnTaint = {
  tainted: z.literal(true).optional(),
  knownUrls: TurnKnownUrlsSchema.optional(),
};

export const ClientEventSchema = z.discriminatedUnion("kind", [
  z.object({
    ...envelope,
    kind: z.literal("task.spawned"),
    childRunId: IdSchema,
    workerAgentId: IdSchema,
    agentDefinitionId: IdSchema.optional(),
    depth: z.number().int().positive(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("run.started"),
    threadId: IdSchema,
    workspaceId: IdSchema,
  }),
  z.object({
    ...envelope,
    kind: z.literal("text.delta"),
    blockId: IdSchema,
    text: z.string().max(EVENT_TEXT_BOUNDS.text),
    ...turnTaint,
  }),
  /**
   * A piece of the reply to say aloud, on a device's subscription only, in
   * place of its `text.delta`s: cut at a sentence end (or a long clause's
   * comma), with markdown and code left out and numbers written out in the
   * workspace's language (`@tavi/plugin-device/speech`). It carries the
   * envelope of the event that closed it, so several chunks may share one
   * `sequence`. No other subscription carries it, so no client protocol bump:
   * a device's own fields are versioned by the IPC protocol it negotiates (v8).
   */
  z.object({
    ...envelope,
    kind: z.literal("speech.chunk"),
    blockId: IdSchema,
    text: z.string().max(EVENT_TEXT_BOUNDS.text),
    /**
     * The chunk's place in its turn's speech, from 0: what `device spoken` and
     * an `interrupt`'s `heard` name, so the owner knows how much of the reply
     * the person heard.
     */
    chunkIndex: z.number().int().nonnegative(),
    /**
     * The language the chunk is written and read in, by its own script: the
     * voice to say it with. A reply in Bulgarian to an English workspace is
     * said in Bulgarian.
     */
    lang: z.enum(SUPPORTED_LOCALES),
    /**
     * A filler (`voice-fillers.ts`), said while a tool runs: ephemeral, never part of the reply or of what the
     * person heard of it. The device plays it by name from its cache, `text` being the same words. It carries the
     * `chunkIndex` of the reply chunk it comes before, and is never reported by `device spoken` or an
     * `interrupt`'s `heard`.
     */
    filler: z.enum(DEVICE_FILLER_NAMES).optional(),
    /**
     * A device phrase (`DevicePhrases`) the owner has the device say, by name from its cache: a failed turn's
     * `turnFailed` or `modelUnavailable`, and `stillWorking`. Ephemeral, as a filler is.
     */
    phrase: z.enum(DEVICE_PHRASE_NAMES).optional(),
  }),
  /**
   * Take one frame, on a device's camera subscription only (`device watch`):
   * `camera.look` asked for it. The sidecar answers with `device frame`
   * naming `captureId`, the frame shrunk to at most `maxEdge` pixels on its
   * longer side: from camera `cameraId` (absent: its only one), cropped to
   * `zone` first when it names one. `read: "code"` asks for the sharpest
   * still, for a code or text to be read. `frames` and `intervalMs` are
   * reserved for bursts. No other subscription carries it, so no client
   * protocol bump.
   */
  z.object({
    ...envelope,
    kind: z.literal("camera.capture"),
    captureId: IdSchema,
    maxEdge: z.number().int().min(64).max(4096),
    cameraId: CameraIdSchema.optional(),
    zone: z.enum(CAMERA_ZONES).optional(),
    read: z.literal("code").optional(),
    frames: z.number().int().min(1).max(16).optional(),
    intervalMs: z.number().int().min(0).max(10_000).optional(),
  }),
  /**
   * How hard the board is pressed (`DEVICE_QOS_LEVELS`), on a device's watch subscription only (`device watch`): sent
   * when it opens if the board is already pressed, and each time the level changes, with why. No other subscription carries it, so no client protocol
   * bump.
   */
  z.object({
    ...envelope,
    kind: z.literal("device.qos"),
    level: z.enum(DEVICE_QOS_LEVELS),
    reasons: z.array(z.enum(DEVICE_QOS_REASONS)).max(DEVICE_QOS_REASONS.length),
  }),
  /**
   * What a sensor's held notice comes to once the owner releases it outside any answer to the sidecar (a doorbell held
   * through a call, said once the call ends): say `phrase` by name from the cache, else `text`, and do `effects`, as
   * a sensor's `effect` answer. On a device's watch subscription only, so no client protocol bump.
   */
  z.object({
    ...envelope,
    kind: z.literal("device.effect"),
    phrase: z.enum(DEVICE_PHRASE_NAMES).optional(),
    text: z.string().max(EVENT_TEXT_BOUNDS.text),
    lang: z.enum(SUPPORTED_LOCALES),
    effects: z.array(DeviceEffectSchema).max(8),
  }),
  /**
   * The agent's cue, for a body the sidecar drives itself (a light ring, a head on its own servos): what the agent is
   * doing, its mood and a gesture done once per id, and whether motion nobody asked for may run now (`expressive`:
   * off in quiet hours, on a stop or a pickup, asleep, and while the board is at `minimal`; whether such motion is
   * wanted at all is `motion.reflexes`, in `device settings`). Sent when the watch opens and as either changes. On a device's watch subscription only, so no client
   * protocol bump.
   */
  z.object({
    ...envelope,
    kind: z.literal("device.cue"),
    cue: EmbodimentCueSchema,
    expressive: z.boolean(),
    /** On a screen's subscription (`device display`): the scene's rev the cue was made at. */
    rev: z.number().int().nonnegative().optional(),
  }),
  /**
   * The recognition hints changed (`RecognitionHints`): the whole list, which replaces any with a lower `revision`.
   * Device protocol 10, on a device's watch subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(10, z.object({ ...envelope, kind: z.literal("device.hints"), hints: RecognitionHintsSchema })),
  /**
   * Something the owner has to tell the person at a named device unasked: a reminder set there, now due. `say` is to
   * be heard, once, when neither the person nor the device is talking; `text` is to be read, on a device that shows
   * words. It is told what came of it with `device notice`, and until it hears `said` it sends the notice again as a
   * watch opens, under the same `noticeId`. Device protocol 12, on a device's watch subscription only, so no client
   * protocol bump.
   */
  sinceDeviceProtocol(
    12,
    z.object({
      ...envelope,
      kind: z.literal("device.notice"),
      noticeId: DeviceNoticeIdSchema,
      notice: z.literal("reminder"),
      say: z.string().min(1).max(EVENT_TEXT_BOUNDS.say),
      text: z.string().min(1).max(EVENT_TEXT_BOUNDS.text),
      lang: z.enum(SUPPORTED_LOCALES),
      /** When it was due. */
      dueAt: TimestampSchema,
      /** Said well after that: the owner or the device was away. */
      late: z.literal(true).optional(),
    }),
  ),
  /**
   * The numbers the person asked a named device to keep on its screen, all of them as they stand, the one asked for
   * last at the end; none takes them off. Sent as a watch opens when there are any, and when one changes. Device
   * protocol 12, on a device's watch subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(
    12,
    z.object({ ...envelope, kind: z.literal("device.live"), numbers: z.array(DeviceLiveNumberSchema).max(DEVICE_LIVE_MAX) }),
  ),
  /**
   * What a named device's screen shows of the home's sensors, whole and in place of any before: only the kinds that a
   * person turned on for it (`DeviceRecord.shows`), and nothing in any list where that is none. Sent as a watch opens,
   * and as it changes. Device protocol 16, on a device's watch subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(16, z.object({ ...envelope, kind: z.literal("device.home"), ...DeviceHomeSchema.shape })),
  /**
   * The page of the home that a named device's screen is to open, since somebody just asked for what is on it (`HomePageSchema`):
   * what it shows was sent before (`device.home`). Device protocol 16, on a device's watch subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(16, z.object({ ...envelope, kind: z.literal("device.page"), ...HomePageSchema.shape })),
  /**
   * The pages that a person asked a named device for, whole and in place of any before (`DevicePagesSchema`): sent once the device
   * said what is looked at (`device seen`), and as they change. Device protocol 17, on a device's watch subscription only, so no
   * client protocol bump.
   */
  sinceDeviceProtocol(
    17,
    z.object({ ...envelope, kind: z.literal("device.pages"), ...DEVICE_PAGES }).refine(pagesAgree, DEVICE_PAGES_MESSAGE),
  ),
  /** What one thing on those pages shows, and when that was so (`DeviceFillSchema`). Device protocol 17, as `device.pages`. */
  sinceDeviceProtocol(
    17,
    z.object({ ...envelope, kind: z.literal("device.fill"), fill: DeviceFillSchema.refine(fillsOne, DEVICE_FILL_MESSAGE) }),
  ),
  /**
   * A card for a named device's small screen, in place of any before (`DEVICE_CARDS`): `title` is what it is about,
   * `note` one line under that, and `say` what the device says as it comes. It stays `seconds`; `gone` takes it off
   * sooner. `ask`, `careful` and `set` are answered with `device card`, once. Device protocol 13, on a device's watch
   * subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(
    13,
    z.object({
      ...envelope,
      kind: z.literal("device.card"),
      cardId: DeviceNoticeIdSchema,
      card: z.enum(DEVICE_CARDS),
      title: z.string().min(1).max(EVENT_TEXT_BOUNDS.title).optional(),
      note: z.string().min(1).max(EVENT_TEXT_BOUNDS.note).optional(),
      say: z.string().min(1).max(EVENT_TEXT_BOUNDS.say).optional(),
      lang: z.enum(SUPPORTED_LOCALES),
      seconds: z.number().int().min(1).max(DEVICE_CARD_ASK_SECONDS).optional(),
    }),
  ),
  /**
   * The household calls the device something else, or put it elsewhere. Device protocol 14, on a named device's watch
   * subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(14, z.object({ ...envelope, kind: z.literal("device.named"), ...DeviceNamedSchema.shape })),
  /**
   * The devices that a person let this one reach, all of them each time, none too: as it begins to watch, and after a
   * change. Device protocol 15, on a named device's watch subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(
    15,
    z.object({ ...envelope, kind: z.literal("device.peers"), peers: z.array(DevicePeerSchema).max(DEVICE_PEERS_MAX).readonly() }),
  ),
  /**
   * What a chat, seldom the device's own, has it do now: say something aloud, or show it on its screen. It is answered
   * with `device accept` where it is not taken, and else with one `device result`; `device.cancel` takes back one that
   * is not over. Device protocol 15, on a named device's watch subscription only, so no client protocol bump.
   */
  sinceDeviceProtocol(15, z.object({ ...envelope, kind: z.literal("device.say"), ...deviceSay })),
  sinceDeviceProtocol(15, z.object({ ...envelope, kind: z.literal("device.show"), ...deviceShow })),
  /** Run one of the tools that its manifest, or that of its board `part`, declares: what comes of it is answered alike. */
  sinceDeviceProtocol(15, z.object({ ...envelope, kind: z.literal("device.call"), part: LinkNameSchema.optional(), ...callAsked })),
  sinceDeviceProtocol(15, z.object({ ...envelope, kind: z.literal("device.cancel"), id: CallRefSchema })),
  /**
   * The value wanted for a setting that its manifest, or that of its board `part`, declares: each one that somebody chose
   * as the device begins to watch, and each as it is chosen. `device applied` answers it. With no `value`, nothing is wanted
   * of it any more: whoever keeps the last one for a board that is away lets go of it. Device protocol 15.
   */
  sinceDeviceProtocol(
    15,
    z.object({
      ...envelope,
      kind: z.literal("device.set"),
      part: LinkNameSchema.optional(),
      ...settingAsked,
      value: settingAsked.value.optional(),
    }),
  ),
  /**
   * A screen's frames (`display.ts`), on a screen's subscription only (`device display`): the whole scene as it opens,
   * then where to attend, the speech track, a caption, a card, the marks beside the face, and what to clear, each
   * with the scene's `rev`. No other subscription carries them, so no client protocol bump.
   */
  z.object({ ...envelope, kind: z.literal("display.scene"), scene: DisplaySceneSchema }),
  z.object({ ...envelope, kind: z.literal("display.attend"), rev: z.number().int().nonnegative(), gaze: EmbodimentGazeSchema }),
  z.object({ ...envelope, kind: z.literal("display.speech"), rev: z.number().int().nonnegative(), track: SpeechTrackSchema }),
  z.object({ ...envelope, kind: z.literal("display.caption"), caption: DisplayCaptionSchema }),
  z.object({ ...envelope, kind: z.literal("display.card"), card: DisplayCardSchema }),
  z.object({ ...envelope, kind: z.literal("display.status"), status: DisplayStatusSchema }),
  z.object({ ...envelope, kind: z.literal("display.clear"), clear: DisplayClearSchema }),
  /** What the person's approved preferences ask of a screen that takes them (`DisplayPrefsSchema`). */
  z.object({ ...envelope, kind: z.literal("display.prefs"), prefs: DisplayPrefsSchema }),
  /**
   * Sent on a screen's subscription a few times to each `DISPLAY_LIVENESS_MS`, whether or not the scene changes: a
   * screen that hears nothing on it for that long knows it lost the owner, even while the connection stays open.
   */
  z.object({ ...envelope, kind: z.literal("display.beat") }),
  z.object({
    ...envelope,
    kind: z.literal("tool.started"),
    blockId: IdSchema,
    callId: IdSchema,
    toolName: z.string().min(1).max(EVENT_TEXT_BOUNDS.toolName),
    /** Safe, bounded argument preview; never a credential. */
    input: z.unknown(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("tool.completed"),
    callId: IdSchema,
    toolName: z.string().min(1).max(EVENT_TEXT_BOUNDS.toolName),
    output: z.unknown(),
    durationMs: z.number().nonnegative(),
    /** The credential shapes masked in `output`, by kind; an older reader drops it. */
    redacted: z.partialRecord(z.enum(TOOL_OUTPUT_REDACTION_KINDS), z.number().int().positive()).optional(),
    /** What of the home the result was about, for a page to show beside the answer. */
    shows: ToolShowsSchema.optional(),
  }),
  z.object({
    ...envelope,
    // A plugin's line in the task's status: the newest per plugin is shown; no text clears it.
    kind: z.literal("plugin.status"),
    pluginId: IdSchema,
    line: z.string().max(EVENT_TEXT_BOUNDS.line).optional(),
  }),
  z.object({
    ...envelope,
    // What plugins suggest the person does next, at a turn's end: sent as an ordinary prompt when picked.
    kind: z.literal("turn.suggested"),
    suggestions: z.array(z.string().min(1).max(TURN_SUGGESTION_MAX_CHARS)).min(1).max(MAX_TURN_SUGGESTIONS),
  }),
  z.object({
    ...envelope,
    // A value the plugin publishes for its canvas contribution's `mod.state` channel: the newest per key is kept.
    kind: z.literal("plugin.state"),
    pluginId: IdSchema,
    stateKey: IdSchema,
    value: z
      .unknown()
      .refine(
        (value) => JSON.stringify(value ?? null).length <= PLUGIN_STATE_MAX_CHARS,
        `a published value is at most ${PLUGIN_STATE_MAX_CHARS} characters of JSON`,
      ),
  }),
  z.object({
    ...envelope,
    kind: z.literal("plugin.notice"),
    pluginId: IdSchema,
    notice: z.string().min(1).max(EVENT_TEXT_BOUNDS.notice),
  }),
  z.object({
    ...envelope,
    kind: z.literal("tool.failed"),
    callId: IdSchema,
    toolName: z.string().min(1).max(EVENT_TEXT_BOUNDS.toolName),
    errorCode: z.string().min(1).max(EVENT_TEXT_BOUNDS.errorCode),
    message: z.string().max(EVENT_TEXT_BOUNDS.message),
    durationMs: z.number().nonnegative(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("approval.required"),
    callId: IdSchema,
    toolName: z.string().min(1).max(EVENT_TEXT_BOUNDS.toolName),
    summary: z.string().max(EVENT_TEXT_BOUNDS.summary),
    input: z.unknown(),
    /**
     * The round this request belongs to.
     *
     * The checkpointed per-turn generation counter, and the identity an
     * approval key is built from. Required at every producer rather than
     * optional: a provider may reuse one `call.id` across turns, so `callId`
     * alone does not name a round. Rounds suspended before this field existed
     * are handled from the waiting admission's durable outcome instead.
     */
    steps: z.number().int().nonnegative(),
    /** The approval row this request addresses, so a client can name it directly. */
    approvalId: ApprovalRowIdSchema,
    /** Effect classification, so a client presents the risk honestly. */
    effect: z.string().max(EVENT_TEXT_BOUNDS.effect).optional(),
    /** The policy verdict's risk. Additive: an older owner omits it. */
    risk: GateVerdictSchema.shape.risk.optional(),
    /** What the person is shown about the call. */
    display: ApprovalDisplaySchema.optional(),
    /** The scopes a decision on this call may carry; absent means `once`. */
    allowedScopes: z.array(ApprovalScopeSchema).max(3).optional(),
    /**
     * The call's rule subjects: what a `session` or `always` decision matches
     * — each escaped to an exact glob — so a card shows the rule it saves
     * rather than its display fields. Empty or absent: the rule covers any
     * call of the tool. Additive: an older owner omits it.
     */
    subjects: GateVerdictSchema.shape.subjects,
    /** The tools a `session` or `always` decision covers as one permission (`browser.*`). Additive. */
    scopeGroup: GateVerdictSchema.shape.scopeGroup,
    /**
     * Why the call is asked, and from where: the taint
     * step's reason, the context's sources and newest refs, and where the
     * call's strings appear. Additive: a client that does not know it strips
     * it, and an older owner omits it.
     */
    provenance: ApprovalProvenanceSchema.optional(),
    /** Published again by an owner that stopped answering the round: it is a person's now. Additive. */
    policyStopped: PolicyStoppedSchema.optional(),
    /**
     * On a spoken device's subscription only: the call may be approved by
     * voice (`isVoiceApprovable`). Absent there, it is approved with the
     * device's confirm button. Additive.
     */
    voiceApprovable: z.literal(true).optional(),
    /**
     * On a named device's turn: what waits comes on its watch too, as a card with its own words to say
     * (`device.card`), so a sidecar that speaks says those and not `summary`. Device protocol 13.
     */
    onCard: sinceDeviceProtocol(13, z.literal(true).optional()),
  }),
  z.object({
    ...envelope,
    kind: z.literal("approval.settled"),
    /** The round that was decided. */
    steps: z.number().int().nonnegative(),
    /** Per-call outcomes of that round, so every attached client clears its cards. */
    decisions: z
      .array(
        z.object({
          callId: IdSchema,
          approved: z.boolean(),
        }),
      )
      .max(64),
    /** Who decided — an operator identity, a schedule's policy, or `cli`. */
    decidedBy: z.string().min(1).max(EVENT_TEXT_BOUNDS.decidedBy),
  }),
  z.object({
    ...envelope,
    kind: z.literal("attempt.replaced"),
    supersededAttemptId: IdSchema,
    reason: z.string().max(EVENT_TEXT_BOUNDS.reason),
    /**
     * The superseded attempt's output is discarded, not part of the task's
     * conversation: a model call failed over mid-turn. Absent for a
     * resume, whose superseded attempt's output stands.
     */
    discarded: z.literal(true).optional(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("task.waiting"),
    /**
     * What the wait resolves on, in operator-facing prose ("a reply correlated
     * to …", "worker task … completing", "its deadline"). Free text because the
     * three shapes it describes are structurally different.
     */
    on: z.string().min(1).max(EVENT_TEXT_BOUNDS.on),
    deadlineAt: TimestampSchema,
    /**
     * The question a human is answering, when the wait is the bare-deadline
     * shape `operator.ask_user` produces. Absent for a peer or worker
     * wait, which no attached operator can answer.
     */
    question: z.string().max(EVENT_TEXT_BOUNDS.question).optional(),
    /** The question's choices, so an attached client can offer them. Additive. */
    choices: AskUserChoicesSchema.optional(),
    /**
     * The worker task the wait resolves on, for a wait on a worker (`agents.wait`): the owner resumes the task when
     * the worker answers, so a following client keeps following rather than ending here. Additive.
     */
    workerTaskId: IdSchema.optional(),
    /** The wait's id, so a client can tell this question from the next and match its `wait.settled` (protocol v4). */
    waitId: WaitIdSchema,
    /** Why the question is asked. Additive. */
    context: z.string().max(EVENT_TEXT_BOUNDS.context).optional(),
    /** A browser handoff: the person is asked to act in the page, from the live view, not to answer. Additive. */
    handoff: BrowserHandoffSchema.optional(),
    /** A connect wait: an app's account to sign in again, from Connected apps, not an answer. Additive. */
    connect: ConnectRequestSchema.optional(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("browser.controlled"),
    /**
     * A person held the task's browser and handed it back while the task did
     * not wait for it: the transcript's
     * "You controlled the browser for 1 m 12 s — done · note". A handoff the
     * task waited on says the same through `wait.settled`. Nothing typed in the
     * page is here.
     */
    sessionId: IdSchema,
    outcome: z.enum(["done", "failed", "timeout", "cancelled"]),
    controlledMs: z.number().int().nonnegative(),
    /** The person's own note, clipped (named as `wait.settled` names it, so one bound clamps both). */
    replyText: z.string().max(EVENT_TEXT_BOUNDS.replyText).optional(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("turn.steered"),
    /**
     * A message the person sent into the running turn was merged
     * before its next model call: shown in the turn, where the model read it.
     * `messageId` is the reply's own `clientMessageId`, so the front end that
     * sent it knows its message.
     */
    messageId: z.string().min(1).max(256),
    text: z.string().max(EVENT_TEXT_BOUNDS.text),
  }),
  z.object({
    ...envelope,
    kind: z.literal("wait.settled"),
    /**
     * A question (or any wait) was settled and its task resumes: published when
     * the resume is claimed, whichever path settled it — a typed reply, a
     * button, an email link, a peer agent's reply, the deadline.
     * Every attached client turns its question card
     * into a receipt.
     */
    waitId: WaitIdSchema,
    outcome: AgentWaitOutcomeSchema.shape.kind,
    /** For a question with options: the options chosen, by label. */
    answers: z.array(z.string().min(1).max(60)).max(4).optional(),
    /** The person's own words, clipped. */
    replyText: z.string().max(EVENT_TEXT_BOUNDS.replyText).optional(),
    /** Who answered — an operator identity, a peer agent's id, or `policy` for a deadline. */
    decidedBy: z.string().min(1).max(EVENT_TEXT_BOUNDS.decidedBy).optional(),
    /** The front end or channel the answer came through (`approvalChannelLabel` names it). */
    via: z.string().min(1).max(EVENT_TEXT_BOUNDS.via).optional(),
    /** A browser handoff the person ended: how, and how long they had the page. Additive. */
    handoff: BrowserHandoffSettlementSchema.optional(),
    /** A connect wait ended by the sign-in or *Not now*. Additive. */
    connect: ConnectSettlementSchema.optional(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("task.review_required"),
    /** The round the pending review belongs to (its round identity). */
    steps: z.number().int().nonnegative(),
    requests: z
      .array(
        z.object({
          artifactId: IdSchema,
          toolName: z.string().min(1).max(EVENT_TEXT_BOUNDS.toolName),
          callId: IdSchema,
        }),
      )
      .max(MAX_REVIEW_EVENT_REQUESTS),
    /** Published again by an owner that stopped answering the round: it is a person's now. Additive. */
    policyStopped: PolicyStoppedSchema.optional(),
  }),
  z.object({
    ...envelope,
    kind: z.literal("task.completed"),
    metrics: ExecutionMetricsSchema.optional(),
    finalText: z.string().max(EVENT_TEXT_BOUNDS.finalText),
    ...turnTaint,
  }),
  z.object({
    ...envelope,
    kind: z.literal("task.failed"),
    metrics: ExecutionMetricsSchema.optional(),
    errorCode: z.string().min(1).max(EVENT_TEXT_BOUNDS.errorCode),
    message: z.string().max(EVENT_TEXT_BOUNDS.message),
  }),
  // The person stopped the turn: nothing failed, and a reply goes on in the same chat.
  z.object({
    ...envelope,
    kind: z.literal("task.stopped"),
    metrics: ExecutionMetricsSchema.optional(),
    message: z.string().max(EVENT_TEXT_BOUNDS.message),
  }),
  z.object({
    ...envelope,
    kind: z.literal("resync.required"),
    reason: z.string().max(EVENT_TEXT_BOUNDS.reason),
  }),
]);
export type ClientEvent = z.infer<typeof ClientEventSchema>;

/**
 * The events an owner sends a device on `device.sock`: on a turn's subscription its speech in place of the text, the
 * events that frame the turn (an approval it is asked, a wait, a replaced attempt) and its end; on a watch the
 * camera's captures, the board's QoS and effects; on a screen's subscription its `display.*` frames and cues. The same
 * variants as `ClientEventSchema`, chosen, so a sidecar written in another language can be checked against just these
 * (`docs/schemas/`).
 */
export const DEVICE_CLIENT_EVENT_KINDS = [
  "run.started",
  "speech.chunk",
  "camera.capture",
  "device.qos",
  "device.effect",
  "device.cue",
  "device.hints",
  "device.notice",
  "device.live",
  "device.home",
  "device.page",
  "device.pages",
  "device.fill",
  "device.card",
  "device.named",
  "device.peers",
  "device.say",
  "device.show",
  "device.call",
  "device.cancel",
  "device.set",
  ...DISPLAY_EVENT_KINDS,
  "approval.required",
  "approval.settled",
  "attempt.replaced",
  "task.waiting",
  "wait.settled",
  "task.review_required",
  "task.completed",
  "task.failed",
  "task.stopped",
  "resync.required",
] as const satisfies readonly ClientEventKind[];
type DeviceClientEventKind = (typeof DEVICE_CLIENT_EVENT_KINDS)[number];
type DeviceClientEventOption = Extract<
  (typeof ClientEventSchema.options)[number],
  { readonly shape: { readonly kind: z.ZodLiteral<DeviceClientEventKind> } }
>;
const isDeviceClientEventOption = (option: (typeof ClientEventSchema.options)[number]): option is DeviceClientEventOption =>
  (DEVICE_CLIENT_EVENT_KINDS as readonly string[]).includes(option.shape.kind.value);
export const DeviceClientEventSchema = z.discriminatedUnion(
  "kind",
  ClientEventSchema.options.filter(isDeviceClientEventOption) as [DeviceClientEventOption, ...DeviceClientEventOption[]],
);
export type DeviceClientEvent = z.infer<typeof DeviceClientEventSchema>;

/**
 * A client event before the sink assigns its envelope.
 *
 * Distributing over the union keeps each variant's own fields checked — a plain
 * `Omit<ClientEvent, …>` collapses the union and loses every discriminant. Shared
 * (rather than redeclared per producer) because the CLI's foreground sink, the
 * daemon's bus and the client reducers all name the same shape.
 */
export type UnsequencedClientEvent = ClientEvent extends infer T
  ? T extends ClientEvent
    ? Omit<T, "protocolVersion" | "epoch" | "sequence" | "at"> & { readonly at?: string }
    : never
  : never;

/**
 * Bound on a free-form event payload (`input`/`output`), matching the tool-output
 * bound.
 *
 * A model-supplied tool input or output is unbounded data and the schema types it
 * as `z.unknown()`, so publishing it verbatim would break the bounded streaming
 * contract. Defined here rather than in the CLI sink because the bound belongs to
 * the event contract: the daemon's bus and the foreground sink both apply it, and
 * two copies would let one path publish what the other refuses.
 */
export const MAX_EVENT_PAYLOAD_BYTES = 8 * 1024;

/** Replace any payload larger than the bound with a bounded, marked preview. */
export function boundEventPayload(value: unknown): unknown {
  const json = JSON.stringify(value ?? null);
  if (json === undefined) return null;
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength <= MAX_EVENT_PAYLOAD_BYTES) return value ?? null;
  return {
    truncated: true,
    note: `payload exceeded ${MAX_EVENT_PAYLOAD_BYTES} bytes`,
    preview: new TextDecoder("utf-8").decode(bytes.slice(0, MAX_EVENT_PAYLOAD_BYTES)),
  };
}

/**
 * Bound an event before it enters the stream: the free-form payloads (`input`,
 * `output`) to `MAX_EVENT_PAYLOAD_BYTES`, a turn's `knownUrls` to
 * `TURN_KNOWN_URLS_LIMITS`, and every externally sourced text
 * field to its `EVENT_TEXT_BOUNDS` — an empty one that must not be empty becomes
 * `"unknown"`. The foreground sink and the daemon's bus both apply it, so
 * neither can publish what the other would refuse.
 */
export function boundEventPayloads<T extends Record<string, unknown>>(event: T): T {
  const output: Record<string, unknown> = { ...event };
  for (const key of ["input", "output"]) {
    if (key in output) output[key] = boundEventPayload(output[key]);
  }
  if (Array.isArray(output["knownUrls"])) output["knownUrls"] = boundTurnKnownUrls(output["knownUrls"]);
  for (const [key, limit] of Object.entries(EVENT_TEXT_BOUNDS)) {
    const value = output[key];
    if (typeof value !== "string") continue;
    output[key] = value === "" && NON_EMPTY_TEXT_FIELDS.has(key) ? "unknown" : clip(value, limit);
  }
  return output as T;
}

/** Fields that must never appear in a serialized client event. */
export const PRIVATE_STATE_KEYS = ["privateState", "reasoning", "providerMetadata", "rawState"] as const;

export function encodeClientEvent(event: ClientEvent): string {
  return JSON.stringify(event);
}

export function parseClientEvent(line: string): ClientEvent {
  const parsed: unknown = JSON.parse(line);
  return ClientEventSchema.parse(parsed);
}

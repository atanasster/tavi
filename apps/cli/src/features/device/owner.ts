import {
  BARGE_IN_RESUME_MAX_MS,
  IPC_NOT_PENDING,
  type ApprovalRecord,
  type DeviceDecideResult,
  type DeviceInterruptResult,
  type DevicePartialResult,
  type DeviceSettingsResult,
  type DeviceSensorResult,
  type DeviceSensorStatus,
  type DeviceSpokenResult,
  type DeviceTimingResult,
  type DeviceFrameResult,
  type DeviceWatchResult,
  DEVICE_MAX_FRAME_BYTES,
  SENSOR_EVENT_KINDS,
  SENSOR_KIND_EVENTS,
  inSensorQuietHours,
  quietHoursApplyTo,
  sensorLimitsOf,
  type SensorQuietHours,
  type SensorTurnEvent,
  type VoiceTurnTaking,
  type DevicePayload,
  type DeviceUtteranceResult,
  type TranscriptPage,
  type TranscriptRepositoryPort,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";
import { definedOnly } from "@tavi/contracts/util";

import { bargeInRefusal, isBackchannel } from "./barge-in.js";
import { deviceFillers, devicePhrasesIn } from "./fillers.js";
import type { DeviceEngineLine, DeviceTurnStages } from "./stages.js";
import { isFrameOf, type DeviceCamera } from "./camera.js";
import type { SpokenPosition, SpokenReplies } from "./heard.js";
import { sensorOperationKey, type SensorState } from "./sensors.js";
import type { SensorHub } from "@tavi/sensors";
import { answerFastIntent, matchFastIntent, recordFastIntentTurn, type FastIntent } from "./intents.js";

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

export interface DeviceCommandDependencies {
  readonly workspaceId: string;
  /** The workspace's owner: who the device speaks for. Undefined when the workspace has none. */
  readonly principalId: string | undefined;
  readonly localeOf: (workspaceId: string) => Promise<Locale>;
  /** The workspace's turn-taking settings (`voiceTurnTakingOf`). */
  readonly turnTakingOf: (workspaceId: string) => Promise<VoiceTurnTaking>;
  /** The model-call scheduler's state, when one runs (`DeviceSettingsResult.scheduler`). */
  readonly schedulerStatus?: () => NonNullable<DeviceSettingsResult["scheduler"]> | undefined;
  readonly zoneOf: (workspaceId: string) => Promise<string>;
  readonly now: () => Date;
  /** The owner's monotonic clock, in milliseconds (`performance.now()`): what sensor debounce and caps are counted on. */
  readonly monotonicMs: () => number;
  /** The workspace's sensor rules: the quiet hours in force (`sensorQuietHoursOf`), and per-kind debounce and caps. */
  readonly sensorRulesOf: (workspaceId: string) => Promise<SensorRules>;
  readonly homeOf: (workspaceId: string, principalId: string) => Promise<string | undefined>;
  readonly transcripts: Pick<TranscriptRepositoryPort, "append"> & {
    readonly page: (taskId: string, options: { readonly limit: number }) => TranscriptPage | Promise<TranscriptPage>;
  };
  /** Admits `prompt` as a turn in Home, its subscription spoken in `locale`. */
  readonly startTurn: (input: {
    readonly prompt: string;
    readonly workspaceId: string;
    readonly principalId: string;
    readonly operationKey: string;
    readonly locale: Locale;
  }) => Promise<DeviceTurnAnswer>;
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
  /** Whether Home has a turn running now. */
  readonly homeBusy: (home: string) => boolean;
  /**
   * Stops `home`'s running turn when it is the one `operationKey` admitted, and
   * no other: false when that turn is not the one running (finished, or not yet
   * started), so a person's own turn is never the one stopped.
   */
  readonly stopTurnOf: (home: string, operationKey: string) => Promise<boolean>;
  /** What the workspace asks Home when `event` happens (`sensor.on*`); undefined: nothing. */
  readonly sensorPromptOf: (workspaceId: string, event: SensorTurnEvent) => Promise<string | undefined>;
  /** What the device said of each Home reply, and where the person talked over it. */
  readonly spokenReplies: Pick<SpokenReplies, "played" | "cut">;
  /** Marks Home's saved turn that `operationKey` admitted as heard to `chars` (`TranscriptTurn.heard`), once it is saved. */
  readonly markHeard: (home: string, operationKey: string, chars: number) => Promise<void>;
  /**
   * Starts the model reading the prompt a partial transcript would make in `workspaceId`, when the workspace
   * allows it (`voice.speculativePrefill`) and one is not already running: whether it started.
   */
  readonly prefill: (workspaceId: string, text: string) => Promise<boolean>;
  /** Keeps the mute switch across a restart (`DEVICE_MUTE_FILE`); a failure is only reported. */
  readonly saveMuted?: (muted: boolean) => Promise<void>;
  /** The owner's log of spoken turns' stages (`stages.jsonl`), when it keeps one: fast intents and the device's own timings. */
  readonly logStages?: (line: DeviceTurnStages | DeviceEngineLine) => void;
  /** The device's mute switch, and when each sensor event last started a turn. */
  readonly sensors: SensorState;
  /** The owner's sensor hub (`@tavi/sensors`), loaded the first time it is asked for. */
  readonly sensorHub: () => Promise<SensorHub>;
  /** Opens this connection's camera subscription and gives it the camera (`device watch`). */
  readonly watchCamera: () => DeviceWatchResult;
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

/** A workspace's sensor rules, as the owner reads them for an observation. */
interface SensorRules {
  readonly quietHours: SensorQuietHours | undefined;
  readonly debounceMs?: Readonly<Record<string, number>>;
  readonly turnsPerHour?: Readonly<Record<string, number>>;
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
        | DeviceTimingResult
        | DeviceWatchResult
        | DeviceFrameResult;
    }
  | DeviceRefusal;

/** The operation key, and an intent turn's admission id, of an utterance: one per utterance, whatever the retries. */
const deviceOperationKey = (utteranceId: string): string => `device:${utteranceId}`;

export async function deviceCommand(deps: DeviceCommandDependencies, input: DevicePayload): Promise<DeviceAnswer> {
  const { workspaceId, principalId } = deps;
  if (principalId === undefined) {
    return { ok: false, error: { code: "NOT_CONFIGURED", message: "the workspace has no owner for the device to speak for" } };
  }
  const locale = await deps.localeOf(workspaceId);
  if (input.action === "settings") {
    if (input.capabilities !== undefined) deps.sensors.capabilities = input.capabilities.kinds;
    const scheduler = deps.schedulerStatus?.();
    return {
      ok: true,
      result: {
        language: locale,
        ...(await deps.turnTakingOf(workspaceId)),
        phrases: devicePhrasesIn(locale),
        fillers: deviceFillers(),
        resumeWithinMs: BARGE_IN_RESUME_MAX_MS,
        ...(scheduler === undefined ? {} : { scheduler }),
        sensors: await sensorStatus(deps),
      },
    };
  }
  if (input.action === "spoken") {
    const { taskId, chunkIndex, chars, done } = input;
    return { ok: true, result: { recorded: deps.spokenReplies.played(taskId, { chunkIndex, chars, done }) } };
  }
  if (input.action === "timing") {
    const { action: _action, utteranceId, ...measured } = input;
    // A report that measured nothing writes no line.
    if (Object.values(measured).some((value) => value !== undefined))
      deps.logStages?.({ at: deps.now().toISOString(), key: deviceOperationKey(utteranceId), engine: true, ...measured });
    return { ok: true, result: { recorded: deps.logStages !== undefined } };
  }
  if (input.action === "partial") {
    // Someone is speaking to the device: the world state knows it before their words are final.
    if (!deps.sensors.muted && input.text.trim() !== "") (await deps.sensorHub()).world.note({ kind: "speaking", speaking: true });
    return { ok: true, result: await partialOnDevice(deps, principalId, locale, input) };
  }
  if (input.action === "interrupt") {
    // The transcript's own language first, then the workspace's: "mm-hm" is a backchannel whichever was heard.
    const reason = bargeInRefusal(input, input.lang ?? locale) ?? (input.lang === undefined ? undefined : bargeInRefusal(input, locale));
    if (reason !== undefined) return { ok: true, result: { interrupted: false, reason } };
    const home = await deps.homeOf(workspaceId, principalId);
    // Cut before the turn is stopped, so the stopped turn is saved marked where it was cut.
    const heard = input.heard;
    if (home !== undefined)
      await cutReply(deps, home, heard?.taskId === home ? { chunkIndex: heard.chunkIndex, chars: heard.chars } : undefined);
    const stopped = home !== undefined && (await deps.stopTurn(home));
    // The person talked over the device: a barge-in when it stopped a turn, else only someone speaking. Muted, nothing.
    if (!deps.sensors.muted) (await deps.sensorHub()).world.note(stopped ? { kind: "bargeIn" } : { kind: "speaking", speaking: true });
    // A barge-in that stops the turn stops its motion too: a move already running would otherwise finish.
    if (stopped) deps.stopMotion();
    return { ok: true, result: stopped ? { interrupted: true } : { interrupted: false, reason: "idle" } };
  }
  if (input.action === "decide") return await decideOnDevice(deps, principalId, input);
  if (input.action === "sensor") return await sensorOnDevice(deps, principalId, locale, input);
  if (input.action === "watch") return { ok: true, result: deps.watchCamera() };
  if (input.action === "frame") return frameFromDevice(deps.camera, input);
  // The microphone is off: whatever reached the owner is not heard, not even "stop".
  if (deps.sensors.muted) return { ok: true, result: { kind: "muted" } };
  const operationKey = deviceOperationKey(input.utteranceId);
  // The person spoke to Tavi, and has finished speaking.
  (await deps.sensorHub()).world.note({ kind: "spoke" });
  // Heard in a language of its own: intents matched in it first, and answered in the language they matched in.
  const heardIn = input.lang ?? locale;
  // No word in it ("…", "?"): nothing to ask Home, and nothing saved. The device says it did not catch that.
  if (!/[\p{L}\p{N}]/u.test(input.text))
    return {
      ok: true,
      result: { kind: "intent", intent: "didNotCatch", text: devicePhrasesIn(heardIn).didNotCatch, lang: heardIn, effects: [] },
    };
  const matched = matchedIntent(input.text, heardIn, locale);
  if (matched === undefined) {
    await yieldSensorTurn(deps);
    let answer = await deps.startTurn({ prompt: input.text, workspaceId, principalId, operationKey, locale: heardIn });
    // A retry after a dropped connection: Home refuses the key again, and the turn it already holds is followed.
    if (!answer.ok && answer.error.code === "CONFLICT") {
      const home = await deps.homeOf(workspaceId, principalId);
      answer = (home === undefined ? undefined : await deps.followTurn({ home, operationKey, locale: heardIn })) ?? answer;
    }
    return turnAnswer(answer);
  }
  const { intent } = matched;
  const asked = deps.now();
  const home = await deps.homeOf(workspaceId, principalId);
  // "Stop" stops the motors first, then ends the turn the device is saying: the sidecar flushes its speech.
  if (intent.kind === "stop") {
    deps.stopMotion();
    if (home !== undefined) {
      await cutReply(deps, home, undefined);
      await deps.stopTurn(home);
    }
  }
  const now = deps.now();
  const answer = answerFastIntent(intent, {
    locale: matched.locale,
    now,
    timeZone: await deps.zoneOf(workspaceId),
    ...(intent.kind === "repeat" && home !== undefined ? definedReply(await lastReply(deps, home)) : {}),
  });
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
  return { ok: true, result: { kind: "intent", intent: intent.kind, text: answer.text, lang: matched.locale, effects: answer.effects } };
}

/** What `tavi device status` shows of the sensors: each source's counts, the quiet hours in force, the sidecar's kinds. */
async function sensorStatus(deps: DeviceCommandDependencies): Promise<DeviceSensorStatus> {
  const { quietHours } = await deps.sensorRulesOf(deps.workspaceId);
  const capabilities = deps.sensors.capabilities;
  return {
    sources: (await deps.sensorHub()).ingress.sources(),
    ...(quietHours === undefined ? {} : { quietHours }),
    ...(capabilities === undefined ? {} : { capabilities }),
  };
}

/** A fast intent in `first`, else in `then`, and the language it matched in. */
function matchedIntent(text: string, first: Locale, then: Locale): { readonly intent: FastIntent; readonly locale: Locale } | undefined {
  for (const locale of first === then ? [first] : [first, then]) {
    const intent = matchFastIntent(text, locale);
    if (intent !== undefined) return { intent, locale };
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
  const home = await deps.homeOf(deps.workspaceId, principalId);
  if (home !== undefined && deps.homeBusy(home)) return { backchannel, prefilling: false };
  return { backchannel, prefilling: await deps.prefill(deps.workspaceId, text) };
}

/**
 * A sensor observation: one of a kind the owner does not know is counted and
 * dropped (`unknown-kind`); the mute switch is noted, and so is a kind that only
 * informs; a turn kind (arrived, left, waved) starts the turn the workspace's
 * rule for it asks for, in Home, unless the device is muted, Home is busy (a
 * sensor never talks over a person), or it is too soon or too often
 * (`SensorState`). A retried event follows the turn it started.
 */
async function sensorOnDevice(
  deps: DeviceCommandDependencies,
  principalId: string,
  locale: Locale,
  input: Extract<DevicePayload, { action: "sensor" }>,
): Promise<DeviceAnswer> {
  const { workspaceId, sensors } = deps;
  const { ingress, world } = await deps.sensorHub();
  const source = input.source === undefined ? "device" : `device:${input.source}`;
  const ignored = (reason: Extract<DeviceSensorResult, { kind: "ignored" }>["reason"]): DeviceAnswer => ({
    ok: true,
    result: { kind: "ignored", reason },
  });
  const nowMs = deps.monotonicMs();
  const kind = input.event === undefined ? (input.kind ?? "") : SENSOR_EVENT_KINDS[input.event];
  // Counted, limited (never the mute switch or an alarm), checked against the registry and stamped on arrival.
  const accepted = ingress.accept(
    {
      eventId: input.eventId,
      source,
      kind,
      trust: "device",
      ...definedOnly({ ageMs: input.ageMs, confidence: input.confidence, ttlMs: input.ttlMs, data: input.data }),
    },
    deps.now().toISOString(),
  );
  if (!accepted.ok) return ignored(accepted.reason);
  world.observe(accepted.observation);
  if (kind === "mute.on" || kind === "mute.off") {
    sensors.muted = kind === "mute.on";
    await deps.saveMuted?.(sensors.muted);
    return { ok: true, result: { kind: "noted", muted: sensors.muted } };
  }
  // A kind that only informs (a direction, a reading) starts nothing.
  const event: SensorTurnEvent | undefined = Object.hasOwn(SENSOR_KIND_EVENTS, kind)
    ? SENSOR_KIND_EVENTS[kind as keyof typeof SENSOR_KIND_EVENTS]
    : undefined;
  if (event === undefined) return { ok: true, result: { kind: "noted", muted: sensors.muted } };
  // A retry follows the turn the event started, whatever changed since.
  const operationKey = sensorOperationKey(input.eventId);
  const home = await deps.homeOf(workspaceId, principalId);
  const followed = home === undefined ? undefined : await deps.followTurn({ home, operationKey, locale });
  if (followed !== undefined) return turnAnswer(followed);
  if (sensors.muted) return ignored("muted");
  const instruction = await deps.sensorPromptOf(workspaceId, event);
  if (instruction === undefined) return ignored("no-rule");
  const rules = await deps.sensorRulesOf(workspaceId);
  // Quiet hours are read on the workspace's wall clock: only a safety kind passes them.
  if (quietHoursApplyTo(kind) && inSensorQuietHours(rules.quietHours, deps.now(), await deps.zoneOf(workspaceId))) {
    ingress.count(source, "quiet");
    return ignored("quiet-hours");
  }
  if (home !== undefined && deps.homeBusy(home)) return ignored("busy");
  const refusal = sensors.refusal(kind, nowMs, sensorLimitsOf(kind, rules.debounceMs, rules.turnsPerHour));
  if (refusal !== undefined) {
    ingress.count(source, refusal === "debounced" ? "debounced" : "rateLimited");
    return ignored(refusal);
  }
  const prompt = `${coreIn(locale)(`sensor.${event}`)} ${instruction}`;
  const answer = await deps.startTurn({ prompt, workspaceId, principalId, operationKey, locale });
  // Counted once it started: a turn Home refused leaves the next event free to try.
  if (answer.ok) {
    sensors.started(kind, nowMs);
    ingress.count(source, "started");
    sensors.lastTurn = { home: answer.result.taskId, operationKey };
  }
  return turnAnswer(answer);
}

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
  if (data.length === 0 || data.length > DEVICE_MAX_FRAME_BYTES || !isFrameOf(input.mediaType, data))
    return {
      ok: false,
      error: { code: "INVALID_INPUT", message: `a frame is a ${input.mediaType} of at most ${String(DEVICE_MAX_FRAME_BYTES)} bytes` },
    };
  return { ok: true, result: { accepted: camera.deliver(input.captureId, { mediaType: input.mediaType, data }) } };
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
      error: { code: "NOT_AUTHORIZED", message: `this ${row.toolId} call is approved with the device's confirm button, not by voice` },
    };
  }
  const decided = await deps.decide({ home, row, approved: input.approved, decidedBy: `device:${input.by}` });
  return decided.ok ? { ok: true, result: { decided: true, approved: input.approved } } : decided;
}

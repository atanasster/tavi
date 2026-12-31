import { randomBytes } from "node:crypto";

import {
  CLIENT_PROTOCOL_VERSION,
  ClientEventSchema,
  DEFAULT_CAMERA_ID,
  DEVICE_FILLER_NAMES,
  type DevicePayload,
  DevicePayloadSchema,
  type DeviceInputResult,
  type DeviceSettingsResult,
  type DisplayInput,
  GENERIC_FILLER_NAMES,
  BARGE_IN_RESUME_MAX_MS,
  DISPLAY_HOLD_MS,
  isSensorKind,
  SENSOR_KINDS,
  sensorDataProblem,
  DEVICE_PROTOCOL_MIN_VERSION,
  type RecognitionHint,
  newerDeviceFieldMessage,
  newerDeviceFieldOf,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import { loadCoreLocales } from "@tavi/contracts/locales/core-server";
import type { IpcConnection } from "@tavi/runtime";

import { openDeviceEndpoint, type DeviceEndpoint } from "../../server/device-endpoint.js";
import { touchesCards } from "./display-check.js";
import { createDisplayInputGate } from "./display-input.js";
import { type DisplaySceneState, initialDisplayScene, reduceDisplayScene, sceneOf } from "./display-scene.js";
import { deviceFillers, devicePhrasesIn } from "./fillers.js";
import { checkLines, type LineCheck } from "./line-check.js";

/**
 * `tavi device check-sidecar`: a sidecar's conformance, from the owner's side of `device.sock`. The two other checks
 * play the owner on a board's line; a sidecar is the owner's client, so this one opens a device endpoint in the folder
 * as the owner does (`openDeviceEndpoint`: the socket, a fresh cookie and the discovery file, with their modes), and
 * answers it from a script in place of an owner: no data directory, no model.
 *
 * The script: the sidecar's settings and watch are answered, and the watch is sent the board's load at `conserve`,
 * then `minimal`, a cue and a released notice, and a capture when it holds a camera. Its first `wake` is refused, to
 * see the line is kept. Its first utterance is a turn of a filler and three chunks; once that turn is said, the
 * endpoint closes and opens again with a new cookie, as an owner restarting does, and the sidecar must come back with
 * `settings`. Its next utterance is a turn that asks an approval. A screen that attaches is sent a scene with a card to
 * hold, and what it sends back passes the owner's own input gate (`createDisplayInputGate`): its arming and its hold.
 * What needs a person (the wake word, talking over the reply, the mute switch, an approval's button, the screen's
 * card) is asked for (`say`, with
 * the ask), or, `unattended`, judged only if the sidecar does it of itself, else skipped: a recording fed to the
 * sidecar by its own test input, as `tavi device simulate` is fed WAVs.
 */

const SIDECAR_CHECKS = [
  "handshake",
  "settings",
  "refused",
  "wake",
  "partial",
  "speech",
  "filler",
  "interrupt",
  "muted",
  "timing",
  "qos",
  "sensor",
  "source",
  "hints",
  "camera",
  "cue",
  "reconnect",
  "decide",
  "screen",
  "report",
] as const;
export type SidecarCheckName = (typeof SIDECAR_CHECKS)[number];
type SidecarCheck = LineCheck<SidecarCheckName>;

/** What the check asks the person at the device to do. */
type SidecarCheckAsk = "wake" | "interrupt" | "again" | "decide" | "muted" | "screen";

/** How long the screen's card stays dimmed: long enough that a screen which skips its arming is caught. */
const SCREEN_ARM_MS = 1_000;
/** A report sent before the sidecar could have read `minimal` is not held against it. */
const QOS_GRACE_MS = 250;
/**
 * How often a sidecar should send the kinds that come as a stream, at most, a second: a ranger as fast as a
 * controller's telemetry (`MOTION_TELEMETRY_PER_SECOND`), a radar's targets less. Faster is advice, not a failure:
 * the owner's ingress limits a flood on its own.
 */
const SENSOR_RATE_ADVICE: Readonly<Record<string, number>> = { "range.distance": 5, "presence.targets": 2 };

/** The kinds a sidecar sent faster than `SENSOR_RATE_ADVICE`, with the most it sent in any one second. */
export function sensorRatesOver(reports: readonly { readonly kind: string; readonly atMs: number }[]): string[] {
  const over: string[] = [];
  for (const [kind, most] of Object.entries(SENSOR_RATE_ADVICE)) {
    const times = reports.filter((one) => one.kind === kind).map((one) => one.atMs);
    let peak = 0;
    for (let first = 0, last = 0; last < times.length; last += 1) {
      while ((times[last] as number) - (times[first] as number) >= 1_000) first += 1;
      peak = Math.max(peak, last - first + 1);
    }
    if (peak > most) over.push(`${kind} ${String(peak)} in a second (at most ${String(most)} advised)`);
  }
  return over;
}

/** What a sidecar stops sending under load: sound events at `conserve`, the detector's (the visual kinds) at `minimal`. */
const droppedUnderLoad = (kind: string): boolean => kind === "audio.event" || (isSensorKind(kind) && SENSOR_KINDS[kind].class === "visual");

/** A screen's touch, and what the owner's input gate answered. */
interface ScreenTouch {
  readonly input: DisplayInput;
  readonly result: DeviceInputResult;
}

export interface SidecarReport {
  readonly directory: string;
  readonly checks: readonly SidecarCheck[];
  /** Every check passed or was skipped. */
  readonly ok: boolean;
}

interface SidecarCheckOptions {
  /** The device folder: the sidecar reads the discovery file and the cookie there. */
  readonly directory: string;
  /** How long one step the sidecar or the person takes is waited for. */
  readonly withinMs?: number;
  /** Nobody is at the device: what needs a person is skipped unless the sidecar does it of itself. */
  readonly unattended?: boolean;
  /** Said as the check runs: what it is doing, and what it asks the person to do. */
  readonly say?: (line: string, ask?: SidecarCheckAsk) => void;
}

const DEFAULT_WITHIN_MS = 30_000;
/** How long the check waits, once a turn is done, for what a sidecar reports of it (`spoken`, `timing`). */
const SETTLE_MS = 1_500;
/** How long the check lets its last answer go out before it closes the connection under the sidecar. */
const ANSWER_FLUSH_MS = 100;
/** The edge a capture asks for. */
const CAPTURE_EDGE = 640;
/** The words of the check's two turns: three chunks each. */
const REPLY = ["This is the check's reply.", "It comes in three parts.", "This is the last one."] as const;
const CHECK_TOOL = "house.door";

/** One request the sidecar sent, as it came. */
interface Heard {
  readonly atMs: number;
  /** The owner the endpoint stood for: 1 before the check closed it, 2 after. */
  readonly generation: 1 | 2;
  readonly connection: number;
  readonly command: string;
  readonly payload: unknown;
  /** The payload as a device's, when it is one. */
  readonly parsed?: DevicePayload;
  /** The check refused it on purpose. */
  readonly refused?: true;
  /** The device protocol version its connection agreed. */
  readonly version: number;
  /** A field a later device protocol added than its connection agreed: refused, as the owner refuses it. */
  readonly newer?: { readonly field: string; readonly message: string };
}

/** A turn the check gave the sidecar. */
interface CheckTurn {
  readonly taskId: string;
  readonly utteranceId: string;
  readonly generation: 1 | 2;
  readonly approvalId?: string;
}

/** Waits for a condition the handler makes true, or `withinMs`. */
class Signal {
  private readonly waiters = new Set<() => void>();
  notify(): void {
    for (const wake of [...this.waiters]) wake();
  }
  async until(test: () => boolean, withinMs: number): Promise<boolean> {
    const deadline = performance.now() + withinMs;
    while (!test()) {
      const left = deadline - performance.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, left);
        this.waiters.add(wake);
      });
    }
    return true;
  }
}

/** The settings the check answers with: every phrase and filler, as an owner sends them, in English. */
async function checkSettings(): Promise<DeviceSettingsResult> {
  await loadCoreLocales(SUPPORTED_LOCALES);
  return {
    language: "en",
    followUpMs: 6_000,
    endpointMs: 700,
    questionEndpointMs: 1_200,
    phrases: devicePhrasesIn("en"),
    fillers: deviceFillers(),
    resumeWithinMs: BARGE_IN_RESUME_MAX_MS,
    hints: { revision: 1, phrases: [...CHECK_HINTS] },
  };
}

/** The hints the check sends: a made-up name a recogniser would not know, and how it is misheard. */
const CHECK_HINTS: readonly RecognitionHint[] = [{ phrase: "Zlatoslava", soundsLike: ["Slatoslava"] }];
/** What the `device.hints` event adds, at device protocol 10. */
const LATER_HINTS: readonly RecognitionHint[] = [{ phrase: "Velichka" }];

export async function checkSidecar(options: SidecarCheckOptions): Promise<SidecarReport> {
  const withinMs = options.withinMs ?? DEFAULT_WITHIN_MS;
  const unattended = options.unattended === true;
  const say = options.say ?? (() => {});
  const settings = await checkSettings();
  const run = randomBytes(4).toString("hex");
  const signal = new Signal();
  const heard: Heard[] = [];
  const turns: CheckTurn[] = [];
  /** What the endpoint refused before a request: a frame it could not read, a wrong version, a wrong cookie. */
  const refusals: string[] = [];
  /** Each connection's number, and when it closed. */
  const numbers = new WeakMap<IpcConnection, number>();
  const closedAt = new Map<number, number>();
  /** Events the check sent, by kind: what the sidecar was given before it answered. */
  const sent = {
    watch: 0,
    qos: new Map<number, number>(),
    normal: new Map<number, number>(),
    cue: new Map<number, number>(),
    hints: new Map<number, number>(),
  };
  let connections = 0;
  let generation: 1 | 2 = 1;
  let sequence = 0;
  let wakes = 0;
  let captureId: string | undefined;
  /** The screen's scene: one card to hold, an approval the check asks only of the screen. */
  const screenApproval = `check-${run}-screen-approval`;
  let screenScene: DisplaySceneState = initialDisplayScene(`check-${run}`);
  const screenTouches: ScreenTouch[] = [];
  /** Whether the screen attached can touch a card: one that cannot is sent no card, and its touch is not judged. */
  let screenTouchable = false;
  const gate = createDisplayInputGate();

  const envelope = () => ({
    protocolVersion: CLIENT_PROTOCOL_VERSION,
    epoch: `check-${run}`,
    sequence: (sequence += 1),
    runId: `check-${run}`,
    attemptId: `check-${run}`,
    at: new Date().toISOString(),
  });
  /** Sends an event, checked first: one a client cannot read would close its connection. */
  const push = (connection: IpcConnection, subscriptionId: string, event: Record<string, unknown>) =>
    connection.sendEvent(subscriptionId, ClientEventSchema.parse({ ...envelope(), ...event }));
  const subscribe = (connection: IpcConnection, requestId: string, name: string): string => {
    const subscriptionId = `check-${run}-${name}-${String((sequence += 1))}`;
    connection.createSubscription({ subscriptionId, requestId, onDropped: () => {} });
    return subscriptionId;
  };
  const numberOf = (connection: IpcConnection): number => {
    let number = numbers.get(connection);
    if (number === undefined) {
      number = connections += 1;
      numbers.set(connection, number);
      const closing = number;
      connection.onClose(() => {
        closedAt.set(closing, performance.now());
        signal.notify();
      });
    }
    return number;
  };

  /** A turn of a filler, three chunks and, in the second owner's, an approval it waits on before it ends. */
  const startTurn = (connection: IpcConnection, requestId: string, utteranceId: string) => {
    const subscriptionId = subscribe(connection, requestId, "turn");
    const turn: CheckTurn = {
      taskId: `check-${run}-task-${String(turns.length + 1)}`,
      utteranceId,
      generation,
      ...(generation === 2 ? { approvalId: `check-${run}-approval` } : {}),
    };
    turns.push(turn);
    const filler = GENERIC_FILLER_NAMES[0] ?? DEVICE_FILLER_NAMES[0];
    const blockId = `check-${run}-block-${String(turns.length)}`;
    setImmediate(() => {
      push(connection, subscriptionId, { kind: "run.started", threadId: `check-${run}`, workspaceId: `check-${run}` });
      push(connection, subscriptionId, {
        kind: "speech.chunk",
        blockId,
        text: settings.fillers.en[filler],
        chunkIndex: 0,
        lang: "en",
        filler,
      });
      REPLY.forEach((text, chunkIndex) =>
        push(connection, subscriptionId, { kind: "speech.chunk", blockId, text, chunkIndex, lang: "en" }),
      );
      if (turn.approvalId === undefined) {
        push(connection, subscriptionId, { kind: "task.completed", finalText: REPLY.join(" ") });
      } else {
        push(connection, subscriptionId, {
          kind: "approval.required",
          callId: `check-${run}-call`,
          toolName: CHECK_TOOL,
          summary: "Open the front door (the check asks; nothing opens)",
          input: {},
          steps: 1,
          approvalId: turn.approvalId,
        });
        pendingApproval = { connection, subscriptionId, turn };
      }
      signal.notify();
    });
    return { kind: "turn", taskId: turn.taskId, subscriptionId, created: true, replay: false };
  };
  let pendingApproval: { connection: IpcConnection; subscriptionId: string; turn: CheckTurn } | undefined;
  /** The second turn's approval was answered by its id. */
  let approvalAnswered = false;

  const answer = async (payload: DevicePayload, connection: IpcConnection, requestId: string, number: number): Promise<unknown> => {
    switch (payload.action) {
      case "settings":
        return settings;
      case "watch": {
        const subscriptionId = subscribe(connection, requestId, "watch");
        sent.watch += 1;
        const camera = payload.camera !== false;
        setImmediate(() => {
          push(connection, subscriptionId, { kind: "device.qos", level: "conserve", reasons: ["throttled"] });
          push(connection, subscriptionId, { kind: "device.qos", level: "minimal", reasons: ["throttled", "memory"] });
          if (!sent.qos.has(number)) sent.qos.set(number, performance.now());
          push(connection, subscriptionId, {
            kind: "device.cue",
            cue: { lifecycle: "idle", affect: { expression: "neutral" } },
            expressive: true,
          });
          push(connection, subscriptionId, { kind: "device.effect", text: "The check released a held notice.", lang: "en", effects: [] });
          if (!sent.cue.has(number)) sent.cue.set(number, performance.now());
          // At device protocol 10, the hints change: a sidecar that takes them must read the event and keep the line.
          if ((connection.protocolVersion() ?? DEVICE_PROTOCOL_MIN_VERSION) >= 10) {
            push(connection, subscriptionId, { kind: "device.hints", hints: { revision: 2, phrases: [...CHECK_HINTS, ...LATER_HINTS] } });
            if (!sent.hints.has(number)) sent.hints.set(number, performance.now());
          }
          if (camera && captureId === undefined) {
            captureId = `check-${run}-capture`;
            push(connection, subscriptionId, {
              kind: "camera.capture",
              captureId,
              maxEdge: CAPTURE_EDGE,
              cameraId: payload.cameras?.[0]?.id ?? DEFAULT_CAMERA_ID,
            });
          }
          signal.notify();
        });
        // Back to normal once the sidecar has had time to ease off: what it reports between the two is judged.
        setTimeout(() => {
          if (closedAt.has(number)) return;
          push(connection, subscriptionId, { kind: "device.qos", level: "normal", reasons: [] });
          if (!sent.normal.has(number)) sent.normal.set(number, performance.now());
          signal.notify();
        }, SETTLE_MS).unref();
        return { subscriptionId };
      }
      case "wake":
        return { listening: true };
      case "partial":
        return { backchannel: false, prefilling: false };
      case "utterance":
        return startTurn(connection, requestId, payload.utteranceId);
      case "interrupt":
        return { interrupted: true };
      case "spoken":
      case "timing":
        return { recorded: true };
      case "brief":
      case "chart":
        return {};
      case "notice":
      case "card":
      case "accept":
      case "progress":
      case "result":
      case "catalog":
      case "faults":
      case "applied":
        return { recorded: false };
      case "switch":
      case "seen":
      case "arrange":
        return { taken: false };
      case "decide": {
        const waiting = pendingApproval;
        if (waiting !== undefined && waiting.turn.approvalId === payload.approvalId) {
          pendingApproval = undefined;
          approvalAnswered = true;
          setImmediate(() => {
            push(waiting.connection, waiting.subscriptionId, {
              kind: "task.completed",
              finalText: REPLY.join(" "),
            });
            signal.notify();
          });
        }
        return { decided: true, approved: payload.approved };
      }
      case "display": {
        const subscriptionId = subscribe(connection, requestId, "display");
        screenTouchable = touchesCards(payload.capabilities);
        setImmediate(() => {
          const atMs = performance.now();
          const empty = initialDisplayScene(`check-${run}`);
          screenScene = !screenTouchable
            ? empty
            : reduceDisplayScene(empty, {
                kind: "card",
                atMs,
                approvalId: screenApproval,
                card: {
                  cardId: `check-${run}-screen`,
                  slot: "approval",
                  kind: "approval",
                  title: "Hold to accept (the check asks; nothing happens)",
                  confirm: "hold",
                  armMs: SCREEN_ARM_MS,
                  ttlMs: 120_000,
                  tainted: false,
                },
              }).state;
          push(connection, subscriptionId, { kind: "display.scene", scene: sceneOf(screenScene, atMs) });
          signal.notify();
        });
        return { subscriptionId };
      }
      case "input": {
        // The owner's own gate judges it: the card still shown, past its arming, held as long as it asks.
        const result = await gate({ id: `check-${run}-screen`, trust: "local" }, payload.input, {
          scene: () => screenScene,
          now: () => performance.now(),
          asked: (approvalId) => approvalId === screenApproval,
          decide: async () => await Promise.resolve(true),
          stop: async () => {},
          wake: () => true,
        });
        screenTouches.push({ input: payload.input, result });
        signal.notify();
        return result;
      }
      case "frame":
      case "codes":
        return { accepted: payload.captureId === captureId };
      case "sensor":
        return { kind: "noted", muted: payload.event === "mute.on" };
      case "report":
        return { kind: "noted", muted: false };
      // Never asked for here: these settings name no device.
      case "manifest":
        return { state: "pending" };
      // The device endpoint refuses these before they reach here: a sidecar may not force the board's load or step the clock.
      case "simulate":
      case "clock":
        return undefined;
    }
  };

  let endpoint: DeviceEndpoint | undefined;
  /** When the check itself closed the endpoint: a connection that closed then was not dropped by the sidecar. */
  const checkClosedAt: number[] = [];
  let restarting: Promise<void> | undefined;
  /** The owner restarts: the connection closes, a new cookie is minted, and the endpoint opens again. Once. */
  const restart = async (): Promise<void> => {
    restarting ??= (async () => {
      say("the check closes the connection, as an owner restarting does: the sidecar should come back");
      checkClosedAt.push(performance.now());
      await endpoint?.server.close();
      endpoint?.clear();
      generation = 2;
      endpoint = await open();
    })();
    await restarting;
  };
  /** The first turn was said and timed: the next turn the first owner is asked for waits for its restart. */
  const firstTurnDone = (): boolean => {
    const first = turns[0];
    return first !== undefined && heard.some((one) => one.parsed?.action === "timing" && one.parsed.utteranceId === first.utteranceId);
  };
  const open = async (): Promise<DeviceEndpoint> => {
    /** Refusals before the endpoint is open are its own: on Windows, setting the pipe's access opens it as a client does. */
    let opened = false;
    const made = await openDeviceEndpoint({
      directory: options.directory,
      // The check holds no data directory: the device folder stands for one, and the proof is the check's own.
      dataDirectory: options.directory,
      ownership: { dataDirectory: options.directory, sessionId: `check-${run}`, released: false },
      sessionId: `check-${run}-${String(generation)}`,
      startedAt: new Date().toISOString(),
      onDiagnostic: (message, fields) => {
        if (!opened || !message.startsWith("refusing")) return;
        refusals.push(typeof fields?.["reason"] === "string" ? `${message}: ${fields["reason"]}` : message);
        signal.notify();
      },
      onRequest: async ({ command, payload, requestId, connection }) => {
        const number = numberOf(connection);
        const parsed = command === "device" ? DevicePayloadSchema.safeParse(payload) : undefined;
        const device = parsed?.success === true ? parsed.data : undefined;
        const heardGeneration = generation;
        // A turn begun on the first owner once its first turn is done is never answered: the owner restarts under it,
        // and the sidecar asks again once it is back.
        const held =
          heardGeneration === 1 &&
          firstTurnDone() &&
          (device?.action === "wake" || device?.action === "partial" || device?.action === "utterance");
        const version = connection.protocolVersion() ?? DEVICE_PROTOCOL_MIN_VERSION;
        const newer = device === undefined ? undefined : newerDeviceFieldOf(device, version);
        // The first wake answered is refused, to see that the sidecar keeps the line.
        const refuse = !held && newer === undefined && device?.action === "wake" && (wakes += 1) === 1;
        heard.push({
          atMs: performance.now(),
          generation: heardGeneration,
          connection: number,
          command,
          payload,
          ...(device === undefined ? {} : { parsed: device }),
          ...(refuse ? { refused: true as const } : {}),
          version,
          ...(newer === undefined ? {} : { newer: { field: newer.field, message: newerDeviceFieldMessage(newer, version) } }),
        });
        signal.notify();
        if (held) {
          await restart();
          return { ok: false, error: { code: "UNAVAILABLE", message: "the owner restarted" } };
        }
        if (command === "unsubscribe") return { ok: true, result: {} };
        if (device === undefined)
          return { ok: false, error: { code: "INVALID_INPUT", message: "not a device payload: the check takes what an owner takes" } };
        if (newer !== undefined) return { ok: false, error: { code: "INVALID_INPUT", message: newerDeviceFieldMessage(newer, version) } };
        if (refuse)
          return {
            ok: false,
            error: { code: "UNAVAILABLE", message: "the check refuses this wake: a sidecar keeps the line and goes on" },
          };
        return { ok: true, result: await answer(device, connection, requestId, number) };
      },
    });
    opened = true;
    return made;
  };

  try {
    endpoint = await open();
    say(`a device endpoint for the check is open in ${options.directory}: start the sidecar`);
    const of = (action: DevicePayload["action"], from = 0) => heard.slice(from).filter((one) => one.parsed?.action === action);
    // The first owner: the handshake, settings, the watch, and a turn.
    await signal.until(() => heard.length > 0, withinMs);
    if (heard.length > 0) {
      await signal.until(() => sent.watch > 0, withinMs);
      if (!unattended) say("say the wake word, then a sentence", "wake");
      await signal.until(() => turns.length > 0, unattended ? withinMs : withinMs * 2);
      const first = turns[0];
      if (first !== undefined) {
        if (!unattended) say("talk over the device while it answers", "interrupt");
        // Said: each chunk's report, or the turn stopped; then a moment for its timing.
        await signal.until(
          () =>
            of("interrupt").length > 0 ||
            heard.some((one) => one.parsed?.action === "spoken" && one.parsed.chunkIndex === REPLY.length - 1 && one.parsed.done),
          withinMs,
        );
        await signal.until(
          () => heard.some((one) => one.parsed?.action === "timing" && one.parsed.utteranceId === first.utteranceId),
          SETTLE_MS,
        );
      }
      const before = heard.length;
      // The answer to what the sidecar sent last goes out before the connection closes.
      await signal.until(() => false, ANSWER_FLUSH_MS);
      await restart();
      await signal.until(() => heard.slice(before).some((one) => one.generation === 2), withinMs);
      if (heard.slice(before).length > 0) {
        if (!unattended) say("say the wake word and another sentence; then answer the approval on the device", "again");
        await signal.until(() => turns.some((turn) => turn.generation === 2), withinMs);
        if (turns.some((turn) => turn.generation === 2)) {
          if (!unattended) say("answer the approval with the device's button", "decide");
          // The approval is pushed a moment after its turn is counted, so that none is pending does not say it was answered.
          await signal.until(() => approvalAnswered, withinMs);
          await signal.until(() => false, SETTLE_MS);
        }
        // A screen's card: held by the person, or, unattended, by the screen's own test input.
        if (screenTouchable && heard.some((one) => one.parsed?.action === "display")) {
          if (!unattended) say("press and hold the card on the screen until it takes", "screen");
          await signal.until(
            () => screenTouches.some((touch) => touch.result.accepted),
            unattended ? Math.min(withinMs, SCREEN_ARM_MS + DISPLAY_HOLD_MS + SETTLE_MS) : withinMs,
          );
        }
        if (!unattended) {
          say("turn the mute switch on, then say a sentence", "muted");
          await signal.until(() => heard.some((one) => one.parsed?.action === "sensor" && one.parsed.event === "mute.on"), withinMs);
          await signal.until(() => false, Math.min(withinMs, 5_000));
        }
      }
    }
  } finally {
    checkClosedAt.push(performance.now());
    await endpoint?.server.close();
    endpoint?.clear();
  }

  const checks = judge({ heard, turns, closedAt, checkClosedAt, sent, captureId, unattended, refusals, screenTouches, screenTouchable });
  return { directory: options.directory, checks, ok: checks.every((check) => check.result !== "fail") };
}

interface Judged {
  readonly heard: readonly Heard[];
  readonly turns: readonly CheckTurn[];
  readonly closedAt: ReadonlyMap<number, number>;
  readonly checkClosedAt: readonly number[];
  /** When each connection that watched was sent the board's load, and a cue and a notice. */
  readonly sent: {
    readonly qos: ReadonlyMap<number, number>;
    /** When the same connection was told `normal` again: the end of the time it was under load. */
    readonly normal: ReadonlyMap<number, number>;
    readonly cue: ReadonlyMap<number, number>;
    /** When each connection at device protocol 10 was sent `device.hints`. */
    readonly hints: ReadonlyMap<number, number>;
  };
  readonly captureId: string | undefined;
  readonly unattended: boolean;
  readonly refusals: readonly string[];
  /** What a screen sent back, each with the owner's gate's answer. */
  readonly screenTouches: readonly ScreenTouch[];
  /** Whether the screen could touch a card, and so was sent one. */
  readonly screenTouchable: boolean;
}

const pass = (name: SidecarCheckName, detail: string): SidecarCheck => ({ name, result: "pass", detail });
const fail = (name: SidecarCheckName, detail: string): SidecarCheck => ({ name, result: "fail", detail });
const skip = (name: SidecarCheckName, detail: string): SidecarCheck => ({ name, result: "skipped", detail });

/** Whether `connection` sent anything after `atMs`. */
const sentAfter = (judged: Judged, connection: number, atMs: number): boolean =>
  judged.heard.some((one) => one.connection === connection && one.atMs > atMs);

/** Whether the sidecar closed `connection` itself, after `atMs` and before the check next closed the endpoint. */
const droppedAfter = (judged: Judged, connection: number, atMs: number): boolean => {
  const closed = judged.closedAt.get(connection);
  const checkClosed = judged.checkClosedAt.find((at) => at >= atMs) ?? Number.POSITIVE_INFINITY;
  return closed !== undefined && closed >= atMs && closed < checkClosed;
};

/** Whether the sidecar kept `connection` after `atMs`: it sent more on it, or held it until the check closed it. */
const keptAfter = (judged: Judged, connection: number, atMs: number): boolean =>
  sentAfter(judged, connection, atMs) || !droppedAfter(judged, connection, atMs);

/**
 * The first device call of each sidecar connection of `generation`, the lowest-numbered first: a screen's own
 * connection (whose first call is `display`) is not the sidecar's.
 */
function openings(heard: readonly Heard[], generation: 1 | 2): Heard[] {
  const first = new Map<number, Heard>();
  for (const one of heard)
    if (one.generation === generation && one.command === "device" && !first.has(one.connection)) first.set(one.connection, one);
  return [...first.values()].filter((one) => one.parsed?.action !== "display").sort((a, b) => a.connection - b.connection);
}

/**
 * Whether the sidecar says where speech came from (device protocol 10's `source`), and only on a connection that
 * agreed 10: a newer field on an older connection fails, a sidecar at 9 is skipped, and one that reports
 * `audio.direction` but sends no source on its speech is told what that costs.
 */
function sourceCheck(heard: readonly Heard[]): SidecarCheck {
  const mixed = heard.find((one) => one.newer?.field === "source");
  if (mixed !== undefined) return fail("source", `${mixed.newer?.message ?? ""}: send it only when the hello agreed that version`);
  const speech = heard.filter(
    (one) =>
      one.parsed?.action === "wake" ||
      one.parsed?.action === "utterance" ||
      one.parsed?.action === "partial" ||
      one.parsed?.action === "interrupt",
  );
  const version = Math.max(DEVICE_PROTOCOL_MIN_VERSION, ...heard.map((one) => one.version));
  if (version < 10) return skip("source", `it speaks device protocol ${String(version)}, which has no speech source`);
  const sourced = speech.filter((one) => (one.parsed as { readonly source?: unknown } | undefined)?.source !== undefined);
  if (sourced.length > 0)
    return pass("source", `it said where ${String(sourced.length)} of its ${String(speech.length)} speech calls came from`);
  return declaredKinds(heard).includes("audio.direction")
    ? pass(
        "source",
        "it reports audio.direction but sends no source on its speech: the owner cannot tell the person from a television (voice.ignoreDirections)",
      )
    : skip("source", "it says nothing of where speech came from");
}

/**
 * Whether a sidecar that says it takes recognition hints (`capabilities.hints`, device protocol 10) keeps the line
 * through a `device.hints` event; said on a connection that agreed 9, it fails. A sidecar that says nothing of hints
 * is skipped. One whose own test input says the check's made-up name is told whether it was heard as written.
 */
function hintsCheck(judged: Judged): SidecarCheck {
  const { heard } = judged;
  const mixed = heard.find((one) => one.newer?.field === "capabilities.hints");
  if (mixed !== undefined) return fail("hints", `${mixed.newer?.message ?? ""}: say it only when the hello agreed that version`);
  const declared = heard.find((one) => one.parsed?.action === "settings" && one.parsed.capabilities?.hints === true);
  if (declared === undefined) return skip("hints", "it does not say it takes recognition hints");
  const told = [...judged.sent.hints.entries()];
  if (told.length === 0) return skip("hints", "it says it takes hints, but never watched at device protocol 10, so it was sent none");
  const dropped = told.find(([connection, atMs]) => !keptAfter(judged, connection, atMs));
  if (dropped !== undefined) return fail("hints", "it dropped the connection after a device.hints event");
  const name = CHECK_HINTS[0]?.phrase ?? "";
  const said = heard.filter((one) => one.parsed?.action === "utterance").map((one) => (one.parsed as { readonly text: string }).text);
  const named = said.some((text) => text.includes(name));
  return pass("hints", `it kept the line through device.hints${named ? `, and heard ${name} as written` : ""}`);
}

/** What each check comes to, from what the sidecar sent. */
function judge(judged: Judged): SidecarCheck[] {
  const { heard, turns, unattended } = judged;
  const device = heard.filter((one) => one.command === "device");
  const actions = (action: DevicePayload["action"]) => device.filter((one) => one.parsed?.action === action);
  const unparsed = device.filter((one) => one.parsed === undefined);
  const first = heard.filter((one) => one.generation === 1);
  const second = heard.filter((one) => one.generation === 2);
  const firstTurn = turns.find((turn) => turn.generation === 1);
  const secondTurn = turns.find((turn) => turn.generation === 2);
  const needsPerson = (name: SidecarCheckName, what: string) =>
    unattended ? skip(name, `${what}: nobody at the device, and the sidecar did not of itself`) : fail(name, `${what}: it never came`);
  const checks: SidecarCheck[] = [];

  const [refusal] = judged.refusals;
  checks.push(
    refusal !== undefined
      ? fail("handshake", `the endpoint closed a connection: ${refusal}`)
      : first.length > 0
        ? pass("handshake", "it read the discovery file and the cookie, said hello in the owner's version, and framed every line")
        : fail("handshake", "no sidecar said a hello the endpoint took: check the folder it reads and the protocol version"),
  );

  const [opening] = openings(heard, 1);
  const declared = opening?.parsed?.action === "settings" ? opening.parsed.capabilities?.kinds : undefined;
  checks.push(
    opening === undefined
      ? fail("settings", "it sent no device call")
      : opening.parsed?.action === "settings"
        ? pass(
            "settings",
            `its first call was settings${declared === undefined ? "" : `, declaring ${String(declared.length)} sensor kinds`}`,
          )
        : fail("settings", `its first call was ${opening.parsed?.action ?? "a payload that does not parse"}, not settings`),
  );

  const refused = heard.find((one) => one.refused === true);
  checks.push(
    refused === undefined
      ? needsPerson("refused", "the check refuses the first wake; no wake came")
      : droppedAfter(judged, refused.connection, refused.atMs) && !sentAfter(judged, refused.connection, refused.atMs)
        ? fail("refused", "it dropped the line after a refused call")
        : pass(
            "refused",
            sentAfter(judged, refused.connection, refused.atMs)
              ? "a refused wake, and it went on on the same line"
              : "a refused wake, and it kept the line",
          ),
  );

  const utterances = actions("utterance");
  const wake = actions("wake")[0];
  const spokenTo = wake === undefined ? undefined : utterances.find((one) => one.atMs > wake.atMs);
  checks.push(
    wake === undefined
      ? needsPerson("wake", "no wake")
      : spokenTo === undefined
        ? fail("wake", "a wake, then no utterance")
        : pass("wake", "a wake, then an utterance with words"),
  );

  const partials = actions("partial");
  if (partials.length === 0) checks.push(skip("partial", "it sent no partial transcripts"));
  else {
    const byUtterance = new Map<string, string[]>();
    for (const one of partials)
      if (one.parsed?.action === "partial")
        byUtterance.set(one.parsed.utteranceId, [...(byUtterance.get(one.parsed.utteranceId) ?? []), one.parsed.text]);
    const finals = new Map(
      utterances.flatMap((one) => (one.parsed?.action === "utterance" ? [[one.parsed.utteranceId, one.atMs] as const] : [])),
    );
    const orphan = [...byUtterance.keys()].find((id) => !finals.has(id));
    const late = partials.find(
      (one) => one.parsed?.action === "partial" && (finals.get(one.parsed.utteranceId) ?? Number.POSITIVE_INFINITY) < one.atMs,
    );
    const shrinks = [...byUtterance.values()].find((texts) =>
      texts.some((text, index) => index > 0 && text.length < (texts[index - 1]?.length ?? 0)),
    );
    checks.push(
      orphan !== undefined
        ? fail("partial", `partials for ${orphan}, which no utterance ended`)
        : late !== undefined
          ? fail("partial", "a partial came after its utterance")
          : shrinks !== undefined
            ? fail("partial", "a partial shorter than the one before it")
            : pass("partial", `${String(partials.length)} partials, growing, before their utterance`),
    );
  }

  const interrupt = actions("interrupt")[0];
  const reports = actions("spoken").flatMap((one) => (one.parsed?.action === "spoken" ? [{ ...one.parsed, atMs: one.atMs }] : []));
  if (firstTurn === undefined) checks.push(needsPerson("speech", "no turn to say"));
  else {
    const mine = reports.filter((report) => report.taskId === firstTurn.taskId);
    const stoppedAt = interrupt?.parsed?.action === "interrupt" ? interrupt.parsed.heard?.chunkIndex : undefined;
    const expected = REPLY.map((_, index) => index).filter((index) => stoppedAt === undefined || index < stoppedAt);
    const order = mine.filter((report) => report.done).map((report) => report.chunkIndex);
    const startedFirst = expected.every((index) => {
      const started = mine.findIndex((report) => report.chunkIndex === index && report.started === true);
      const done = mine.findIndex((report) => report.chunkIndex === index && report.done);
      return started === -1 || started < done;
    });
    // A measured track is sent once a chunk, for a chunk of the reply, and before that chunk is done.
    const tracked = mine.flatMap((report, at) => (report.track === undefined ? [] : [{ index: report.chunkIndex, at }]));
    const badTrack = tracked.find(
      ({ index, at }) =>
        !REPLY.some((_, chunkIndex) => chunkIndex === index) ||
        tracked.filter((other) => other.index === index).length > 1 ||
        ((done) => done !== -1 && done < at)(mine.findIndex((report) => report.chunkIndex === index && report.done)),
    );
    checks.push(
      mine.length === 0
        ? fail("speech", "no spoken reports for the turn")
        : !expected.every((index) => order.includes(index)) || order.some((index, at) => at > 0 && index < (order[at - 1] ?? 0))
          ? fail("speech", `chunks reported done in the order ${order.join(", ") || "none"}, not ${expected.join(", ")}`)
          : !startedFirst
            ? fail("speech", "a chunk reported started after it was done")
            : badTrack !== undefined
              ? fail(
                  "speech",
                  `chunk ${String(badTrack.index)}'s track was sent more than once, after the chunk was done, or for no chunk of the reply`,
                )
              : pass(
                  "speech",
                  `each chunk reported${mine.some((report) => report.started === true) ? " started, then" : ""} done, in order`,
                ),
    );
    const zero = mine.filter((report) => report.chunkIndex === 0);
    checks.push(
      mine.length === 0
        ? skip("filler", "no spoken reports to tell the filler from the reply by")
        : zero.filter((report) => report.started === true).length > 1 || zero.filter((report) => report.done).length > 1
          ? fail("filler", "the filler was reported as said, as if it were the reply's first chunk")
          : pass("filler", "the filler was never reported as said"),
    );
  }

  if (interrupt === undefined)
    checks.push(skip("interrupt", unattended ? "nobody talked over the reply" : "nobody talked over the reply in time"));
  else {
    const at = interrupt.parsed?.action === "interrupt" ? interrupt.parsed.heard : undefined;
    const chunk = at === undefined ? undefined : REPLY[at.chunkIndex];
    checks.push(
      at === undefined
        ? pass("interrupt", "an interrupt, with no position: the last spoken report stands")
        : chunk === undefined || (at.chars ?? 0) > chunk.length
          ? fail("interrupt", `it says it heard chunk ${String(at.chunkIndex)} to character ${String(at.chars ?? 0)}, past what was sent`)
          : pass("interrupt", `an interrupt at chunk ${String(at.chunkIndex)}, character ${String(at.chars ?? 0)}`),
    );
  }

  const muteOn = actions("sensor").find((one) => one.parsed?.action === "sensor" && one.parsed.event === "mute.on");
  if (muteOn === undefined) checks.push(skip("muted", "the mute switch was never reported on"));
  else {
    const muteOff = actions("sensor").find(
      (one) => one.atMs > muteOn.atMs && one.parsed?.action === "sensor" && one.parsed.event === "mute.off",
    );
    const spoke = utterances.find((one) => one.atMs > muteOn.atMs && (muteOff === undefined || one.atMs < muteOff.atMs));
    checks.push(
      spoke === undefined ? pass("muted", "no utterance while muted") : fail("muted", "an utterance came while the mute switch was on"),
    );
  }

  const timings = actions("timing");
  const timed = turns.find((turn) => timings.some((one) => one.parsed?.action === "timing" && one.parsed.utteranceId === turn.utteranceId));
  checks.push(
    turns.length === 0
      ? needsPerson("timing", "no turn to time")
      : timed !== undefined
        ? pass("timing", "a timing report for a turn's utterance, within the contract's bounds")
        : fail("timing", "no timing report after a turn"),
  );

  const [qos] = judged.sent.qos;
  // Under load it eases off: at `conserve` no sound events, at `minimal` no detector either.
  const eased = (one: Heard) => {
    const kind = one.parsed?.action === "sensor" ? one.parsed.kind : undefined;
    return kind === undefined || !droppedUnderLoad(kind);
  };
  // Judged from a moment after `minimal` (a report already on its way is not held against it) until `normal`.
  const underLoadUntil =
    qos === undefined ? 0 : (judged.sent.normal.get(qos[0]) ?? judged.closedAt.get(qos[0]) ?? Number.POSITIVE_INFINITY);
  const unEased =
    qos === undefined
      ? undefined
      : device.find((one) => one.connection === qos[0] && one.atMs > qos[1] + QOS_GRACE_MS && one.atMs < underLoadUntil && !eased(one));
  checks.push(
    qos === undefined
      ? fail("qos", "it never watched, so it was sent no load")
      : !keptAfter(judged, qos[0], qos[1])
        ? fail("qos", "it closed the line after the board's load")
        : unEased?.parsed?.action === "sensor"
          ? fail("qos", `under load it still reported ${String(unEased.parsed.kind)}: a sound or vision event conserve and minimal drop`)
          : pass("qos", "after conserve and minimal it kept the line and sent no sound or vision event until normal"),
  );

  const sensors = actions("sensor");
  const badSensor = device.find((one) => one.parsed === undefined && (one.payload as { action?: unknown } | null)?.action === "sensor");
  const undeclared = sensors.find(
    (one) => one.parsed?.action === "sensor" && one.parsed.kind !== undefined && !declaredKinds(heard).includes(one.parsed.kind),
  );
  // A kind the owner knows is held to its own data; one it does not know is the sidecar's to declare, and counted.
  const misshapen = sensors.flatMap((one) => {
    if (one.parsed?.action !== "sensor" || one.parsed.kind === undefined || !isSensorKind(one.parsed.kind)) return [];
    const problem = sensorDataProblem(one.parsed.kind, one.parsed.data);
    return problem === undefined ? [] : [{ kind: one.parsed.kind, problem }];
  })[0];
  const tooFast = sensorRatesOver(
    sensors.flatMap((one) =>
      one.parsed?.action === "sensor" && one.parsed.kind !== undefined ? [{ kind: one.parsed.kind, atMs: one.atMs }] : [],
    ),
  );
  checks.push(
    sensors.length === 0 && badSensor === undefined
      ? skip("sensor", "it reported no sensor")
      : badSensor !== undefined
        ? fail("sensor", "a sensor report that does not parse")
        : undeclared !== undefined && undeclared.parsed?.action === "sensor"
          ? fail("sensor", `it reported ${String(undeclared.parsed.kind)}, a kind it did not declare in settings`)
          : misshapen !== undefined
            ? fail("sensor", `its ${misshapen.kind} report's data is not that kind's: ${misshapen.problem}`)
            : pass(
                "sensor",
                `${String(sensors.length)} sensor reports, each parsing, of kinds it declared, with each kind's data${tooFast.length === 0 ? "" : `; advice: ${tooFast.join(", ")}`}`,
              ),
  );

  checks.push(sourceCheck(heard));
  checks.push(hintsCheck(judged));

  const answered = device.find(
    (one) => (one.parsed?.action === "frame" || one.parsed?.action === "codes") && one.parsed.captureId === judged.captureId,
  );
  checks.push(
    judged.captureId === undefined
      ? skip("camera", "it declared no camera")
      : answered === undefined
        ? fail("camera", "the capture was never answered with a frame or codes")
        : pass(
            "camera",
            `the capture answered with ${answered.parsed?.action === "frame" ? "a frame within the contract's size" : "codes"}`,
          ),
  );

  const [cue] = judged.sent.cue;
  checks.push(
    cue === undefined
      ? fail("cue", "it never watched, so it was sent no cue")
      : keptAfter(judged, cue[0], cue[1])
        ? pass("cue", "a cue and a released notice, and it kept the line")
        : fail("cue", "it closed the line after a cue and a notice"),
  );

  const [back] = openings(heard, 2);
  checks.push(
    second.length === 0
      ? fail("reconnect", "it did not come back after the connection closed")
      : back?.parsed?.action === "settings"
        ? pass("reconnect", "it came back with the new cookie and asked for settings first")
        : fail("reconnect", `it came back, but its first call was ${back?.parsed?.action ?? "none"}, not settings`),
  );

  const decide = actions("decide").find((one) => one.generation === 2);
  checks.push(
    secondTurn?.approvalId === undefined
      ? needsPerson("decide", "no second turn to ask an approval in")
      : decide === undefined
        ? needsPerson("decide", "the approval was never answered")
        : decide.parsed?.action !== "decide" || decide.parsed.approvalId !== secondTurn.approvalId
          ? fail("decide", "a decide that names another approval")
          : decide.parsed.by === "voice" && decide.parsed.approved
            ? fail("decide", "a spoken yes approved a call that is not voice-approvable: only the device's button or screen may")
            : pass("decide", `the approval answered by ${decide.parsed.by}, naming the round it was shown`),
  );

  const display = actions("display")[0];
  const badDisplay = unparsed.find((one) => (one.payload as { action?: unknown } | null)?.action === "display");
  const broke = judged.screenTouches.find(
    (touch) => !touch.result.accepted && (touch.result.reason === "unarmed" || touch.result.reason === "too-short"),
  );
  const held = judged.screenTouches.find((touch) => touch.result.accepted && touch.input.action === "accept");
  checks.push(
    badDisplay !== undefined
      ? fail("screen", "a screen's capabilities that do not parse")
      : display === undefined
        ? skip("screen", "no screen attached")
        : broke !== undefined && !broke.result.accepted
          ? fail(
              "screen",
              broke.result.reason === "unarmed"
                ? `it sent ${broke.input.action} while the card was still dimmed (armed for ${String(SCREEN_ARM_MS)} ms)`
                : `it accepted a hold card held ${String(broke.input.heldMs ?? 0)} ms: it needs ${String(DISPLAY_HOLD_MS)} ms`,
            )
          : !judged.screenTouchable
            ? pass("screen", "attached with display and sent its scene; it has no approval card or nothing to touch one with")
            : held !== undefined
              ? pass("screen", `attached, shown its scene, and its card accepted once armed, held ${String(held.input.heldMs ?? 0)} ms`)
              : unattended
                ? pass("screen", "attached with display and sent its scene; nobody touched its card, so the touch was not judged")
                : fail("screen", "attached and sent its scene, but its card was never held: it never came"),
  );

  const reportsSent = device.filter(
    (one) => one.parsed?.action === "report" || (one.payload as { action?: unknown } | null)?.action === "report",
  );
  checks.push(
    reportsSent.length === 0
      ? skip("report", "it sent no report")
      : reportsSent.every((one) => one.parsed !== undefined)
        ? pass("report", `${String(reportsSent.length)} reports, each parsing`)
        : fail("report", "a report that does not parse"),
  );
  return checks;
}

/** The sensor kinds the sidecar declared in its settings, on either connection. */
function declaredKinds(heard: readonly Heard[]): readonly string[] {
  return heard.flatMap((one) => (one.parsed?.action === "settings" ? (one.parsed.capabilities?.kinds ?? []) : []));
}

export function sidecarReportText(report: SidecarReport): string {
  return [
    `Sidecar on the device endpoint in ${report.directory}`,
    ...checkLines(report.checks),
    report.ok ? "It conforms." : "It does not conform: see FAIL above.",
  ].join("\n");
}

import {
  type ClientEvent,
  type DeviceDisplayResult,
  type DeviceInputResult,
  DISPLAY_HOLD_MS,
  type DisplayCapabilities,
  type DisplayCaption,
  type DisplayCard,
  type DisplayClear,
  type DisplayInput,
  type DisplayPrefs,
  type DisplayStatus,
  type EmbodimentCue,
  type EmbodimentGaze,
  FACE_CHANNELS,
  faceTarget,
} from "@tavi/contracts";
import type { IpcClient } from "@tavi/runtime";
import { type DeviceTime, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * A simulated screen beside the simulated sidecar (`tavi device simulate --display`): it attaches to the owner as a
 * screen does, on a connection of its own, keeps the scene as it is told it, writes each frame it is sent to the
 * transcript, and touches it as a person would: a tap, a hold, a tap on a card already replaced, a tap that wakes it.
 * A screen that draws the face (`procedural`) writes, as the agent's state or mood changes, the sixteen numbers the
 * reference face (`face.ts`) heads for, so a person can read the face move through a turn.
 */

export const SIMULATED_SCREENS = ["panel", "round", "mono", "eink"] as const;
export type SimulatedScreenName = (typeof SIMULATED_SCREENS)[number];

const LATIN_AND_CYRILLIC = ["latin", "cyrillic"] as const;

/** What each simulated screen says it is: a touch panel, a round one, a 2×16 character display, an e-ink frame. */
export const SIMULATED_SCREEN_CAPABILITIES: Readonly<Record<SimulatedScreenName, DisplayCapabilities>> = {
  panel: {
    catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
    face: "procedural",
    width: 800,
    height: 480,
    shape: "rect",
    color: "rgb565",
    update: "fast",
    pointer: "coarse",
    buttons: 0,
    text: { scripts: [...LATIN_AND_CYRILLIC], lines: 4, columns: 40 },
  },
  round: {
    catalog: ["face", "caption", "card.approval", "card.choice", "status"],
    face: "procedural",
    width: 480,
    height: 480,
    shape: "round",
    color: "rgb565",
    update: "fast",
    pointer: "coarse",
    buttons: 0,
    text: { scripts: [...LATIN_AND_CYRILLIC], lines: 3, columns: 24 },
  },
  mono: {
    catalog: ["caption", "status"],
    face: "none",
    width: 128,
    height: 32,
    shape: "rect",
    color: "mono",
    update: "fast",
    pointer: "none",
    buttons: 0,
    text: { scripts: ["latin"], lines: 2, columns: 16 },
  },
  eink: {
    catalog: ["face", "caption", "card.approval", "card.message", "status"],
    face: "glyph",
    width: 400,
    height: 300,
    shape: "rect",
    color: "gray4",
    update: "slow",
    pointer: "coarse",
    buttons: 0,
    text: { scripts: [...LATIN_AND_CYRILLIC], lines: 6, columns: 32 },
  },
};

/** The frame a screen was sent, as one transcript line; nothing for an event that is no screen's. */
export function screenLine(event: ClientEvent): string | undefined {
  switch (event.kind) {
    case "display.scene": {
      const { scene } = event;
      const parts = [
        `${scene.cue.lifecycle}, ${scene.cue.affect.expression}`,
        ...(scene.caption === undefined ? [] : [`caption "${scene.caption.text}"`]),
        ...scene.cards.map((card) => `${card.kind} card "${card.title}"`),
      ];
      return `[screen] scene ${String(scene.rev)}: ${parts.join("; ")}`;
    }
    case "device.cue":
      return event.rev === undefined
        ? undefined
        : `[screen] ${event.cue.lifecycle}, ${event.cue.affect.expression}${event.cue.gesture === undefined ? "" : `, ${event.cue.gesture.kind}`}`;
    case "display.attend":
      return `[screen] looks ${String(Math.round(event.gaze.azimuthDeg))}°`;
    case "display.speech":
      return `[screen] mouth moves with chunk ${event.track.chunkId}`;
    case "display.caption":
      return captionLine(event.caption);
    case "display.card":
      return cardLine(event.card);
    case "display.status":
      return statusLine(event.status);
    case "display.clear":
      return clearLine(event.clear);
    case "display.prefs":
      return prefsLine(event.prefs);
    default:
      return undefined;
  }
}

/** A caption the screen shows, as one transcript line. */
export function captionLine(caption: DisplayCaption): string {
  return `[screen] ${caption.speaker}${caption.final ? "" : " (so far)"}: "${caption.text}"`;
}

/** A card the screen shows, as one transcript line: an approval card says how it is confirmed. */
export function cardLine(card: DisplayCard): string {
  const how = card.kind === "approval" ? ` (${card.confirm === "hold" ? "hold to confirm" : "tap to confirm"})` : "";
  return `[screen] ${card.kind} card "${card.title}"${how}`;
}

/** The marks the screen shows, as one transcript line. */
export function statusLine(status: DisplayStatus): string {
  const marks = [
    ...(status.muted ? ["muted"] : []),
    ...(status.quiet ? ["quiet hours"] : []),
    ...(status.timer === undefined ? [] : [`timer ${String(Math.round(status.timer.endsInMs / 1000))} s`]),
  ];
  return `[screen] marks: ${marks.length === 0 ? "none" : marks.join(", ")}`;
}

/** What the screen cleared, as one transcript line. */
export function clearLine(clear: DisplayClear): string {
  return `[screen] cleared ${clear.what}`;
}

/** What the person's preferences ask of the screen, as one transcript line. */
export function prefsLine(prefs: DisplayPrefs): string {
  const parts = [
    prefs.textPx === undefined ? "text at its own size" : `text at ${String(prefs.textPx)} px`,
    prefs.nightMaxBacklightPct === undefined ? "its own night light" : `at most ${String(prefs.nightMaxBacklightPct)}% at night`,
  ];
  return `[screen] prefers ${parts.join(", ")}`;
}

/** The face a cue and a gaze ask for, as one transcript line: each of the sixteen numbers, rounded. */
export function faceLine(cue: EmbodimentCue, gaze: EmbodimentGaze | undefined): string {
  const face = faceTarget(cue, gaze);
  const numbers = FACE_CHANNELS.map((channel) => `${channel} ${String(Math.round(face[channel]))}`);
  return `[face] ${cue.lifecycle}, ${cue.affect.expression}: ${numbers.join(", ")}`;
}

/** A script's touch on the simulated screen: `touch:wake` or `touch:stop`. */
const TOUCH_PREFIX = "touch:";
const TOUCHES = ["wake", "stop"] as const;

/** The touch a `touch:<action>` entry is, if it is one. */
export function touchOf(entry: string): (typeof TOUCHES)[number] | undefined {
  const action = entry.startsWith(TOUCH_PREFIX) ? entry.slice(TOUCH_PREFIX.length) : undefined;
  return TOUCHES.find((touch) => touch === action);
}

/** How a simulated person answers an approval card: a tap, a hold, or a tap on a card already replaced, then a hold. */
export type ScreenApproval = "tap" | "hold" | "stale-tap";

export interface SimulatedScreen {
  /**
   * Answers the approval card shown: what the person did, in order, whether the approval ended approved, and whether
   * a touch decided it at all (no card came, or every touch was refused: it still waits).
   */
  answerApproval(
    how: ScreenApproval,
  ): Promise<{ readonly approved: boolean; readonly decided: boolean; readonly touches: readonly string[] }>;
  /** A tap that wakes the device, or stops it. */
  touch(action: "wake" | "stop"): Promise<DeviceInputResult>;
  close(): void;
}

/** The longest a simulated person waits for the approval card to reach the screen. */
const CARD_WAIT_MS = 5_000;

/** Attaches a simulated screen of `capabilities` on `client`, writing each frame it is sent to `log`. */
export async function attachSimulatedScreen(
  client: Pick<IpcClient, "onEvent" | "request">,
  capabilities: DisplayCapabilities,
  log: (line: string) => void,
  requestId: (name: string) => string,
  time: DeviceTime = REAL_DEVICE_TIME,
): Promise<SimulatedScreen> {
  let subscriptionId: string | undefined;
  let rev = 0;
  /** The cards shown, and when each arrived: a tap waits out its arming. */
  const cards = new Map<string, { readonly card: DisplayCard; readonly atMs: number }>();
  let cardArrived: (() => void) | undefined;
  let inputs = 0;
  /** The face's state and mood as last written, and where it attends: a face line only as they change. */
  const draws = capabilities.face === "procedural";
  let lastFaced: string | undefined;
  let gaze: EmbodimentGaze | undefined;
  const face = (cue: EmbodimentCue) => {
    const state = `${cue.lifecycle} ${cue.affect.expression}`;
    if (!draws || state === lastFaced) return;
    lastFaced = state;
    log(faceLine(cue, gaze));
  };
  const show = (card: DisplayCard) => {
    for (const [cardId, shown] of cards) if (shown.card.slot === card.slot) cards.delete(cardId);
    cards.set(card.cardId, { card, atMs: time.now() });
    cardArrived?.();
  };
  const stop = client.onEvent((frame) => {
    if (subscriptionId === undefined || frame.subscriptionId !== subscriptionId) return;
    const { event } = frame;
    const line = screenLine(event);
    if (line !== undefined) log(line);
    if (event.kind === "display.scene") {
      rev = event.scene.rev;
      gaze = event.scene.gaze;
      face({ lifecycle: event.scene.cue.lifecycle, affect: event.scene.cue.affect });
      cards.clear();
      for (const card of event.scene.cards) show(card);
    } else if (event.kind === "display.card") {
      rev = Math.max(rev, event.card.rev);
      show(event.card);
    } else if (event.kind === "display.clear") {
      rev = Math.max(rev, event.clear.rev);
      if (event.clear.what !== "caption")
        for (const cardId of [...cards.keys()]) if (event.clear.cardId === undefined || event.clear.cardId === cardId) cards.delete(cardId);
    } else if (event.kind === "display.caption") rev = Math.max(rev, event.caption.rev);
    else if (event.kind === "display.status") rev = Math.max(rev, event.status.rev);
    else if (event.kind === "display.prefs") rev = Math.max(rev, event.prefs.rev);
    else if (event.kind === "display.attend") gaze = event.gaze;
    else if (event.kind === "device.cue" && event.rev !== undefined) {
      rev = Math.max(rev, event.rev);
      face(event.cue);
    }
  });

  const send = async (input: Omit<DisplayInput, "inputId">): Promise<DeviceInputResult> => {
    inputs += 1;
    const answer = await client.request(
      "device",
      { action: "input", input: { inputId: `t${String(inputs)}`, ...input } },
      requestId("input"),
    );
    if (!answer.ok) throw new Error(`the owner refused the screen's input: ${answer.error?.message ?? "no reason given"}`);
    return answer.result as DeviceInputResult;
  };
  const approvalCard = async (): Promise<{ readonly card: DisplayCard; readonly atMs: number } | undefined> => {
    const shown = () => [...cards.values()].find((entry) => entry.card.slot === "approval");
    const deadline = time.now() + CARD_WAIT_MS;
    while (shown() === undefined && time.now() < deadline)
      await new Promise<void>((resolve) => {
        cardArrived = resolve;
        time.setTimeout(resolve, 50).unref?.();
      });
    return shown();
  };
  const said = (touch: string, result: DeviceInputResult): string => {
    const line = `${touch}: ${result.accepted ? "accepted" : `refused (${result.reason ?? "no reason"})`}`;
    log(`[touch] ${line}`);
    return line;
  };

  const attached = await client.request("device", { action: "display", capabilities }, requestId("display"), {
    onResponse: (response) => {
      subscriptionId = (response.result as DeviceDisplayResult | undefined)?.subscriptionId;
    },
  });
  if (!attached.ok) {
    stop();
    throw new Error(`the owner refused the screen: ${attached.error?.message ?? "no reason given"}`);
  }

  return {
    async answerApproval(how) {
      const shown = await approvalCard();
      if (shown === undefined) {
        log("[touch] no approval card reached the screen");
        return { approved: false, decided: false, touches: ["no approval card"] };
      }
      const { card } = shown;
      // A person cannot touch it before it is armed.
      const armedIn = shown.atMs + card.armMs - time.now();
      if (armedIn > 0) await new Promise<void>((resolve) => time.setTimeout(resolve, armedIn + 20));
      const touches: string[] = [];
      const accept = (heldMs?: number, at = rev) =>
        send({ rev: at, action: "accept", cardId: card.cardId, ...(heldMs === undefined ? {} : { heldMs }) });
      if (how === "stale-tap") touches.push(said("tapped a card already replaced", await accept(DISPLAY_HOLD_MS, card.rev - 1)));
      if (how === "tap") {
        const tapped = await accept();
        touches.push(said("tapped accept", tapped));
        if (tapped.accepted) return { approved: true, decided: true, touches };
        // A tap cannot confirm a hold card: the person declines it with a tap instead.
        const declined = await send({ rev, action: "decline", cardId: card.cardId });
        touches.push(said("tapped decline", declined));
        return { approved: false, decided: declined.accepted, touches };
      }
      const held = await accept(DISPLAY_HOLD_MS);
      touches.push(said(`held accept ${String(DISPLAY_HOLD_MS)} ms`, held));
      return { approved: held.accepted, decided: held.accepted, touches };
    },
    async touch(action) {
      const result = await send({ rev, action });
      said(`tapped ${action}`, result);
      return result;
    },
    close: stop,
  };
}

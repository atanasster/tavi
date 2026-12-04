import { type ClientEvent, DISPLAY_APPROVAL_ARM_MS, DISPLAY_TEXT_BYTES, type DisplayCard, MOTION_TOOL_PREFIX } from "@tavi/contracts";

import { cutToBytes } from "./display-fit.js";
import type { DisplayHub } from "./display-hub.js";
import type { EmbodimentHub } from "./embodiment.js";

/**
 * The cards and marks of the device's scene that come from the owner, not the arbiter. An approval card is made only
 * from an approval the device was asked, as the device was told it (`spokenApproval`): its title is the title the
 * device is told, or the call's summary, never the call's input. It is answered by holding it when the call cannot be
 * undone or moves the device, else by a tap; and it goes when its call is decided, wherever, or the turn that asked it
 * ends: the owner watches the turn's own events for that, so a device that went away leaves no card standing.
 * The status marks: the mute switch and the quiet hours, as the arbiter holds them, and a timer the device runs.
 */

type ApprovalRequired = Extract<ClientEvent, { kind: "approval.required" }>;

/** How long an approval card stays unanswered: it goes sooner as the approval settles or its turn ends. */
export const APPROVAL_CARD_TTL_MS = 10 * 60_000;

/** A card id from an approval row's id, in the characters and length a card id allows. */
export function approvalCardId(approvalId: string): string {
  return `a-${approvalId.replace(/[^A-Za-z0-9_-]/g, "").slice(-30)}`;
}

/** The card an approval the device was asked is shown as: its title and how it is confirmed, nothing of its input. */
export function approvalCardOf(event: ApprovalRequired): Omit<DisplayCard, "rev"> {
  const title = cutToBytes((event.display?.title ?? event.summary).trim() || event.toolName, DISPLAY_TEXT_BYTES.title);
  const hold = event.display?.destructive === true || event.toolName.startsWith(MOTION_TOOL_PREFIX);
  return {
    cardId: approvalCardId(event.approvalId),
    slot: "approval",
    kind: "approval",
    title,
    confirm: hold ? "hold" : "tap",
    armMs: DISPLAY_APPROVAL_ARM_MS,
    ttlMs: APPROVAL_CARD_TTL_MS,
    tainted: false,
  };
}

/** The kinds that end a turn: an approval it asked is moot after them. */
const TURN_ENDS: ReadonlySet<ClientEvent["kind"]> = new Set(["task.completed", "task.failed", "task.stopped"]);
/** The most approval cards watched at once; the oldest is let go past it. */
const WATCHED_CARDS = 16;

/** Watches `taskId`'s events from now: the answer stops watching. */
export type TaskWatch = (taskId: string, deliver: (event: ClientEvent) => void) => () => void;

export interface DisplayCards {
  /** An approval `taskId`'s turn asked the device, as the device was told it: shown, until its call is decided. */
  asked(taskId: string, event: ApprovalRequired): void;
  /** An approval decided on the device: its card goes. */
  decided(approvalId: string): void;
  /** A timer the device was told to run, from now (`timer.set`), or cancelled. */
  timer(seconds: number | undefined): void;
  /** Reads the mute switch and the quiet hours again from the arbiter. */
  syncStatus(): void;
}

export function createDisplayCards(hub: DisplayHub, arbiter: EmbodimentHub, watch: TaskWatch): DisplayCards {
  /** The approval cards shown, by the call they ask about, and how to stop watching for its decision. */
  const byCall = new Map<string, { readonly cardId: string; readonly stop: () => void }>();
  let timerEndsAtMs: number | undefined;

  const clear = (cardId: string) => hub.dispatch({ kind: "clearCard", atMs: hub.now(), cardId });
  /** The card of `callId` goes, and its watch with it. */
  const settle = (callId: string) => {
    const shown = byCall.get(callId);
    if (shown === undefined) return;
    byCall.delete(callId);
    shown.stop();
    clear(shown.cardId);
  };
  const syncStatus = () => {
    const atMs = hub.now();
    if (timerEndsAtMs !== undefined && timerEndsAtMs <= atMs) timerEndsAtMs = undefined;
    hub.dispatch({
      kind: "status",
      atMs,
      muted: arbiter.state.muted,
      quiet: arbiter.state.quietHours,
      ...(timerEndsAtMs === undefined ? {} : { timerEndsAtMs }),
    });
  };

  return {
    asked(taskId, event) {
      settle(event.callId);
      const card = approvalCardOf(event);
      let stop: () => void = () => undefined;
      byCall.set(event.callId, { cardId: card.cardId, stop: () => stop() });
      hub.dispatch({ kind: "card", atMs: hub.now(), card, approvalId: event.approvalId });
      const callId = event.callId;
      stop = watch(taskId, (later) => {
        if (TURN_ENDS.has(later.kind) || (later.kind === "approval.settled" && later.decisions.some((d) => d.callId === callId)))
          settle(callId);
      });
      // Settled while the watch began: nothing to stop it later.
      if (!byCall.has(callId)) stop();
      for (const oldest of byCall.keys()) {
        if (byCall.size <= WATCHED_CARDS) break;
        settle(oldest);
      }
    },
    decided(approvalId) {
      const cardId = approvalCardId(approvalId);
      for (const [callId, shown] of byCall) if (shown.cardId === cardId) settle(callId);
      clear(cardId);
    },
    timer(seconds) {
      timerEndsAtMs = seconds === undefined ? undefined : hub.now() + seconds * 1_000;
      syncStatus();
    },
    syncStatus,
  };
}

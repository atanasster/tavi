import {
  DISPLAY_HOLD_MS,
  DISPLAY_LIVENESS_MS,
  type DisplayCapabilities,
  type DisplayCard,
  type DisplayInput,
  type OwnerMotionFrame,
} from "@tavi/contracts";

import { captionLine, cardLine, clearLine, statusLine } from "./display-sim.js";
import { type DeviceTime, type DeviceTimer, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * The screen of a simulated version 4 board (`tavi device simulate-controller --display`): it keeps the rules every
 * screen keeps (`display.ts`), as a renderer would, and says what it shows through `log`. A frame at a rev already seen
 * in its epoch is dropped; a card goes when its `ttlMs` runs out, owner or no owner; and when the owner says nothing for
 * `DISPLAY_LIVENESS_MS` it shows that it lost the owner. With `touch`, a simulated person stands at it: they accept a
 * card once it is armed (holding one that asks to be held), and tap the screen while it shows the owner is gone, which
 * is what `tavi device check-display` asks a person to do.
 */
export interface BoardScreen {
  /** A frame from the owner: any frame says it is alive; the screen's own are drawn. */
  take(frame: OwnerMotionFrame): void;
  close(): void;
}

export interface BoardScreenOptions {
  readonly capabilities: DisplayCapabilities;
  readonly log: (line: string) => void;
  /** The board's `input` frame, written on its line. */
  readonly input: (input: DisplayInput) => void;
  /** A simulated person at the screen, who does what `check-display` asks. */
  readonly touch?: boolean;
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
}

/** How long past a card's arming the simulated person taps it. */
const TAP_AFTER_ARMED_MS = 50;
/** How often the simulated person taps a screen that shows it lost the owner. */
const LOST_TAP_MS = 500;

export function createBoardScreen(options: BoardScreenOptions): BoardScreen {
  const { capabilities, log } = options;
  const time = options.time ?? REAL_DEVICE_TIME;
  const touchable = options.touch === true && (capabilities.pointer !== "none" || capabilities.buttons > 0);
  let epoch: string | undefined;
  let lastRev = -1;
  let inputs = 0;
  /** The cards shown, by slot, each with the timers that take it away and that touch it. */
  const shown = new Map<string, { readonly card: DisplayCard; readonly timers: DeviceTimer[] }>();
  let silent: DeviceTimer | undefined;
  let lostTaps: DeviceTimer | undefined;
  let lost = false;

  const send = (fields: Omit<DisplayInput, "inputId" | "rev">) => {
    inputs += 1;
    options.input({ inputId: `s${String(inputs)}`, rev: Math.max(0, lastRev), ...fields });
  };
  /** Whether a frame at `rev` (and, for a scene, of `frameEpoch`) is new: a new epoch starts its revs again. */
  const fresh = (rev: number, frameEpoch?: string) => {
    if (frameEpoch !== undefined && frameEpoch !== epoch) {
      epoch = frameEpoch;
      lastRev = -1;
    }
    if (rev <= lastRev) {
      log(`[screen] dropped a frame at rev ${String(rev)}, already past it`);
      return false;
    }
    lastRev = rev;
    return true;
  };
  const remove = (slot: string) => {
    const entry = shown.get(slot);
    if (entry === undefined) return;
    for (const timer of entry.timers) time.clearTimeout(timer);
    shown.delete(slot);
  };
  const show = (card: DisplayCard) => {
    remove(card.slot);
    log(cardLine(card));
    const timers = [
      time.setTimeout(() => {
        if (shown.get(card.slot)?.card !== card) return;
        remove(card.slot);
        log(`[screen] card "${card.title}" ran out`);
      }, card.ttlMs),
    ];
    // The person waits until the card is no longer dimmed, then accepts it: held, when it asks to be held.
    if (touchable && card.kind !== "message")
      timers.push(
        time.setTimeout(() => {
          if (shown.get(card.slot)?.card !== card) return;
          const heldMs = card.confirm === "hold" ? DISPLAY_HOLD_MS + TAP_AFTER_ARMED_MS : undefined;
          log(`[touch] ${heldMs === undefined ? "tapped" : `held ${String(heldMs)} ms on`} "${card.title}"`);
          send({
            action: card.kind === "choice" ? "select" : "accept",
            cardId: card.cardId,
            ...(card.kind === "choice" && card.choices?.[0] !== undefined ? { choiceId: card.choices[0].id } : {}),
            ...(heldMs === undefined ? {} : { heldMs }),
          });
        }, card.armMs + TAP_AFTER_ARMED_MS),
      );
    for (const timer of timers) timer.unref?.();
    shown.set(card.slot, { card, timers });
  };
  const clearAll = () => {
    for (const slot of [...shown.keys()]) remove(slot);
  };
  /** Heard from the owner: alive again, and silence counted afresh. */
  const heard = () => {
    if (lost) {
      lost = false;
      log("[screen] the owner is back");
      if (lostTaps !== undefined) time.clearInterval(lostTaps);
      lostTaps = undefined;
    }
    if (silent !== undefined) time.clearTimeout(silent);
    silent = time.setTimeout(() => {
      lost = true;
      log("[screen] lost the owner: shown as disconnected");
      if (!touchable) return;
      lostTaps = time.setInterval(() => {
        log("[touch] tapped the disconnected screen");
        send({ action: "wake" });
      }, LOST_TAP_MS);
      lostTaps.unref?.();
    }, DISPLAY_LIVENESS_MS);
    silent.unref?.();
  };

  return {
    take(frame) {
      heard();
      switch (frame.type) {
        case "scene": {
          const { scene } = frame;
          if (!fresh(scene.rev, scene.epoch)) return;
          clearAll();
          log(
            `[screen] scene ${String(scene.rev)}: ${scene.cue.lifecycle}, ${scene.cue.affect.expression}${scene.caption === undefined ? "" : `; caption "${scene.caption.text}"`}`,
          );
          for (const card of scene.cards) show(card);
          return;
        }
        case "caption":
          if (fresh(frame.caption.rev)) log(captionLine(frame.caption));
          return;
        case "card":
          if (fresh(frame.card.rev)) show(frame.card);
          return;
        case "status":
          if (fresh(frame.status.rev)) log(statusLine(frame.status));
          return;
        case "clear": {
          if (!fresh(frame.clear.rev)) return;
          if (frame.clear.what === "card")
            for (const [slot, entry] of shown) {
              if (frame.clear.cardId === undefined || entry.card.cardId === frame.clear.cardId) remove(slot);
            }
          else if (frame.clear.what === "all") clearAll();
          log(clearLine(frame.clear));
          return;
        }
        default:
          return;
      }
    },
    close() {
      clearAll();
      if (silent !== undefined) time.clearTimeout(silent);
      if (lostTaps !== undefined) time.clearInterval(lostTaps);
    },
  };
}

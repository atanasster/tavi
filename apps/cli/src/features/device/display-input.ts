import { DISPLAY_HOLD_MS, type DeviceInputResult, type DisplayInput, type DisplayInputRefusal, type DisplayTrust } from "@tavi/contracts";

import { type DisplaySceneState, shownCard } from "./display-scene.js";

/**
 * The owner's one gate for what a person does on a screen. Every input passes it, whatever the screen and however it
 * is attached, so no adapter can skip a check: first the screen's trust, then the card it answers (still shown, not
 * replaced since the rev the input names, past its arming time), then the hold; then the same functions the sidecar's
 * own actions reach. An input sent again (its `inputId`) answers as it did and does nothing again.
 *
 * - `local` (the device's socket, a serial line: someone is at the device) may answer an approval the device was
 *   asked, as its confirm button does.
 * - `paired` (the LAN) may wake, stop and select, never answer an approval.
 * - `readonly` sends nothing.
 */

/** What a `paired` screen may do. */
const PAIRED_ACTIONS: ReadonlySet<DisplayInput["action"]> = new Set(["wake", "stop", "select"]);
/** How many answered inputs the gate remembers, so a resend is answered alike. */
const REMEMBERED_INPUTS = 64;

export interface DisplayInputDependencies {
  /** The scene now, and the owner's monotonic clock it is read on. */
  readonly scene: () => DisplaySceneState;
  readonly now: () => number;
  /** Whether the device was asked this approval (`device decide` answers only those). */
  readonly asked: (approvalId: string) => boolean;
  /** Decides the approval, as `device decide` does with `by: "touch"`. False: it could not be decided. */
  readonly decide: (approvalId: string, approved: boolean) => Promise<boolean>;
  /** Stops the turn, the motion and queued speech, as the `stop` intent does. */
  readonly stop: () => Promise<void>;
  /** Wakes the device to listen, as the wake word does; false while the mute switch is on. */
  readonly wake: () => boolean;
  /** Answers a question or dismisses a message card (`display.ask`, `display.show`); false when nothing waits on it. */
  readonly answerCard?: (cardId: string, input: DisplayInput) => boolean;
}

/** A screen, as the gate knows it: its id (`DisplaySink`'s), which names its inputs, and how far it is trusted. */
export interface InputScreen {
  readonly id: string;
  readonly trust: DisplayTrust;
}

export type DisplayInputGate = (screen: InputScreen, input: DisplayInput, deps: DisplayInputDependencies) => Promise<DeviceInputResult>;

/**
 * One owner's gate. It remembers the inputs it answered by screen and `inputId`, so a screen's resend is answered
 * alike, even one sent while the first is still being done, and another screen's input of the same id is its own.
 */
export function createDisplayInputGate(): DisplayInputGate {
  const answered = new Map<string, Promise<DeviceInputResult>>();
  const refuse = (reason: DisplayInputRefusal): DeviceInputResult => ({ accepted: false, reason });

  const judge = async (trust: DisplayTrust, input: DisplayInput, deps: DisplayInputDependencies): Promise<DeviceInputResult> => {
    if (trust === "readonly") return refuse("readonly");
    if (trust === "paired" && !PAIRED_ACTIONS.has(input.action)) return refuse("not-allowed");
    if (input.action === "wake") return deps.wake() ? { accepted: true } : refuse("not-allowed");
    if (input.action === "stop") {
      await deps.stop();
      return { accepted: true };
    }
    // An answer: to the card it names, as it is shown now.
    const atMs = deps.now();
    const card = input.cardId === undefined ? undefined : shownCard(deps.scene(), input.cardId, atMs);
    if (card === undefined || card.rev > input.rev) return refuse("stale");
    if (atMs - card.sentAtMs < card.shown.armMs) return refuse("unarmed");
    if (input.action === "select" && !(card.shown.choices ?? []).some((choice) => choice.id === input.choiceId)) return refuse("stale");
    if (card.shown.kind === "approval") {
      if (trust !== "local" || (input.action !== "accept" && input.action !== "decline")) return refuse("not-allowed");
      if (card.approvalId === undefined || !deps.asked(card.approvalId)) return refuse("not-asked");
    }
    if (input.action === "accept" && card.shown.confirm === "hold" && (input.heldMs ?? 0) < DISPLAY_HOLD_MS) return refuse("too-short");
    if (card.shown.kind === "approval" && card.approvalId !== undefined)
      return (await deps.decide(card.approvalId, input.action === "accept")) ? { accepted: true } : refuse("stale");
    // Nothing waits on a card's answer here: refused as not allowed, not as stale.
    if (deps.answerCard === undefined) return refuse("not-allowed");
    return deps.answerCard(card.shown.cardId, input) ? { accepted: true } : refuse("stale");
  };

  return async (screen, input, deps) => {
    const key = `${screen.id}\u0000${input.inputId}`;
    const earlier = answered.get(key);
    if (earlier !== undefined) return await earlier;
    // Remembered before it is done: a resend while it runs waits on the same answer.
    const result = judge(screen.trust, input, deps);
    answered.set(key, result);
    if (answered.size > REMEMBERED_INPUTS) answered.delete(answered.keys().next().value as string);
    return await result;
  };
}

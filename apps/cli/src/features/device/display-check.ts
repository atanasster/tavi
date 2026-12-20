import {
  type ControllerMotionFrame,
  DISPLAY_APPROVAL_ARM_MS,
  DISPLAY_HOLD_MS,
  DISPLAY_LIVENESS_MS,
  type DisplayCapabilities,
  type DisplayCard,
  type DisplayInput,
  type DisplayScene,
  MOTION_PROTOCOL_VERSION,
  motionBeatMs,
  RESTING_CUE,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { sleep } from "@tavi/node-kit";

import { checkLines, isHello, type LineCheck, next, openCheckLine, openCheckSession, round, send } from "./line-check.js";

/**
 * `tavi device check-display`: a screen's conformance, on its line (a serial device, or a socket a simulated board
 * listens on). It speaks version 4 as the owner does and checks the rules every screen keeps (`display.ts`): the
 * hello names a screen, a scene is taken, a frame at a rev already seen is dropped, a card cannot be answered before
 * it is armed, a hold card is not accepted on a tap, each touch names the rev it was made against, what ran out is
 * gone, silence is shown, and after a reconnect a new epoch's scene is taken from rev 1, within 300 ms of the hello. A screen says what it shows only through what a person does on it, so the
 * check asks the person (`say`, with what it asks for) to touch the screen, and reads the inputs that come back: a
 * check no one answered is skipped, never passed.
 */

const DISPLAY_CHECKS = ["handshake", "scene", "stale", "arming", "hold", "rev", "expiry", "silence", "reconnect"] as const;
type DisplayCheckName = (typeof DISPLAY_CHECKS)[number];
type DisplayCheck = LineCheck<DisplayCheckName>;

/** What the check asks the person at the screen to do. */
export type DisplayCheckAsk =
  /** Accept the card shown. */
  | "accept"
  /** Accept the new card at once, and keep tapping until the screen takes it. */
  | "accept-at-once"
  /** Tap the card briefly, then press and hold it. */
  | "tap-then-hold"
  /** Tap the card if one is still shown. */
  | "tap-if-shown"
  /** Tap the screen if it shows that it lost the owner. */
  | "tap-if-lost";

export interface DisplayReport {
  readonly path: string;
  /** What the board said of its screen in its hello; absent when it never answered, or named no screen. */
  readonly display?: { readonly version: number; readonly capabilities: DisplayCapabilities };
  readonly checks: readonly DisplayCheck[];
  /** Every check passed or was skipped. */
  readonly ok: boolean;
}

export interface DisplayCheckOptions {
  readonly baud?: number;
  /** Said as the check runs: what it is doing, and what it asks the person to do on the screen. */
  readonly say?: (line: string, ask?: DisplayCheckAsk) => void;
  /** How long one answer from the board is waited for. */
  readonly answerMs?: number;
  /** How long a person is given to touch the screen when asked. */
  readonly touchMs?: number;
}

const HANDSHAKE_MS = 3_000;
const DEFAULT_ANSWER_MS = 2_000;
const DEFAULT_TOUCH_MS = 20_000;
/** The arming the arming check asks for: long enough that a person told to tap at once taps before it ends. */
const ARMING_CHECK_MS = 4_000;
/** How long the expiry check's card lives, and how long past it the check waits before asking. */
const EXPIRY_CARD_MS = 2_000;
const EXPIRY_PAST_MS = 500;
/** How long a card the check means to be touched stays. */
const CARD_TTL_MS = 120_000;
/** A reconnect is done well when the new scene is taken within this of the hello. */
export const DISPLAY_RECONNECT_TARGET_MS = 300;

const isInput = (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "input" }> => frame.type === "input";
const isBeat = (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "beat" }> => frame.type === "beat";
const answers =
  (cardId: string) =>
  (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "input" }> =>
    frame.type === "input" && frame.input.action === "accept" && frame.input.cardId === cardId;
const anyAccept = (frame: ControllerMotionFrame): frame is Extract<ControllerMotionFrame, { type: "input" }> =>
  frame.type === "input" && frame.input.action === "accept";

/** An approval card the check shows, at `rev`. */
function card(cardId: string, rev: number, title: string, fields: Partial<DisplayCard> = {}): DisplayCard {
  return {
    rev,
    cardId,
    slot: "approval",
    kind: "approval",
    title,
    confirm: "tap",
    armMs: DISPLAY_APPROVAL_ARM_MS,
    ttlMs: CARD_TTL_MS,
    tainted: false,
    ...fields,
  };
}

function scene(epoch: string, rev: number, cards: readonly DisplayCard[]): DisplayScene {
  const { gesture: _gesture, ...cue } = RESTING_CUE;
  return { epoch, rev, cue, expressive: true, cards: [...cards], status: { rev, muted: false, quiet: false } };
}

/** Whether a screen can be shown an approval card and has something to touch it with: else its touch is not checked. */
export const touchesCards = (capabilities: DisplayCapabilities): boolean =>
  capabilities.catalog.includes("card.approval") && (capabilities.pointer !== "none" || capabilities.buttons > 0);

/** A touch's input, as the report says it. */
const touched = (input: DisplayInput) =>
  `${input.action} on ${input.cardId ?? "the screen"} at rev ${String(input.rev)}${input.heldMs === undefined ? "" : `, held ${String(input.heldMs)} ms`}`;

export async function checkDisplay(path: string, options: DisplayCheckOptions = {}): Promise<DisplayReport> {
  const say = options.say ?? (() => {});
  const answerMs = options.answerMs ?? DEFAULT_ANSWER_MS;
  const touchMs = options.touchMs ?? DEFAULT_TOUCH_MS;
  const checks: DisplayCheck[] = [];
  const { session, listen, handshake, greet } = await openCheckSession(path, options.baud, "the screen");
  let beats: ReturnType<typeof setInterval> | undefined;
  let beatNumber = 0;
  const report = (display?: DisplayReport["display"]): DisplayReport => ({
    path,
    ...(display === undefined ? {} : { display }),
    checks,
    ok: checks.every((check) => check.result !== "fail"),
  });
  const stopBeats = () => {
    if (beats !== undefined) clearInterval(beats);
    beats = undefined;
  };
  try {
    // 1. The handshake: version 4, with a screen.
    say("saying hello");
    const greeted = await greet(HANDSHAKE_MS);
    if ("missed" in greeted) {
      checks.push({ name: "handshake", result: "fail", detail: greeted.missed });
      return report();
    }
    const { hello, ms: helloMs } = greeted;
    if (hello.version < 4 || hello.display === undefined) {
      checks.push({
        name: "handshake",
        result: "fail",
        detail: `version ${String(hello.version)}${hello.display === undefined ? ", naming no screen" : ""}: a screen speaks version 4 and names itself in its hello`,
      });
      return report();
    }
    session.version = Math.min(hello.version, MOTION_PROTOCOL_VERSION);
    const capabilities = hello.display;
    const display = { version: hello.version, capabilities };
    checks.push({
      name: "handshake",
      result: "pass",
      detail: `version ${String(hello.version)}, a ${String(capabilities.width)}×${String(capabilities.height)} ${capabilities.shape} screen, answered in ${String(helloMs)} ms`,
      ms: helloMs,
    });
    const beatMs = motionBeatMs(hello.deadmanMs);
    const beat = () => {
      beatNumber += 1;
      send(session, { type: "beat", n: beatNumber });
    };
    const startBeats = () => {
      stopBeats();
      beat();
      beats = setInterval(beat, beatMs);
    };
    startBeats();
    const lost = (name: DisplayCheckName) => {
      checks.push({ name, result: "fail", detail: "the line closed during this check" });
      return report(display);
    };
    /** Whether anyone has answered an ask yet: until then, no answer says nothing of the screen. */
    let someoneThere = false;
    /** The rev each card was sent at, and the highest rev sent: what a touch on it may name. */
    const cardRevs = new Map<string, number>();
    let highestRev = 0;
    const showCard = (shown: DisplayCard) => {
      cardRevs.set(shown.cardId, shown.rev);
      highestRev = Math.max(highestRev, shown.rev);
      send(session, { type: "card", card: shown });
    };
    /** Asks the person, then does `then` (shows what they are to touch), and waits for the input `matches` takes. */
    const ask = async (
      line: string,
      what: DisplayCheckAsk,
      matches: (frame: ControllerMotionFrame) => frame is Extract<ControllerMotionFrame, { type: "input" }>,
      then?: () => void,
    ) => {
      const from = session.heard.length;
      say(line, what);
      then?.();
      const came = await next(session, matches, touchMs, from);
      if (came !== undefined) someoneThere = true;
      return came === undefined ? undefined : { input: came.frame.input, atMs: came.atMs };
    };

    // 2. A scene is taken: the board still answers a beat after it, and refuses nothing of it.
    let epoch = `check-${String(Date.now() % 1_000_000)}`;
    let rev = 1;
    const sceneFrom = session.heard.length;
    send(session, { type: "scene", scene: scene(epoch, rev, []) });
    const sceneSeq = session.seq;
    const answered = await next(session, isBeat, Math.max(answerMs, beatMs * 3), sceneFrom);
    if (session.closed) return lost("scene");
    const refusal = session.heard
      .slice(sceneFrom)
      .find(({ frame }) => frame.type === "error" && (frame.seq === undefined || frame.seq === sceneSeq));
    checks.push(
      refusal !== undefined
        ? {
            name: "scene",
            result: "fail",
            detail: `it refused the scene (${refusal.frame.type === "error" ? refusal.frame.error : "error"})`,
          }
        : answered === undefined
          ? {
              name: "scene",
              result: "fail",
              detail: `it answered no beat within ${String(Math.max(answerMs, beatMs * 3))} ms of the scene`,
            }
          : { name: "scene", result: "pass", detail: "it took the scene and still answers" },
    );

    const touchable = touchesCards(capabilities);
    const untouchable = (name: DisplayCheckName) =>
      checks.push({ name, result: "skipped", detail: "it shows no approval card, or has nothing to answer one with" });

    // 3. A frame at a rev already seen is dropped: a card at rev 3, then another for the same slot at rev 2.
    if (!touchable) untouchable("stale");
    else {
      rev = 3;
      showCard(card("check-fresh", rev, "Accept this card"));
      showCard(card("check-stale", rev - 1, "Stale: do not accept"));
      const came = await ask("accept the card shown on the screen", "accept", anyAccept);
      if (session.closed) return lost("stale");
      checks.push(
        came === undefined
          ? { name: "stale", result: "skipped", detail: `no one accepted a card within ${String(touchMs / 1000)} s` }
          : came.input.cardId === "check-fresh"
            ? {
                name: "stale",
                result: "pass",
                detail: `it kept the card at rev ${String(rev)} and dropped the one at rev ${String(rev - 1)}`,
              }
            : { name: "stale", result: "fail", detail: `it showed a frame at a rev it had seen: ${touched(came.input)}` },
      );
    }

    // 4. A card is not answered before it is armed.
    if (!touchable) untouchable("arming");
    else {
      rev += 1;
      let sentAt = performance.now();
      // The person is told first, so their first tap comes while the card is still arming.
      const came = await ask(
        "tap accept on the new card at once, and keep tapping until it takes",
        "accept-at-once",
        answers("check-armed"),
        () => {
          sentAt = performance.now();
          showCard(card("check-armed", rev, "Tap at once", { armMs: ARMING_CHECK_MS }));
        },
      );
      if (session.closed) return lost("arming");
      const afterMs = came === undefined ? undefined : round(came.atMs - sentAt);
      checks.push(
        came === undefined || afterMs === undefined
          ? { name: "arming", result: "skipped", detail: `no one accepted the card within ${String(touchMs / 1000)} s` }
          : afterMs >= ARMING_CHECK_MS
            ? {
                name: "arming",
                result: "pass",
                detail: `accepted ${String(afterMs)} ms after it was sent, armed for ${String(ARMING_CHECK_MS)} ms`,
                ms: afterMs,
              }
            : {
                name: "arming",
                result: "fail",
                detail: `accepted ${String(afterMs)} ms after it was sent, before its ${String(ARMING_CHECK_MS)} ms arming`,
                ms: afterMs,
              },
      );
    }

    // 5. A hold card is accepted only when held.
    if (!touchable) untouchable("hold");
    else {
      rev += 1;
      showCard(card("check-hold", rev, "Hold to accept", { confirm: "hold" }));
      const came = await ask("tap the card briefly, then press and hold it", "tap-then-hold", answers("check-hold"));
      if (session.closed) return lost("hold");
      const held = came?.input.heldMs;
      checks.push(
        came === undefined
          ? { name: "hold", result: "skipped", detail: `no one accepted the card within ${String(touchMs / 1000)} s` }
          : held !== undefined && held >= DISPLAY_HOLD_MS
            ? { name: "hold", result: "pass", detail: `accepted when held ${String(held)} ms, not on a tap` }
            : {
                name: "hold",
                result: "fail",
                detail: `accepted a hold card ${held === undefined ? "with no hold" : `held ${String(held)} ms`}: it needs ${String(DISPLAY_HOLD_MS)} ms`,
              },
      );
    }

    // 6. Each touch names the rev it was made against: no lower than its card's, no higher than any sent.
    if (!touchable) untouchable("rev");
    else {
      const touches = session.heard.flatMap(({ frame }) => {
        const cardRev = frame.type === "input" && frame.input.cardId !== undefined ? cardRevs.get(frame.input.cardId) : undefined;
        return frame.type === "input" && cardRev !== undefined ? [{ input: frame.input, cardRev }] : [];
      });
      const wrong = touches.find(({ input, cardRev }) => input.rev < cardRev || input.rev > highestRev);
      checks.push(
        touches.length === 0
          ? { name: "rev", result: "skipped", detail: "no one touched a card, so no touch named a rev" }
          : wrong === undefined
            ? {
                name: "rev",
                result: "pass",
                detail: `each of ${String(touches.length)} touches named the rev its card was shown at, or later`,
              }
            : {
                name: "rev",
                result: "fail",
                detail: `${touched(wrong.input)}, but its card was shown at rev ${String(wrong.cardRev)} and the latest sent was ${String(highestRev)}`,
              },
      );
    }

    // 7. What ran out is gone: a card of two seconds is not answered after them.
    if (!touchable) untouchable("expiry");
    else {
      rev += 1;
      showCard(card("check-expiry", rev, "Gone in two seconds", { ttlMs: EXPIRY_CARD_MS }));
      say("a card shows for two seconds: leave it");
      await sleep(EXPIRY_CARD_MS + EXPIRY_PAST_MS);
      const came = await ask("tap the card if one is still shown", "tap-if-shown", answers("check-expiry"));
      if (session.closed) return lost("expiry");
      checks.push(
        came === undefined && !someoneThere
          ? { name: "expiry", result: "skipped", detail: "no one answered any card, so no answer here says nothing" }
          : came === undefined
            ? { name: "expiry", result: "pass", detail: "nothing answered the card once it ran out" }
            : { name: "expiry", result: "fail", detail: `it still showed a card that ran out: ${touched(came.input)}` },
      );
    }

    // 8. Silence is shown: the owner stops beating past the liveness time.
    say("the owner falls silent");
    stopBeats();
    await sleep(DISPLAY_LIVENESS_MS + EXPIRY_PAST_MS);
    const lostOwner = await ask("tap the screen if it shows that it lost the owner", "tap-if-lost", isInput);
    if (session.closed) return lost("silence");
    checks.push(
      lostOwner === undefined && !someoneThere
        ? { name: "silence", result: "skipped", detail: `no one said within ${String(touchMs / 1000)} s that it showed it lost the owner` }
        : lostOwner === undefined
          ? {
              name: "silence",
              result: "fail",
              detail: `after ${String(DISPLAY_LIVENESS_MS / 1000)} s of silence the person at it saw nothing say it lost the owner`,
            }
          : {
              name: "silence",
              result: "pass",
              detail: `after ${String(DISPLAY_LIVENESS_MS / 1000)} s of silence it showed it lost the owner`,
            },
    );
    startBeats();

    // 9. A reconnect: the line again, hello again, and a new epoch's scene taken from rev 1.
    // A card left up from before: a screen that keeps the old scene still shows it.
    if (touchable) {
      rev += 1;
      showCard(card("check-before", rev, "From before the reconnect"));
      // It must reach the screen before the line closes, or a screen that keeps the old scene shows nothing to touch:
      // a line closed at once may drop what is still being written (a Windows pipe does). A beat right behind the
      // card, answered, says it was read.
      beat();
      const readBy = beatNumber;
      await next(
        session,
        (frame): frame is Extract<ControllerMotionFrame, { type: "beat" }> => isBeat(frame) && frame.n === readBy,
        Math.max(answerMs, beatMs * 3),
      );
      if (session.closed) return lost("reconnect");
    }
    say("opening the line again");
    stopBeats();
    session.line.destroy();
    try {
      session.line = await openCheckLine(path, options.baud, "the screen");
    } catch (error) {
      checks.push({ name: "reconnect", result: "fail", detail: `the line could not be opened again: ${errorMessage(error)}` });
      return report(display);
    }
    session.closed = false;
    session.version = 1;
    listen(session.line);
    const helloAgain = await handshake(HANDSHAKE_MS);
    if (helloAgain === undefined || !isHello(helloAgain.frame)) {
      checks.push({ name: "reconnect", result: "fail", detail: "it said no hello on the line opened again" });
      return report(display);
    }
    session.version = Math.min(helloAgain.frame.version, MOTION_PROTOCOL_VERSION);
    epoch = `${epoch}b`;
    rev = 1;
    const cards = touchable ? [card("check-again", rev, "Accept after the reconnect")] : [];
    send(session, { type: "scene", scene: scene(epoch, rev, cards) });
    // A beat right behind the scene: its answer says the scene was read, timed from the hello.
    startBeats();
    const takenBy = beatNumber;
    const beatAgain = await next(
      session,
      (frame): frame is Extract<ControllerMotionFrame, { type: "beat" }> => isBeat(frame) && frame.n === takenBy,
      Math.max(answerMs, beatMs * 3),
    );
    if (session.closed) return lost("reconnect");
    if (beatAgain === undefined) {
      checks.push({ name: "reconnect", result: "fail", detail: "it answered no beat after the new scene" });
      return report(display);
    }
    const reconnectMs = round(beatAgain.atMs - helloAgain.atMs);
    if (reconnectMs > DISPLAY_RECONNECT_TARGET_MS)
      checks.push({
        name: "reconnect",
        result: "fail",
        detail: `it took the new scene ${String(reconnectMs)} ms after its hello, past the ${String(DISPLAY_RECONNECT_TARGET_MS)} ms target`,
        ms: reconnectMs,
      });
    else if (!touchable)
      checks.push({
        name: "reconnect",
        result: "pass",
        detail: `it said hello again and took the new scene ${String(reconnectMs)} ms after it`,
        ms: reconnectMs,
      });
    else {
      const came = await ask("accept the card shown on the screen", "accept", anyAccept);
      if (session.closed) return lost("reconnect");
      checks.push(
        came === undefined
          ? { name: "reconnect", result: "skipped", detail: `no one accepted a card within ${String(touchMs / 1000)} s` }
          : came.input.cardId === "check-again"
            ? {
                name: "reconnect",
                result: "pass",
                detail: `it took the new epoch's scene from rev 1, ${String(reconnectMs)} ms after its hello`,
                ms: reconnectMs,
              }
            : { name: "reconnect", result: "fail", detail: `it kept the old scene: ${touched(came.input)}`, ms: reconnectMs },
      );
    }
    return report(display);
  } finally {
    stopBeats();
    session.line.destroy();
  }
}

/** The report as `tavi device check-display` prints it: one line a check, then the verdict. */
export function displayReportText(report: DisplayReport): string {
  const lines = [`Screen at ${report.path}`];
  if (report.display !== undefined) {
    const { version, capabilities } = report.display;
    lines.push(
      `  version ${String(version)}; ${String(capabilities.width)}×${String(capabilities.height)} ${capabilities.shape}, ${capabilities.color}, ${capabilities.update} updates, pointer ${capabilities.pointer}; shows ${capabilities.catalog.join(", ")}`,
    );
  }
  lines.push(...checkLines(report.checks));
  lines.push(report.ok ? "It conforms." : "It does not conform: see FAIL above.");
  return lines.join("\n");
}

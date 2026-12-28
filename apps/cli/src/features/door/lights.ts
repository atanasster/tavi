import type { EmbodimentLifecycle } from "@tavi/contracts";

import type { EarsSeen } from "./ears.js";
import type { ReplySeen } from "./replies.js";

/**
 * What the lights of a device's boards show: what the door sees of what its people say and ask, since the owner says
 * nothing of the kind to a device served by name.
 */

/** How long the end of a reply is still shown: an answer that came at once is seen to have come. */
const REPLY_SEEN_MS = 1_500;
/** How long words that went nowhere are shown to have. */
const REFUSAL_SEEN_MS = 3_000;

/** What a question's reply is at, and whether any of it came. */
interface Going {
  readonly at: "thinks" | "comes" | "waits";
  readonly came: boolean;
}

/** One device's lights. */
export interface BoardLights {
  /** What became of `question`, or of its reply. */
  readonly saw: (question: object, seen: ReplySeen) => void;
  /** What became of a `turn` of what is said at its boards. */
  readonly hears: (turn: object, seen: EarsSeen) => void;
  /** Whether its speakers say something. */
  readonly sounds: (on: boolean) => void;
  /** Whether a timer rings. It is shown between its chimes too: a press then is meant to stop it, and a board that shows its pages has presses of its own. */
  readonly rings: (on: boolean) => void;
  readonly now: () => EmbodimentLifecycle;
  readonly close: () => void;
}

/** `show` is told what to show each time it is another. */
export function boardLights(show: (cue: EmbodimentLifecycle) => void): BoardLights {
  /** Each question whose reply has not ended. */
  const open = new Map<object, Going>();
  /** Each turn that is listened to, or whose words are made out. */
  const turns = new Map<object, "listens" | "makes-out">();
  let speaks = false;
  let ringing = false;
  /** What is shown for a while, whatever is open. */
  let passing: EmbodimentLifecycle | undefined;
  let passes: NodeJS.Timeout | undefined;
  let shown: EmbodimentLifecycle = "idle";
  let closed = false;

  const now = (): EmbodimentLifecycle => {
    const heard = [...turns.values()];
    // Whoever holds a button down is to see that it hears.
    if (heard.includes("listens")) return "listening";
    if (passing !== undefined) return passing;
    if (speaks || ringing) return "speaking";
    const replies = [...open.values()].map(({ at }) => at);
    if (replies.includes("comes")) return "speaking";
    // A turn that waits for the person thinks about nothing.
    return replies.includes("thinks") || heard.length > 0 ? "thinking" : "idle";
  };
  const change = (): void => {
    const next = now();
    if (next === shown) return;
    shown = next;
    show(next);
  };
  const pass = (cue: EmbodimentLifecycle | undefined, forMs = 0): void => {
    clearTimeout(passes);
    passing = cue;
    if (cue === undefined) return;
    passes = setTimeout(() => {
      passing = undefined;
      change();
    }, forMs);
    passes.unref();
  };

  return {
    saw: (question, seen) => {
      if (closed) return;
      const going = open.get(question);
      if (seen.type === "waits") {
        // What was said till then was the question to the person, and not yet the answer.
        if (going !== undefined) open.set(question, seen.on ? { ...going, at: "waits" } : { at: "thinks", came: false });
        return change();
      }
      pass(undefined);
      if (seen.type === "said") {
        if (seen.result === "turn" || seen.result === "answered") open.set(question, { at: "thinks", came: false });
        else if (seen.result === "muted") pass("muted", REFUSAL_SEEN_MS);
        else if (seen.result === "failed") pass("error", REFUSAL_SEEN_MS);
      } else if (seen.last) {
        open.delete(question);
        // A turn that ended with nothing said has no reply to show.
        if (going?.came === true) pass("speaking", REPLY_SEEN_MS);
      } else if (going !== undefined) open.set(question, { at: going.at === "waits" ? "waits" : "comes", came: true });
      change();
    },
    hears: (turn, seen) => {
      if (closed) return;
      if (seen === "listens" || seen === "makes-out") {
        turns.set(turn, seen);
        pass(undefined);
      } else {
        turns.delete(turn);
        if (seen !== "over") pass(seen === "muted" ? "muted" : "error", REFUSAL_SEEN_MS);
      }
      change();
    },
    sounds: (on) => {
      if (closed) return;
      speaks = on;
      change();
    },
    rings: (on) => {
      if (closed) return;
      ringing = on;
      change();
    },
    now,
    close: () => {
      closed = true;
      clearTimeout(passes);
    },
  };
}

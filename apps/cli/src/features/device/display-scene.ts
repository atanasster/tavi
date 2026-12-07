import type {
  DisplayCaption,
  DisplayCard,
  DisplayFrame,
  DisplayPrefs,
  DisplayScene,
  DisplayStatus,
  EmbodimentCue,
  EmbodimentGaze,
} from "@tavi/contracts";
import { type LearnedDisplayPreferences, RESTING_CUE } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import type { EmbodimentOutput } from "./embodiment.js";

/**
 * The device's scene: what every screen shows, kept once by the owner. A pure reducer, as `reduceEmbodiment` is: an
 * event in, the next scene and the frames that changed out, with no timer of its own. What lasts (a caption, a card)
 * ends at a time read from the events' own monotonic clock (`atMs`): the first event at or past it clears it.
 *
 * `epoch` is new at each owner start; `rev` counts up once with every frame, so a screen drops a frame at or below the
 * last rev it saw. A frame is `private` when it carries the person's own words or a message's body: the hub keeps it
 * from a screen a room may read.
 */
export type DisplaySceneEvent =
  /** What the embodiment arbiter told its bodies: a cue, where to attend, whether to move on its own, the voice. */
  | { readonly kind: "embodiment"; readonly atMs: number; readonly output: EmbodimentOutput }
  | {
      readonly kind: "caption";
      readonly atMs: number;
      readonly speaker: DisplayCaption["speaker"];
      readonly text: string;
      readonly lang: Locale;
      readonly final: boolean;
      readonly ttlMs: number;
      readonly chunkId?: string;
      /** The person's own words, or a message's body. */
      readonly private?: boolean;
    }
  | { readonly kind: "clearCaption"; readonly atMs: number }
  /** A card for its slot, replacing the one there; an approval's names the approval row it answers, kept on the owner. */
  | {
      readonly kind: "card";
      readonly atMs: number;
      readonly card: Omit<DisplayCard, "rev">;
      readonly private?: boolean;
      readonly approvalId?: string;
    }
  | { readonly kind: "clearCard"; readonly atMs: number; readonly cardId: string }
  | { readonly kind: "status"; readonly atMs: number; readonly muted: boolean; readonly quiet: boolean; readonly timerEndsAtMs?: number }
  /** What approved preferences ask of the screens now (`learnedDisplayPreferences`): sent when it changes. */
  | { readonly kind: "prefs"; readonly atMs: number; readonly prefs: LearnedDisplayPreferences }
  /** Nothing happened but time: what ran out is cleared. */
  | { readonly kind: "tick"; readonly atMs: number };

interface Lasting<Shown> {
  readonly shown: Shown;
  /** The rev it was sent at, and when, on the events' clock. */
  readonly rev: number;
  readonly sentAtMs: number;
  readonly endsAtMs: number;
  readonly private: boolean;
  /** An approval card's approval row: never sent to a screen. */
  readonly approvalId?: string;
}

export interface DisplaySceneState {
  readonly epoch: string;
  readonly rev: number;
  /** The cue's levels: a gesture is an event, never kept. */
  readonly cue: EmbodimentCue;
  readonly expressive: boolean;
  readonly gaze?: EmbodimentGaze;
  readonly caption?: Lasting<Omit<DisplayCaption, "rev" | "ttlMs">>;
  readonly cards: readonly Lasting<Omit<DisplayCard, "rev" | "ttlMs">>[];
  readonly status?: { readonly muted: boolean; readonly quiet: boolean; readonly timerEndsAtMs?: number };
  /** Absent until a preference is approved. */
  readonly prefs?: LearnedDisplayPreferences;
}

/** A frame the scene sends, and whether it is private (`DisplaySceneEvent`). */
export interface SceneFrame {
  readonly frame: DisplayFrame;
  readonly private: boolean;
}

export function initialDisplayScene(epoch: string): DisplaySceneState {
  return { epoch, rev: 0, cue: RESTING_CUE, expressive: true, cards: [] };
}

const remaining = (endsAtMs: number, atMs: number) => Math.max(1, Math.round(endsAtMs - atMs));

function statusAt(status: NonNullable<DisplaySceneState["status"]>, rev: number, atMs: number): DisplayStatus {
  return {
    rev,
    muted: status.muted,
    quiet: status.quiet,
    ...(status.timerEndsAtMs === undefined || status.timerEndsAtMs <= atMs
      ? {}
      : { timer: { endsInMs: Math.round(status.timerEndsAtMs - atMs) } }),
  };
}

/**
 * The whole scene at `atMs`, as a screen is given it on attach or after a reconnect; `shown` decides what of it the
 * screen may see (private parts left out). Never a gesture or speech already past.
 */
export function sceneOf(state: DisplaySceneState, atMs: number, shown: (isPrivate: boolean) => boolean = () => true): DisplayScene {
  const caption = state.caption !== undefined && state.caption.endsAtMs > atMs && shown(state.caption.private) ? state.caption : undefined;
  const { gesture: _gesture, ...cue } = state.cue;
  return {
    epoch: state.epoch,
    rev: state.rev,
    cue,
    expressive: state.expressive,
    ...(state.gaze === undefined ? {} : { gaze: state.gaze }),
    ...(caption === undefined ? {} : { caption: { ...caption.shown, rev: state.rev, ttlMs: remaining(caption.endsAtMs, atMs) } }),
    cards: state.cards
      .filter((card) => card.endsAtMs > atMs && shown(card.private))
      .map((card) => ({ ...card.shown, rev: state.rev, ttlMs: remaining(card.endsAtMs, atMs) })),
    ...(state.status === undefined ? {} : { status: statusAt(state.status, state.rev, atMs) }),
    ...(state.prefs === undefined ? {} : { prefs: prefsAt(state.prefs, state.rev) }),
  };
}

/**
 * The preferences as the scene sends them, before they are fitted to a screen: `textPx` is the smallest size learned,
 * which `fitToSink` turns into one of the screen's own sizes.
 */
function prefsAt(prefs: LearnedDisplayPreferences, rev: number): DisplayPrefs {
  return {
    rev,
    ...(prefs.textMinPx === undefined ? {} : { textPx: prefs.textMinPx }),
    ...(prefs.nightMaxBacklightPct === undefined ? {} : { nightMaxBacklightPct: prefs.nightMaxBacklightPct }),
  };
}

/** One event: the next scene, and the frames that changed, each at its own rev. */
export function reduceDisplayScene(
  state: DisplaySceneState,
  event: DisplaySceneEvent,
): { readonly state: DisplaySceneState; readonly frames: readonly SceneFrame[] } {
  let next = state;
  const frames: SceneFrame[] = [];
  /** Sends `make(rev)` at the next rev, and answers that rev. */
  const send = (make: (rev: number) => DisplayFrame, isPrivate = false): number => {
    next = { ...next, rev: next.rev + 1 };
    frames.push({ frame: make(next.rev), private: isPrivate });
    return next.rev;
  };
  const { atMs } = event;

  // What ran out by now goes first, whatever the event: the screen removes it itself too, so this only keeps the
  // owner's scene the same as the screens'.
  if (next.caption !== undefined && next.caption.endsAtMs <= atMs) next = withoutCaption(next);
  const lasting = next.cards.filter((card) => card.endsAtMs > atMs);
  if (lasting.length !== next.cards.length) next = { ...next, cards: lasting };

  switch (event.kind) {
    case "embodiment": {
      const output = event.output;
      if (output.kind === "cue") {
        const { gesture: _gesture, ...level } = output.cue;
        next = { ...next, cue: level };
        send((rev) => ({ type: "cue", rev, cue: output.cue, expressive: next.expressive }));
      } else if (output.kind === "expressive") {
        if (output.on !== next.expressive) {
          next = { ...next, expressive: output.on };
          send((rev) => ({ type: "cue", rev, cue: next.cue, expressive: output.on }));
        }
      } else if (output.kind === "attend") {
        next = { ...next, gaze: output.gaze };
        send((rev) => ({ type: "attend", rev, gaze: output.gaze }));
      } else send((rev) => ({ type: "speech", rev, track: output.track }));
      break;
    }
    case "caption": {
      const shown = {
        speaker: event.speaker,
        text: event.text,
        lang: event.lang,
        final: event.final,
        ...(event.chunkId === undefined ? {} : { chunkId: event.chunkId }),
      };
      const isPrivate = event.private === true;
      const rev = send((at) => ({ type: "caption", caption: { ...shown, rev: at, ttlMs: event.ttlMs } }), isPrivate);
      next = { ...next, caption: { shown, rev, sentAtMs: atMs, endsAtMs: atMs + event.ttlMs, private: isPrivate } };
      break;
    }
    case "clearCaption":
      if (next.caption !== undefined) {
        next = withoutCaption(next);
        send((rev) => ({ type: "clear", clear: { rev, what: "caption" } }));
      }
      break;
    case "card": {
      // Content from outside never takes the approval slot, and only an approval is put there.
      if ((event.card.slot === "approval") !== (event.card.kind === "approval") || (event.card.slot === "approval" && event.card.tainted))
        break;
      const { ttlMs, ...shown } = event.card;
      const isPrivate = event.private === true;
      const rev = send((at) => ({ type: "card", card: { ...event.card, rev: at } }), isPrivate);
      next = {
        ...next,
        cards: [
          ...next.cards.filter((card) => card.shown.slot !== shown.slot),
          {
            shown,
            rev,
            sentAtMs: atMs,
            endsAtMs: atMs + ttlMs,
            private: isPrivate,
            ...(event.approvalId === undefined ? {} : { approvalId: event.approvalId }),
          },
        ],
      };
      break;
    }
    case "clearCard":
      if (next.cards.some((card) => card.shown.cardId === event.cardId)) {
        next = { ...next, cards: next.cards.filter((card) => card.shown.cardId !== event.cardId) };
        send((rev) => ({ type: "clear", clear: { rev, what: "card", cardId: event.cardId } }));
      }
      break;
    case "status": {
      const status = {
        muted: event.muted,
        quiet: event.quiet,
        ...(event.timerEndsAtMs === undefined ? {} : { timerEndsAtMs: event.timerEndsAtMs }),
      };
      if (JSON.stringify(status) !== JSON.stringify(next.status)) {
        next = { ...next, status };
        send((rev) => ({ type: "status", status: statusAt(status, rev, atMs) }));
      }
      break;
    }
    case "prefs":
      if (JSON.stringify(event.prefs) !== JSON.stringify(next.prefs ?? {})) {
        const textChanged = event.prefs.textMinPx !== next.prefs?.textMinPx;
        next = { ...next, prefs: event.prefs };
        send((rev) => ({ type: "prefs", prefs: prefsAt(event.prefs, rev) }));
        // A caption on the screens now is sent again, so each cuts it to the grid of its new size.
        const shown = next.caption;
        if (textChanged && shown !== undefined) {
          const ttlMs = remaining(shown.endsAtMs, atMs);
          const rev = send((at) => ({ type: "caption", caption: { ...shown.shown, rev: at, ttlMs } }), shown.private);
          next = { ...next, caption: { ...shown, rev, sentAtMs: atMs } };
        }
      }
      break;
    case "tick":
      break;
  }
  return { state: next, frames };
}

function withoutCaption(state: DisplaySceneState): DisplaySceneState {
  const { caption: _caption, ...rest } = state;
  return rest;
}

/** The card `cardId` as it is shown at `atMs`, with the rev and time it was sent at; none once gone or run out. */
export function shownCard(state: DisplaySceneState, cardId: string, atMs: number): DisplaySceneState["cards"][number] | undefined {
  return state.cards.find((card) => card.shown.cardId === cardId && card.endsAtMs > atMs);
}

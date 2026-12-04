import type {
  DisplayCaption,
  DisplayCapabilities,
  DisplayCard,
  DisplayInput,
  DisplayLanServerMessage,
  DisplayStatus,
  EmbodimentCue,
} from "@tavi/contracts";
import { type FaceInputs, faceMarks } from "@tavi/contracts/face";

/**
 * The page's screen, as the rules every screen keeps say (DEVICE.md, "A screen"): a frame at a `rev` already seen in
 * its epoch is dropped; a scene of a new epoch starts its revs again; a caption and a card go when their lifetime runs
 * out; a card cannot be answered before it is armed. Pure, so it is tested without a page: `take` applies what the
 * owner said at a time, and returns what the face is to be told.
 */
export const DISPLAY_SOCKET_PATH = "/display/socket";
/** `DISPLAY_LIVENESS_MS`, written here so the page imports none of the contracts' schemas: the owner beats faster. */
export const LIVENESS_MS = 3_000;

export interface ShownCard {
  readonly card: DisplayCard;
  /** When it was shown, by the page's clock. */
  readonly shownAt: number;
}

export interface ScreenState {
  readonly epoch?: string;
  readonly rev: number;
  readonly cue: EmbodimentCue;
  readonly caption?: { readonly caption: DisplayCaption; readonly until: number } | undefined;
  readonly cards: readonly ShownCard[];
  /** The marks beside the face, and when they came: a timer counts down from then. */
  readonly status?: { readonly status: DisplayStatus; readonly at: number } | undefined;
  /** Paired as, once it is. */
  readonly name?: string;
}

export const INITIAL_SCREEN: ScreenState = { rev: -1, cue: { lifecycle: "idle", affect: { expression: "neutral" } }, cards: [] };

export interface Taken {
  readonly state: ScreenState;
  /** What the face is told: only what changed. */
  readonly face: FaceInputs;
}

const fresh = (state: ScreenState, rev: number): boolean => rev > state.rev;
const withCard = (cards: readonly ShownCard[], card: DisplayCard, at: number): ShownCard[] => [
  ...cards.filter((shown) => shown.card.slot !== card.slot),
  { card, shownAt: at },
];

/** A frame or a word from the owner, at `at`. */
export function take(state: ScreenState, message: DisplayLanServerMessage, at: number): Taken {
  switch (message.type) {
    case "paired":
    case "attached":
      return { state: { ...state, name: message.name }, face: {} };
    case "scene": {
      const { scene } = message;
      const sameEpoch = scene.epoch === state.epoch;
      if (sameEpoch && !fresh(state, scene.rev)) return { state, face: {} };
      return {
        state: {
          ...state,
          epoch: scene.epoch,
          rev: scene.rev,
          cue: scene.cue,
          cards: scene.cards.map((card) => ({ card, shownAt: at })),
          ...(scene.caption === undefined
            ? { caption: undefined }
            : { caption: { caption: scene.caption, until: at + scene.caption.ttlMs } }),
          // A scene is the whole of it: one without marks has none.
          status: scene.status === undefined ? undefined : { status: scene.status, at },
        },
        face: { cue: scene.cue, expressive: scene.expressive, ...(scene.gaze === undefined ? {} : { gaze: scene.gaze }) },
      };
    }
    case "cue":
      if (!fresh(state, message.rev)) return { state, face: {} };
      return { state: { ...state, rev: message.rev, cue: message.cue }, face: { cue: message.cue, expressive: message.expressive } };
    case "attend":
      if (!fresh(state, message.rev)) return { state, face: {} };
      return { state: { ...state, rev: message.rev }, face: { gaze: message.gaze } };
    case "speech":
      if (!fresh(state, message.rev)) return { state, face: {} };
      return { state: { ...state, rev: message.rev }, face: { speech: message.track } };
    case "caption":
      if (!fresh(state, message.caption.rev)) return { state, face: {} };
      return {
        state: { ...state, rev: message.caption.rev, caption: { caption: message.caption, until: at + message.caption.ttlMs } },
        face: {},
      };
    case "card":
      if (!fresh(state, message.card.rev)) return { state, face: {} };
      return { state: { ...state, rev: message.card.rev, cards: withCard(state.cards, message.card, at) }, face: {} };
    case "status":
      if (!fresh(state, message.status.rev)) return { state, face: {} };
      return { state: { ...state, rev: message.status.rev, status: { status: message.status, at } }, face: {} };
    case "clear": {
      const { clear } = message;
      if (!fresh(state, clear.rev)) return { state, face: {} };
      const cards =
        clear.what === "caption"
          ? state.cards
          : state.cards.filter((shown) => clear.what === "card" && clear.cardId !== undefined && shown.card.cardId !== clear.cardId);
      return {
        state: { ...state, rev: clear.rev, cards, ...(clear.what === "card" ? {} : { caption: undefined }) },
        face: {},
      };
    }
    default:
      return { state, face: {} };
  }
}

const ASLEEP: EmbodimentCue = { lifecycle: "asleep", affect: { expression: "neutral" } };

/**
 * The owner is gone: the face sleeps and holds still until a new scene, so it never looks alive while nothing is heard
 * (rule 6).
 */
export function disconnected(state: ScreenState): Taken {
  return { state: { ...state, cue: ASLEEP }, face: { cue: ASLEEP, expressive: false } };
}

/** What the face is told on a frame: what changed since the last one, and whether reduced motion is asked for now. */
export function frameInputs(pending: FaceInputs, reducedMotion: boolean | undefined): FaceInputs {
  return reducedMotion === undefined ? pending : { ...pending, reducedMotion };
}

/** The words of the marks beside the face, in the page's language. */
export interface MarkWords {
  readonly muted: string;
  readonly error: string;
  readonly asleep: string;
  readonly quiet: string;
  readonly minutes: (count: number) => string;
}

/** The marks beside the face at `at`: each once, a timer counting down from when it came, and gone when it ends. */
export function marksOf(state: ScreenState, at: number, words: MarkWords): string[] {
  const status = state.status?.status;
  const left = status?.timer === undefined || state.status === undefined ? 0 : state.status.at + status.timer.endsInMs - at;
  const marks = [
    ...faceMarks(state.cue.lifecycle).map((mark) => words[mark]),
    ...(status?.muted === true ? [words.muted] : []),
    ...(status?.quiet === true ? [words.quiet] : []),
    ...(left > 0 ? [`⏱ ${words.minutes(Math.ceil(left / 60_000))}`] : []),
  ];
  return [...new Set(marks)];
}

/** What has run out by `at`: a caption and cards past their lifetime are gone. */
export function expire(state: ScreenState, at: number): ScreenState {
  const caption = state.caption !== undefined && state.caption.until <= at ? undefined : state.caption;
  const cards = state.cards.filter((shown) => shown.shownAt + shown.card.ttlMs > at);
  return caption === state.caption && cards.length === state.cards.length ? state : { ...state, caption, cards };
}

/** Whether a card may be answered at `at`: not before it is armed, so a tap meant for what was there does not land. */
export function armed(shown: ShownCard, at: number): boolean {
  return at - shown.shownAt >= shown.card.armMs;
}

let inputs = 0;
/** A person's touch, made against the rev the screen shows. */
export function inputOf(state: ScreenState, fields: Omit<DisplayInput, "inputId" | "rev">): DisplayInput {
  inputs += 1;
  return { inputId: `p${Date.now().toString(36)}${inputs.toString(36)}`, rev: Math.max(0, state.rev), ...fields };
}

/** A tap on the face: it stops the agent while it thinks or speaks, and wakes it otherwise. */
export function faceTap(state: ScreenState): "stop" | "wake" {
  return state.cue.lifecycle === "thinking" || state.cue.lifecycle === "speaking" ? "stop" : "wake";
}

/** What this page can show, from the window it has: a touch panel that draws the face, with Latin and Cyrillic. */
export function pageCapabilities(width: number, height: number, reducedMotion: boolean): DisplayCapabilities {
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, Math.round(value)));
  return {
    catalog: ["face", "caption", "card.choice", "card.message", "status"],
    face: "procedural",
    width: clamp(width, 64, 4096),
    height: clamp(height, 64, 4096),
    shape: "rect",
    color: "rgb888",
    update: "fast",
    pointer: "coarse",
    buttons: 0,
    text: { scripts: ["latin", "cyrillic"], lines: 3, columns: clamp(width / 18, 12, 80) },
    ...(reducedMotion ? { reducedMotion: true } : {}),
  };
}

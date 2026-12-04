import { DISPLAY_LAN_PATH, DISPLAY_LIVENESS_MS, type DisplayCard, DisplayCapabilitiesSchema, type DisplayScene } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  armed,
  DISPLAY_SOCKET_PATH,
  disconnected,
  expire,
  faceTap,
  frameInputs,
  INITIAL_SCREEN,
  inputOf,
  LIVENESS_MS,
  marksOf,
  pageCapabilities,
  take,
} from "../../../src/features/display/screen.js";

const scene = (rev: number, epoch = "e1", cards: DisplayCard[] = []): DisplayScene => ({
  epoch,
  rev,
  cue: { lifecycle: "idle", affect: { expression: "neutral" } },
  expressive: true,
  cards,
});
const question = (rev: number, cardId = "q1"): DisplayCard => ({
  rev,
  cardId,
  slot: "main",
  kind: "choice",
  title: "Which room?",
  choices: [
    { id: "a", label: "Kitchen" },
    { id: "b", label: "Hall" },
  ],
  confirm: "tap",
  armMs: 300,
  ttlMs: 10_000,
  tainted: false,
});

describe("the face page's screen", () => {
  it("connects where the owner's relay listens", () => {
    expect(DISPLAY_SOCKET_PATH).toBe(DISPLAY_LAN_PATH);
  });

  it("takes the owner as lost after the contract's liveness time, and a beat as changing nothing", () => {
    expect(LIVENESS_MS).toBe(DISPLAY_LIVENESS_MS);
    const state = take(INITIAL_SCREEN, { type: "scene", scene: scene(5) }, 0).state;
    expect(take(state, { type: "beat" }, 10)).toEqual({ state, face: {} });
  });

  it("drops a frame at a rev it has seen, and starts again with a new epoch's scene", () => {
    let state = take(INITIAL_SCREEN, { type: "scene", scene: scene(5) }, 0).state;
    const cue = { lifecycle: "thinking", affect: { expression: "neutral" } } as const;
    const late = take(state, { type: "cue", rev: 5, cue, expressive: true }, 10);
    expect(late.state).toBe(state);
    expect(late.face).toEqual({});
    const next = take(state, { type: "cue", rev: 6, cue, expressive: true }, 10);
    expect(next.state.cue.lifecycle).toBe("thinking");
    expect(next.face.cue).toEqual(cue);
    state = take(next.state, { type: "scene", scene: scene(1, "e2") }, 20).state;
    expect(state).toMatchObject({ epoch: "e2", rev: 1 });
  });

  it("lets a caption and a card go when they run out, and clears as it is told", () => {
    let state = take(INITIAL_SCREEN, { type: "scene", scene: scene(1, "e1", [question(1)]) }, 0).state;
    state = take(
      state,
      { type: "caption", caption: { rev: 2, speaker: "agent", text: "Hello.", lang: "en", final: true, ttlMs: 4_000 } },
      0,
    ).state;
    expect(expire(state, 3_999).caption?.caption.text).toBe("Hello.");
    expect(expire(state, 4_000).caption).toBeUndefined();
    expect(expire(state, 10_000).cards).toEqual([]);
    const cleared = take(state, { type: "clear", clear: { rev: 3, what: "card", cardId: "q1" } }, 0).state;
    expect(cleared.cards).toEqual([]);
    expect(cleared.caption?.caption.text).toBe("Hello.");
    expect(take(state, { type: "clear", clear: { rev: 3, what: "all" } }, 0).state).toMatchObject({ cards: [], caption: undefined });
  });

  it("does not take an answer before a card is armed", () => {
    const state = take(INITIAL_SCREEN, { type: "card", card: question(1) }, 1_000).state;
    const [shown] = state.cards;
    if (shown === undefined) throw new Error("no card");
    expect(armed(shown, 1_299)).toBe(false);
    expect(armed(shown, 1_300)).toBe(true);
    expect(inputOf(state, { action: "select", cardId: "q1", choiceId: "a" })).toMatchObject({ rev: 1, action: "select" });
  });

  it("stops the agent on a tap while it thinks or speaks, and wakes it otherwise", () => {
    expect(faceTap(INITIAL_SCREEN)).toBe("wake");
    expect(faceTap({ ...INITIAL_SCREEN, cue: { lifecycle: "speaking", affect: { expression: "happy" } } })).toBe("stop");
  });

  it("says what it can show as the owner reads it: no approval card, and stillness when asked", () => {
    const capabilities = pageCapabilities(1280, 800, true);
    expect(DisplayCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
    expect(capabilities.catalog).not.toContain("card.approval");
    expect(capabilities.reducedMotion).toBe(true);
    expect(DisplayCapabilitiesSchema.safeParse(pageCapabilities(10, 10, false)).success).toBe(true);
  });

  it("tells the face of reduced motion only when it is asked for, or changes", () => {
    expect(frameInputs({ expressive: false }, true)).toEqual({ expressive: false, reducedMotion: true });
    expect(frameInputs({}, false)).toEqual({ reducedMotion: false });
    expect(frameInputs({ expressive: true }, undefined)).toEqual({ expressive: true });
  });

  it("puts the face to sleep, still, once the owner is gone", () => {
    const awake = take(
      INITIAL_SCREEN,
      { type: "scene", scene: { ...scene(1), cue: { lifecycle: "speaking", affect: { expression: "happy" } } } },
      0,
    );
    const gone = disconnected(awake.state);
    expect(gone.state.cue.lifecycle).toBe("asleep");
    expect(gone.face).toMatchObject({ cue: { lifecycle: "asleep" }, expressive: false });
  });

  it("shows each mark once, in the page's words, and counts a timer down until it ends", () => {
    const words = {
      muted: "без звук",
      error: "грешка",
      asleep: "спи",
      quiet: "тихи часове",
      minutes: (count: number) => `${String(count)} мин`,
    };
    let state = take(
      INITIAL_SCREEN,
      {
        type: "scene",
        scene: {
          ...scene(1),
          cue: { lifecycle: "muted", affect: { expression: "neutral" } },
          status: { rev: 1, muted: true, quiet: false, timer: { endsInMs: 600_000 } },
        },
      },
      1_000,
    ).state;
    expect(marksOf(state, 1_000, words)).toEqual(["без звук", "⏱ 10 мин"]);
    expect(marksOf(state, 541_000, words)).toEqual(["без звук", "⏱ 1 мин"]);
    expect(marksOf(state, 601_000, words)).toEqual(["без звук"]);
    // A scene is the whole of it: one with no marks clears them.
    state = take(state, { type: "scene", scene: scene(1, "e2") }, 2_000).state;
    expect(state.status).toBeUndefined();
    expect(marksOf(state, 2_000, words)).toEqual([]);
  });
});

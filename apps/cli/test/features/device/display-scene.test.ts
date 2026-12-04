import { DisplayFrameSchema, DisplaySceneSchema, displayFrameRev } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  type DisplaySceneEvent,
  type DisplaySceneState,
  initialDisplayScene,
  reduceDisplayScene,
  sceneOf,
  type SceneFrame,
  shownCard,
} from "../../../src/features/device/display-scene.js";

/** Runs `events` from a fresh scene: the last state and every frame sent. */
function run(events: readonly DisplaySceneEvent[], from: DisplaySceneState = initialDisplayScene("e1")) {
  let state = from;
  const frames: SceneFrame[] = [];
  for (const event of events) {
    const reduced = reduceDisplayScene(state, event);
    state = reduced.state;
    frames.push(...reduced.frames);
  }
  return { state, frames };
}

const APPROVAL = {
  cardId: "a1",
  slot: "approval",
  kind: "approval",
  title: "Send the email?",
  confirm: "hold",
  armMs: 300,
  ttlMs: 60_000,
  tainted: false,
} as const;

describe("the device's scene", () => {
  it("is pure: the same events give the same scene and frames, and the state it is given is never changed", () => {
    const events: DisplaySceneEvent[] = [
      { kind: "embodiment", atMs: 0, output: { kind: "cue", cue: { lifecycle: "listening", affect: { expression: "neutral" } } } },
      { kind: "caption", atMs: 10, speaker: "agent", text: "Hi.", lang: "en", final: true, ttlMs: 5_000 },
    ];
    const from = Object.freeze(initialDisplayScene("e1"));
    expect(run(events, from)).toEqual(run(events, from));
    expect(from).toEqual(initialDisplayScene("e1"));
  });

  it("raises rev once with every frame it sends, and every frame is a valid display frame", () => {
    const { state, frames } = run([
      {
        kind: "embodiment",
        atMs: 0,
        output: {
          kind: "cue",
          cue: { lifecycle: "thinking", affect: { expression: "neutral" }, gesture: { kind: "glance", intensity: 0.3, id: "g1" } },
        },
      },
      { kind: "embodiment", atMs: 5, output: { kind: "attend", gaze: { azimuthDeg: 20, weight: 1 } } },
      { kind: "embodiment", atMs: 6, output: { kind: "speech", track: { chunkId: "c0", frameMs: 50, levels: "0123", ageMs: 0 } } },
      { kind: "embodiment", atMs: 7, output: { kind: "expressive", on: false } },
      { kind: "caption", atMs: 8, speaker: "agent", text: "One moment.", lang: "en", final: true, ttlMs: 5_000, chunkId: "c0" },
      { kind: "card", atMs: 9, card: APPROVAL },
      { kind: "status", atMs: 10, muted: false, quiet: true, timerEndsAtMs: 60_010 },
      { kind: "clearCard", atMs: 11, cardId: "a1" },
      { kind: "clearCaption", atMs: 12 },
    ]);
    expect(frames.map((sent) => displayFrameRev(sent.frame))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(state.rev).toBe(9);
    for (const sent of frames) expect(DisplayFrameSchema.safeParse(sent.frame).success, sent.frame.type).toBe(true);
    expect(frames.find((sent) => sent.frame.type === "status")?.frame).toEqual({
      type: "status",
      status: { rev: 7, muted: false, quiet: true, timer: { endsInMs: 60_000 } },
    });
  });

  it("leaves out a timer that has already ended", () => {
    const { state } = run([{ kind: "status", atMs: 0, muted: false, quiet: false, timerEndsAtMs: 1_000 }]);
    expect(sceneOf(state, 500).status?.timer).toEqual({ endsInMs: 500 });
    expect(sceneOf(state, 1_000).status).toEqual({ rev: 1, muted: false, quiet: false });
  });

  it("sends nothing, and raises no rev, for what does not change it", () => {
    const { state } = run([{ kind: "status", atMs: 0, muted: true, quiet: false }]);
    const again = run(
      [
        { kind: "status", atMs: 1, muted: true, quiet: false },
        { kind: "embodiment", atMs: 2, output: { kind: "expressive", on: true } },
        { kind: "clearCard", atMs: 3, cardId: "none" },
        { kind: "clearCaption", atMs: 4 },
        { kind: "tick", atMs: 5 },
      ],
      state,
    );
    expect(again.frames).toEqual([]);
    expect(again.state.rev).toBe(state.rev);
  });

  it("keeps the cue's levels and never a gesture, as a screen attaching is given them", () => {
    const { state } = run([
      {
        kind: "embodiment",
        atMs: 0,
        output: {
          kind: "cue",
          cue: { lifecycle: "thinking", affect: { expression: "happy" }, gesture: { kind: "nod", intensity: 1, id: "g1" } },
        },
      },
    ]);
    const scene = sceneOf(state, 0);
    expect(scene.cue).toEqual({ lifecycle: "thinking", affect: { expression: "happy" } });
    expect(DisplaySceneSchema.safeParse(scene).success).toBe(true);
  });

  it("holds one card a slot: a new one replaces the one there", () => {
    const { state } = run([
      { kind: "card", atMs: 0, card: APPROVAL },
      { kind: "card", atMs: 1, card: { ...APPROVAL, cardId: "a2" } },
      { kind: "card", atMs: 2, card: { ...APPROVAL, cardId: "m1", slot: "main", kind: "message", confirm: "tap", armMs: 0 } },
    ]);
    expect(state.cards.map((card) => card.shown.cardId)).toEqual(["a2", "m1"]);
    expect(shownCard(state, "a1", 3)).toBeUndefined();
    expect(shownCard(state, "a2", 3)).toMatchObject({ rev: 2, sentAtMs: 1 });
  });

  it("lets what lasts run out by the events' own clock, with no timer", () => {
    const { state } = run([
      { kind: "caption", atMs: 0, speaker: "agent", text: "Hello.", lang: "en", final: true, ttlMs: 1_000 },
      { kind: "card", atMs: 0, card: { ...APPROVAL, ttlMs: 2_000 } },
    ]);
    // Within its life a screen attaching sees how long is left; after it, nothing.
    expect(sceneOf(state, 400).caption?.ttlMs).toBe(600);
    expect(sceneOf(state, 1_000).caption).toBeUndefined();
    const later = run([{ kind: "tick", atMs: 2_500 }], state);
    expect(later.frames).toEqual([]);
    expect(later.state.caption).toBeUndefined();
    expect(later.state.cards).toEqual([]);
    // A clear at or past the end, with nothing in between, sends nothing either.
    expect(run([{ kind: "clearCaption", atMs: 1_000 }], state).frames).toEqual([]);
    expect(run([{ kind: "clearCard", atMs: 2_000, cardId: "a1" }], state).frames).toEqual([]);
    // A clear for what already ran out sends nothing: the screen removed it itself.
    expect(run([{ kind: "clearCard", atMs: 2_600, cardId: "a1" }], later.state).frames).toEqual([]);
  });

  it("marks the frames that carry private words, and leaves them out of a scene a screen may not see them in", () => {
    const { state, frames } = run([
      { kind: "caption", atMs: 0, speaker: "person", text: "Call my doctor", lang: "en", final: true, ttlMs: 5_000, private: true },
    ]);
    expect(frames.map((sent) => sent.private)).toEqual([true]);
    expect(sceneOf(state, 1, (isPrivate) => !isPrivate).caption).toBeUndefined();
    expect(sceneOf(state, 1).caption?.text).toBe("Call my doctor");
    const message = { ...APPROVAL, cardId: "m1", slot: "main", kind: "message", confirm: "tap", armMs: 0, tainted: true } as const;
    const carded = run([{ kind: "card", atMs: 2, card: message, private: true }], state);
    expect(carded.frames.map((sent) => sent.private)).toEqual([true]);
    expect(sceneOf(carded.state, 3, (isPrivate) => !isPrivate).cards).toEqual([]);
    expect(shownCard(carded.state, "m1", 3)?.rev).toBe(2);
  });
});

describe("the approval slot", () => {
  it("takes an approval only, and never content from outside", () => {
    const base = {
      cardId: "c1",
      title: "Send it?",
      confirm: "hold",
      armMs: 300,
      ttlMs: 60_000,
    } as const;
    const empty = initialDisplayScene("e");
    for (const card of [
      { ...base, slot: "approval", kind: "approval", tainted: true },
      { ...base, slot: "approval", kind: "message", tainted: false },
      { ...base, slot: "main", kind: "approval", tainted: false },
    ] as const) {
      const reduced = reduceDisplayScene(empty, { kind: "card", atMs: 0, card });
      expect(reduced.frames).toEqual([]);
      expect(reduced.state.cards).toEqual([]);
    }
    const asked = reduceDisplayScene(empty, {
      kind: "card",
      atMs: 0,
      card: { ...base, slot: "approval", kind: "approval", tainted: false },
    });
    expect(asked.state.cards).toHaveLength(1);
  });
});

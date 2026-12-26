import { describe, expect, it, vi } from "vitest";

import {
  createEmbodimentHub,
  embodimentOf,
  type EmbodimentEvent,
  type EmbodimentOutput,
  embodimentOfSpeech,
  type EmbodimentState,
  INITIAL_EMBODIMENT,
  LONG_TURN_MS,
  MOOD_HOLD_MS,
  REPLY_MOOD_AFTER_MS,
  NOD_MIN_GAP_MS,
  reduceEmbodiment,
  SPEAKING_GAZE_WEIGHT,
} from "../../../src/features/device/embodiment.js";

/** Runs `events` from the resting state: the last state, and every output in order. */
function run(events: readonly EmbodimentEvent[], from: EmbodimentState = INITIAL_EMBODIMENT) {
  let state = from;
  const out: EmbodimentOutput[] = [];
  for (const event of events) {
    const reduced = reduceEmbodiment(state, event);
    state = reduced.state;
    out.push(...reduced.out);
  }
  return { state, out };
}

/** Runs `events`, each at its own time, from the resting state. */
function runAt(events: readonly (readonly [number, EmbodimentEvent])[], from: EmbodimentState = INITIAL_EMBODIMENT) {
  let state = from;
  const out: EmbodimentOutput[] = [];
  for (const [atMs, event] of events) {
    const reduced = reduceEmbodiment(state, event, atMs);
    state = reduced.state;
    out.push(...reduced.out);
  }
  return { state, out };
}

const moods = (out: readonly EmbodimentOutput[]) => out.flatMap((output) => (output.kind === "cue" ? [output.cue.affect.expression] : []));

const lifecycles = (out: readonly EmbodimentOutput[]) => out.flatMap((output) => (output.kind === "cue" ? [output.cue.lifecycle] : []));
const gestures = (out: readonly EmbodimentOutput[]) =>
  out.flatMap((output) => (output.kind === "cue" && output.cue.gesture !== undefined ? [output.cue.gesture] : []));

describe("the embodiment arbiter", () => {
  it.each<[string, readonly EmbodimentEvent[], readonly string[]]>([
    [
      "a turn",
      [{ kind: "wake" }, { kind: "partial" }, { kind: "utterance", atMs: 0 }, { kind: "replyStarted" }, { kind: "spoken" }],
      ["listening", "thinking", "speaking", "idle"],
    ],
    [
      "a chunk sounding",
      [{ kind: "utterance", atMs: 0 }, { kind: "playbackStarted" }, { kind: "spoken" }, { kind: "playbackStarted" }],
      ["thinking", "speaking", "idle"],
    ],
    ["a failed turn", [{ kind: "utterance", atMs: 0 }, { kind: "turnFailed" }], ["thinking", "error"]],
    ["a barge-in", [{ kind: "utterance", atMs: 0 }, { kind: "replyStarted" }, { kind: "bargeIn" }], ["thinking", "speaking", "listening"]],
    ["a spoken stop", [{ kind: "utterance", atMs: 0 }, { kind: "replyStarted" }, { kind: "stop" }], ["thinking", "speaking", "idle"]],
    ["words that another device answers", [{ kind: "partial" }, { kind: "letGo" }], ["listening", "idle"]],
    ["muted, then unmuted", [{ kind: "mute", on: true }, { kind: "partial" }, { kind: "mute", on: false }], ["muted", "idle"]],
    [
      "asleep while muted",
      [
        { kind: "mute", on: true },
        { kind: "sleep", on: true },
        { kind: "mute", on: false },
        { kind: "sleep", on: false },
      ],
      ["muted", "asleep", "idle"],
    ],
  ])("follows %s", (_name, events, expected) => {
    expect(lifecycles(run(events).out)).toEqual(expected);
  });

  it("nods as an utterance ends, no more than once in its gap, and glances away while thinking otherwise", () => {
    const { out } = run([
      { kind: "utterance", atMs: 0 },
      { kind: "spoken" },
      { kind: "utterance", atMs: NOD_MIN_GAP_MS - 1 },
      { kind: "spoken" },
      { kind: "utterance", atMs: NOD_MIN_GAP_MS + 10 },
    ]);
    expect(gestures(out)).toEqual([
      { kind: "acknowledge", intensity: 0.5, id: "g1" },
      { kind: "glance", intensity: 0.3, id: "g2" },
      { kind: "acknowledge", intensity: 0.5, id: "g3" },
    ]);
  });

  it("holds still after a stop, a barge-in or a pickup until the next turn starts", () => {
    for (const hold of [{ kind: "stop" }, { kind: "bargeIn" }, { kind: "pickup" }] as const) {
      const held = run([{ kind: "voiceDirection", azimuthDeg: 30 }, hold]);
      expect(held.out).toContainEqual({ kind: "expressive", on: false });
      expect(held.out.at(-1)).toEqual({ kind: "attend", gaze: { azimuthDeg: 30, weight: 0 } });
      // Words heard after it are not yet a new turn: still held.
      expect(run([{ kind: "partial" }], held.state).state.holdStill).toBe(true);
      // No gesture while held, and the next utterance lets it move again.
      const next = run([{ kind: "utterance", atMs: 0 }], held.state);
      expect(next.out).toContainEqual({ kind: "expressive", on: true });
      expect(gestures(next.out)).toHaveLength(1);
    }
  });

  it("attends to the voice, less while speaking, not at all while muted", () => {
    const heard = run([{ kind: "voiceDirection", azimuthDeg: -40, elevationDeg: 5 }]);
    expect(heard.out).toEqual([{ kind: "attend", gaze: { azimuthDeg: -40, elevationDeg: 5, weight: 1 } }]);
    const speaking = run([{ kind: "replyStarted" }], heard.state);
    expect(speaking.out).toContainEqual({ kind: "attend", gaze: { azimuthDeg: -40, elevationDeg: 5, weight: SPEAKING_GAZE_WEIGHT } });
    const muted = run([{ kind: "mute", on: true }], heard.state);
    expect(muted.out).toContainEqual({ kind: "attend", gaze: { azimuthDeg: -40, elevationDeg: 5, weight: 0 } });
    // Muted, the sway may stay: expressive motion is not held for it.
    expect(muted.out.some((output) => output.kind === "expressive")).toBe(false);
  });

  it("holds expressive motion in quiet hours, at minimal board pressure and asleep", () => {
    for (const event of [
      { kind: "quietHours", on: true },
      { kind: "boardPressure", minimal: true },
      { kind: "sleep", on: true },
    ] as const) {
      expect(run([event]).out).toContainEqual({ kind: "expressive", on: false });
      expect(gestures(run([event, { kind: "utterance", atMs: 0 }]).out)).toEqual([]);
    }
  });

  it("passes a speech track through, and says nothing when nothing changed", () => {
    const track = { chunkId: "c1", frameMs: 50, levels: "0123", ageMs: 0 };
    expect(run([{ kind: "speechTrack", track }]).out).toEqual([{ kind: "speech", track }]);
    expect(run([{ kind: "spoken" }]).out).toEqual([]);
    expect(run([{ kind: "quietHours", on: false }]).out).toEqual([]);
  });

  it("is sad after a failed turn, and neutral again once its time is past", () => {
    const failed = runAt([
      [0, { kind: "utterance", atMs: 0 }],
      [1_000, { kind: "turnFailed" }],
      [1_000 + MOOD_HOLD_MS.sad - 1, { kind: "tick" }],
      [1_000 + MOOD_HOLD_MS.sad, { kind: "tick" }],
    ]);
    expect(moods(failed.out)).toEqual(["neutral", "sad", "neutral"]);
    expect(failed.state.mood).toBeUndefined();
  });

  it("is happy as a long turn ends, and not as a short one does", () => {
    const turn = (ms: number) =>
      moods(
        runAt([
          [0, { kind: "utterance", atMs: 0 }],
          [500, { kind: "replyStarted" }],
          [ms, { kind: "spoken" }],
        ]).out,
      );
    expect(turn(LONG_TURN_MS)).toEqual(["neutral", "neutral", "happy"]);
    expect(turn(LONG_TURN_MS - 1)).toEqual(["neutral", "neutral", "neutral"]);
    for (const cut of [{ kind: "stop" }, { kind: "bargeIn" }] as const) {
      const stopped = runAt([
        [0, { kind: "utterance", atMs: 0 }],
        [500, { kind: "replyStarted" }],
        [LONG_TURN_MS, cut],
        [LONG_TURN_MS + 10, { kind: "spoken" }],
      ]);
      expect(stopped.state.expression).toBe("neutral");
    }
  });

  it("times a turn on the clock it is given, not the utterance's own", () => {
    const timed = runAt([
      [100_000, { kind: "utterance", atMs: 0 }],
      [100_000 + LONG_TURN_MS - 1, { kind: "spoken" }],
    ]);
    expect(timed.state.expression).toBe("neutral");
  });

  it("is surprised by a pickup, relaxed in quiet hours, and starts a new turn from the resting mood", () => {
    const quiet = runAt([
      [0, { kind: "quietHours", on: true }],
      [10, { kind: "pickup" }],
      [20, { kind: "wake" }],
      [30, { kind: "quietHours", on: false }],
    ]);
    expect(moods(quiet.out)).toEqual(["relaxed", "surprised", "relaxed", "neutral"]);
    // A mood from what happened changes the cue though the lifecycle stays.
    expect(runAt([[0, { kind: "pickup" }]]).out[0]).toMatchObject({
      kind: "cue",
      cue: { lifecycle: "idle", affect: { expression: "surprised" } },
    });
  });

  it("reads a device turn's speech: its mood, its first words, then its end", () => {
    const chunk = { kind: "speech.chunk" } as never;
    expect(embodimentOfSpeech({ events: [chunk], done: false })).toEqual([{ kind: "replyStarted" }]);
    expect(embodimentOfSpeech({ events: [{ kind: "task.completed" } as never], done: true })).toEqual([{ kind: "spoken" }]);
    expect(embodimentOfSpeech({ events: [chunk, { kind: "task.failed" } as never], done: true })).toEqual([
      { kind: "replyStarted" },
      { kind: "turnFailed" },
    ]);
    expect(embodimentOfSpeech({ events: [chunk], done: false, mood: "sad" })).toEqual([
      { kind: "replyMood", expression: "sad" },
      { kind: "replyStarted" },
    ]);
  });

  it("holds a reply's own mood while it is said, and a while after", () => {
    const told = runAt([
      [0, { kind: "utterance", atMs: 0 }],
      [100, { kind: "replyMood", expression: "sad" }],
      [200, { kind: "replyStarted" }],
      [9_000, { kind: "tick" }],
      [9_100, { kind: "spoken" }],
      [9_100 + REPLY_MOOD_AFTER_MS - 1, { kind: "tick" }],
      [9_100 + REPLY_MOOD_AFTER_MS, { kind: "tick" }],
    ]);
    // Thinking, then the reply's mood, kept as it is spoken and as it ends, then resting.
    expect(moods(told.out)).toEqual(["neutral", "sad", "sad", "sad", "neutral"]);
    expect(told.state.mood).toBeUndefined();
    // A reply that names `neutral` rests, and quiet hours stay `relaxed`.
    const quiet = runAt([
      [0, { kind: "quietHours", on: true }],
      [100, { kind: "replyMood", expression: "neutral" }],
    ]);
    expect(quiet.state.expression).toBe("relaxed");
    // A long turn whose reply named its mood ends on that mood, not on the long turn's joy.
    const long = runAt([
      [0, { kind: "utterance", atMs: 0 }],
      [100, { kind: "replyMood", expression: "sad" }],
      [LONG_TURN_MS + 1_000, { kind: "spoken" }],
    ]);
    expect(long.state.mood).toEqual({ expression: "sad", endsAtMs: LONG_TURN_MS + 1_000 + REPLY_MOOD_AFTER_MS });
    // The next utterance starts from the resting mood.
    const next = runAt([
      [0, { kind: "replyMood", expression: "angry" }],
      [100, { kind: "utterance", atMs: 100 }],
    ]);
    expect(next.state.expression).toBe("neutral");
  });
});

describe("the embodiment hub", () => {
  it("gives a body the levels in force as it attaches, then each change, and drops a body that throws", () => {
    const hub = createEmbodimentHub();
    hub.dispatch({ kind: "voiceDirection", azimuthDeg: 10 });
    hub.dispatch({ kind: "utterance", atMs: 0 });
    const told: EmbodimentOutput[] = [];
    const detach = hub.attach((output) => told.push(output));
    // A level, not the gesture already past.
    expect(told).toEqual([
      { kind: "cue", cue: { lifecycle: "thinking", affect: { expression: "neutral" } } },
      { kind: "expressive", on: true },
      { kind: "attend", gaze: { azimuthDeg: 10, weight: 1 } },
    ]);
    const diagnostics: string[] = [];
    const failing = createEmbodimentHub((message) => diagnostics.push(message));
    let calls = 0;
    failing.attach(() => {
      calls += 1;
      throw new Error("broken body");
    });
    failing.dispatch({ kind: "utterance", atMs: 0 });
    expect(calls).toBe(1);
    expect(diagnostics).toEqual(["a body of the agent failed and was detached"]);
    hub.dispatch({ kind: "spoken" });
    expect(told.at(-1)).toEqual({ kind: "cue", cue: { lifecycle: "idle", affect: { expression: "neutral" } } });
    detach();
    hub.dispatch({ kind: "utterance", atMs: 10_000 });
    expect(told).toHaveLength(4);
  });

  it("tells every body the same mood, and tells them it ended without another event", () => {
    vi.useFakeTimers();
    let clock = 0;
    const hub = createEmbodimentHub(undefined, () => clock);
    const head: string[] = [];
    const screen: string[] = [];
    hub.attach((output) => output.kind === "cue" && head.push(output.cue.affect.expression));
    hub.attach((output) => output.kind === "cue" && screen.push(output.cue.affect.expression));
    hub.dispatch({ kind: "turnFailed" });
    try {
      clock = MOOD_HOLD_MS.sad - 1;
      vi.advanceTimersByTime(MOOD_HOLD_MS.sad - 1);
      expect(hub.state.expression).toBe("sad");
      clock = MOOD_HOLD_MS.sad;
      vi.advanceTimersByTime(1);
    } finally {
      vi.useRealTimers();
    }
    expect(hub.state.expression).toBe("neutral");
    expect(head).toEqual(["neutral", "sad", "neutral"]);
    expect(screen).toEqual(head);
  });

  it("reports a failing body to the last logger given for the owner, though the hub was made without one", () => {
    const runtime = {};
    const hub = embodimentOf(runtime);
    const logged: string[] = [];
    expect(embodimentOf(runtime, (message) => logged.push(message))).toBe(hub);
    hub.attach(() => {
      throw new Error("broken body");
    });
    expect(logged).toEqual(["a body of the agent failed and was detached"]);
  });
});

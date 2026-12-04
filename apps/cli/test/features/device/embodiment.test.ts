import { describe, expect, it } from "vitest";

import {
  createEmbodimentHub,
  embodimentOf,
  type EmbodimentEvent,
  type EmbodimentOutput,
  embodimentOfSpeech,
  type EmbodimentState,
  INITIAL_EMBODIMENT,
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

  it("reads a device turn's speech: its first words, then its end", () => {
    const chunk = { kind: "speech.chunk" } as never;
    expect(embodimentOfSpeech([chunk], false)).toEqual([{ kind: "replyStarted" }]);
    expect(embodimentOfSpeech([{ kind: "task.completed" } as never], true)).toEqual([{ kind: "spoken" }]);
    expect(embodimentOfSpeech([chunk, { kind: "task.failed" } as never], true)).toEqual([{ kind: "replyStarted" }, { kind: "turnFailed" }]);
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

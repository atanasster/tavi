import { describe, expect, it } from "vitest";

import { createPlaybackClock, DEFAULT_PLAYBACK_LAG_MS, playbackLagOf } from "../../../src/features/device/playback.js";

describe("the playback clock", () => {
  it("takes a chunk's start from the device when it says, else estimates it from when the chunk was sent", () => {
    let lagMs = 250;
    const clock = createPlaybackClock(() => lagMs);
    expect(clock.startOf("t1", 0)).toBeUndefined();
    clock.sent("t1", 0, 1000);
    // Sent twice (a resend): the first time stands.
    clock.sent("t1", 0, 1100);
    expect(clock.startOf("t1", 0)).toEqual({ atMs: 1250, reported: false });
    // The lag as it is when asked.
    lagMs = 300;
    expect(clock.startOf("t1", 0)).toEqual({ atMs: 1300, reported: false });
    clock.started("t1", 0, 1420);
    expect(clock.startOf("t1", 0)).toEqual({ atMs: 1420, reported: true });
    clock.forget("t1");
    expect(clock.startOf("t1", 0)).toBeUndefined();
    expect(createPlaybackClock().startOf("t2", 0)).toBeUndefined();
  });

  it("keeps a chunk's words and the loudness the device measured of it, until the turn is forgotten", () => {
    const clock = createPlaybackClock();
    clock.sent("t1", 0, 1000, "Hello there.");
    clock.measured("t1", 0, { frameMs: 40, levels: "1357" });
    expect(clock.textOf("t1", 0)).toBe("Hello there.");
    expect(clock.measuredOf("t1", 0)).toEqual({ frameMs: 40, levels: "1357" });
    expect(clock.measuredOf("t1", 1)).toBeUndefined();
    clock.forget("t1");
    expect(clock.textOf("t1", 0)).toBeUndefined();
    expect(clock.measuredOf("t1", 0)).toBeUndefined();
  });

  it("remembers a few turns only, the oldest forgotten first", () => {
    const clock = createPlaybackClock();
    for (let turn = 0; turn < 20; turn += 1) clock.sent(`t${String(turn)}`, 0, turn);
    expect(clock.startOf("t0", 0)).toBeUndefined();
    expect(clock.startOf("t19", 0)).toEqual({ atMs: 19 + DEFAULT_PLAYBACK_LAG_MS, reported: false });
  });

  it("learns the lag as the median gap between the first chunk sent and the first audio heard, recognition left out", () => {
    const turn = (firstSpeechMs?: number, firstAudioMs?: number) => ({
      at: "2026-12-04T00:00:00.000Z",
      doneMs: 3000,
      end: "task.completed",
      ...(firstSpeechMs === undefined ? {} : { firstSpeechMs }),
      ...(firstAudioMs === undefined ? {} : { firstAudioMs }),
    });
    expect(playbackLagOf([])).toBeUndefined();
    expect(playbackLagOf([turn(800), turn(undefined, 900)])).toBeUndefined();
    expect(playbackLagOf([turn(800, 1100), turn(700, 1200), turn(900, 1000)])).toBe(300);
    expect(playbackLagOf([turn(800, 1100), turn(700, 1200)])).toBe(400);
    // A negative gap is measurement noise, not a lag.
    expect(playbackLagOf([turn(800, 500), turn(800, 1000)])).toBe(200);
    // The recognition time is the device's, before the owner admits the turn: not a lag, and turns that say it win.
    expect(playbackLagOf([{ ...turn(800, 1500), sttMs: 400 }, turn(700, 2000)])).toBe(300);
  });
});

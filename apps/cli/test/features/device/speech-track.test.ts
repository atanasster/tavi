import { SPEECH_MAX_LEVELS, SpeechTrackSchema } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  derivedLevels,
  derivedSpeechTrack,
  measuredLevels,
  speechChunkId,
  speechTrackOf,
  SYLLABLE_MS,
  syllablesOf,
} from "../../../src/features/device/speech-track.js";

describe("the derived speech track", () => {
  it.each([
    ["sunny", 2],
    ["make", 1],
    ["weather", 2],
    ["the", 1],
    ["hmm", 1],
    ["42", 1],
    ["слънчево", 3],
    ["времето", 3],
    ["и", 1],
    ["днес", 1],
  ])("counts the syllables of %s as %i", (word, syllables) => {
    expect(syllablesOf(word)).toBe(syllables);
  });

  it("paces one bump a syllable, with a silence at each pause, in English and in Bulgarian", () => {
    const framesPerSyllable = SYLLABLE_MS / 50;
    const english = derivedLevels("Sure. It is sunny");
    // sure(1) . it(1) is(1) sun-ny(2): five syllables and a sentence's silence.
    expect(english.length).toBe(5 * framesPerSyllable + 7);
    expect(english.slice(framesPerSyllable, framesPerSyllable + 7)).toBe("0000000");
    expect(english).toMatch(/^[0-9]+$/);
    const bulgarian = derivedLevels("Днес е слънчево, около двадесет градуса.");
    // днес(1) е(1) слън-че-во(3) , о-ко-ло(3) два-де-сет(3) гра-ду-са(3)
    expect(bulgarian.length).toBe(14 * framesPerSyllable + 4);
    expect(Math.max(...[...bulgarian].map(Number))).toBe(8);
  });

  it("stays within a speech frame's bounds, and makes a track the contract takes", () => {
    expect(derivedLevels("la ".repeat(1000)).length).toBe(SPEECH_MAX_LEVELS);
    expect(derivedLevels("")).toBe("");
    const track = derivedSpeechTrack({ taskId: "task_01JDX7-abc:def", chunkIndex: 3, text: "Hello there.", ageMs: -412.4 });
    expect(SpeechTrackSchema.parse(track)).toEqual(track);
    expect(track).toMatchObject({ chunkId: "task01JDX7abcdef-3", frameMs: 50, ageMs: -412 });
    expect(speechChunkId("x".repeat(64), 12)).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(speechChunkId("x".repeat(64), 12, 1295)).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(speechChunkId("task-1", 2, 0)).toBe("task1-2");
    expect(speechChunkId("task-1", 2, 11)).toBe("task1-b-2");
  });

  it("carries the mouth shapes a voice engine timed with its measured levels", () => {
    const track = speechTrackOf({ taskId: "t1", chunkIndex: 0, ageMs: 0, frameMs: 50, levels: "3579", shapes: "ACDX" });
    expect(SpeechTrackSchema.parse(track)).toEqual(track);
    expect(track.shapes).toBe("ACDX");
    expect(speechTrackOf({ taskId: "t1", chunkIndex: 0, ageMs: 0, frameMs: 50, levels: "3579" })).not.toHaveProperty("shapes");
    // No more shapes than levels.
    expect(speechTrackOf({ taskId: "t1", chunkIndex: 0, ageMs: 0, frameMs: 50, levels: "35", shapes: "ACDX" }).shapes).toBe("AC");
  });

  it("measures audio's loudness a frame at a time, from a floor to the chunk's loudest frame", () => {
    const rate = 16_000;
    const tone = (amplitude: number, ms: number) =>
      Array.from({ length: (rate * ms) / 1000 }, (_, index) => Math.round(amplitude * Math.sin((2 * Math.PI * 220 * index) / rate)));
    // Loud, a tenth as loud (-20 dB), silent, and a last partial frame as loud as the first.
    const samples = Int16Array.from([...tone(16_000, 50), ...tone(1_600, 50), ...tone(0, 50), ...tone(16_000, 20)]);
    const levels = measuredLevels(samples, rate);
    expect(levels).toHaveLength(4);
    expect(levels[0]).toBe("9");
    // -20 dB below the loudest, on a 0-9 scale over 50 dB minus the loudest's own: about 5.
    expect(Number(levels[1])).toBe(
      Math.round((9 * (20 * Math.log10(1_600 / 32_768 / Math.SQRT2) + 50)) / (20 * Math.log10(16_000 / 32_768 / Math.SQRT2) + 50)),
    );
    expect(levels[2]).toBe("0");
    expect(levels[3]).toBe("9");
    // A quiet voice moves as much as a loud one; silence moves nothing; a long chunk is cut where a frame ends.
    expect(measuredLevels(Int16Array.from(tone(500, 50)), rate)).toBe("9");
    expect(measuredLevels(new Int16Array(1600), rate)).toBe("00");
    expect(measuredLevels(new Int16Array(rate * 30).fill(1000), rate)).toHaveLength(SPEECH_MAX_LEVELS);
  });
});

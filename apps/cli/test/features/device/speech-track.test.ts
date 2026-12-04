import { SPEECH_MAX_LEVELS, SpeechTrackSchema } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { derivedLevels, derivedSpeechTrack, speechChunkId, SYLLABLE_MS, syllablesOf } from "../../../src/features/device/speech-track.js";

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
  });
});

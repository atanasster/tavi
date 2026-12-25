import { describe, expect, it } from "vitest";

import { bytesOf, encodeFrame, FrameReader, samplesOf } from "../src/frames.js";
import { resampled } from "../src/sound.js";
import { clausesOf, languageOf } from "../src/text.js";

describe("the frames the speech child speaks", () => {
  it("are read however they are cut, each with its sound", () => {
    const sound = bytesOf(Int16Array.from([1, -2, 32_767, -32_768]));
    const all = Buffer.concat([
      encodeFrame({ t: "hear", id: 1 }, sound),
      encodeFrame({ t: "drop", id: 1 }),
      encodeFrame({ t: "hear", id: 2 }),
    ]);
    for (const step of [1, 7, 50, all.length]) {
      const got: [unknown, number[]][] = [];
      const reader = new FrameReader(
        (message, bytes) => got.push([message, [...samplesOf(bytes)]]),
        (why) => expect.fail(why),
      );
      for (let at = 0; at < all.length; at += step) reader.push(all.subarray(at, at + step));
      expect(got, String(step)).toEqual([
        [{ t: "hear", id: 1 }, [1, -2, 32_767, -32_768]],
        [{ t: "drop", id: 1 }, []],
        [{ t: "hear", id: 2 }, []],
      ]);
    }
  });

  it("end at a length no frame has, and at a message that is no JSON", () => {
    const long = Buffer.alloc(8);
    long.writeUInt32LE(1_000_000_000, 0);
    const odd = encodeFrame({ t: "hear", id: 1 }, new Uint8Array(3));
    const junk = Buffer.concat([Buffer.from([2, 0, 0, 0, 0, 0, 0, 0]), Buffer.from("no")]);
    for (const bad of [long, odd, junk]) {
      const said: string[] = [];
      const reader = new FrameReader(
        () => expect.fail("read"),
        (why) => said.push(why),
      );
      reader.push(bad);
      reader.push(encodeFrame({ t: "drop", id: 1 }));
      expect(said).toHaveLength(1);
    }
    expect(() => encodeFrame({ t: "say", id: 1, lang: "en", text: "x".repeat(70_000) })).toThrow(RangeError);
  });
});

describe("what is said", () => {
  it("is cut where a voice pauses, each clause with its mark and where it ends", () => {
    expect(clausesOf("Добро утро. Осем градуса, и вали!")).toEqual([
      { text: "Добро утро", mark: ".", end: 11 },
      { text: "Осем градуса", mark: ",", end: 25 },
      { text: "и вали", mark: "!", end: 33 },
    ]);
    // What is not said by itself ends with what came before; what is read aloud is said.
    expect(clausesOf('He said "go." Then…')).toEqual([
      { text: 'He said "go', mark: ".", end: 12 },
      { text: '" Then…', mark: "", end: 19 },
    ]);
    expect(clausesOf("Yes?! (…)")).toEqual([{ text: "Yes", mark: "?", end: 9 }]);
    expect(clausesOf("50, %")).toEqual([
      { text: "50", mark: ",", end: 3 },
      { text: "%", mark: "", end: 5 },
    ]);
    // The marks inside a number or a time are its own.
    expect(clausesOf("От 3,5 до 1,000, в 8:30. Да").map(({ text, mark }) => text + mark)).toEqual(["От 3,5 до 1,000,", "в 8:30.", "Да"]);
    expect(clausesOf("Hi 👋, you").map(({ end }) => end)).toEqual([6, 10]);
    expect(clausesOf(" … ")).toEqual([]);
  });

  it("is in the language its letters are of", () => {
    expect(["Добро утро", "Good morning", "Пусни Spotify", "да ok", "8:30"].map(languageOf)).toEqual(["bg", "en", "en", "bg", undefined]);
  });

  it("sounds as long at a board's rate as at the voice's, and never wraps", () => {
    const half = resampled(Float32Array.from([0, 1, 2, -2, 0, 0]), 32_000);
    expect([...half]).toEqual([0, 32_767, 0]);
    const more = resampled(Float32Array.from([0, 0.5]), 8_000);
    expect([...more]).toEqual([0, 8_192, 16_384, 16_384]);
    expect(resampled(new Float32Array(22_050), 22_050)).toHaveLength(16_000);
  });
});

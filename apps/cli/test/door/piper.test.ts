import { describe, expect, it } from "vitest";

import { piperVoice } from "../../src/features/door/piper.js";

const CONFIG = {
  audio: { sample_rate: 22_050, quality: "medium" },
  espeak: { voice: "bg" },
  inference: { noise_scale: 0.5, noise_w: 0.333, length_scale: 1 },
  num_speakers: 1,
  phoneme_id_map: { b: [4, 9], _: [0], "^": [1], aɪ: [7], "\n": [8], " ": [3] },
};

/** The settings in a trailer, read as a protocol buffer is: a field's number, its length, its bytes. */
function settingsIn(trailer: Uint8Array): Record<string, string> {
  const fields = (bytes: Uint8Array): { number: number; value: Uint8Array }[] => {
    const found: { number: number; value: Uint8Array }[] = [];
    for (let at = 0; at < bytes.length; ) {
      const [tag = 0, length = 0] = bytes.subarray(at, at + 2);
      expect(tag & 7).toBe(2);
      found.push({ number: tag >> 3, value: bytes.subarray(at + 2, at + 2 + length) });
      at += 2 + length;
    }
    return found;
  };
  const text = (bytes: Uint8Array | undefined): string => Buffer.from(bytes ?? []).toString("utf8");
  return Object.fromEntries(
    fields(trailer).map(({ number, value }) => {
      expect(number).toBe(14);
      const [name, said] = fields(value);
      expect([name?.number, said?.number]).toEqual([1, 2]);
      return [text(name?.value), text(said?.value)];
    }),
  );
}

describe("a Piper voice", () => {
  it("carries its settings in its model, as the engine looks for them there", () => {
    expect(settingsIn(piperVoice(CONFIG).trailer)).toEqual({
      model_type: "vits",
      comment: "piper",
      language: "Bulgarian",
      voice: "bg",
      has_espeak: "1",
      n_speakers: "1",
      sample_rate: "22050",
    });
    expect(settingsIn(piperVoice({ ...CONFIG, espeak: { voice: "en-us" } }).trailer)["language"]).toBe("English");
  });

  it("has a number for each phoneme of one character, in their order, and is sampled as it was trained", () => {
    expect(piperVoice(CONFIG)).toMatchObject({
      tokens: "_ 0\n^ 1\n  3\nb 4\n",
      phonemes: "bg",
      noiseScale: 0.5,
      noiseScaleW: 0.333,
      lengthScale: 1,
    });
  });

  it("is refused with two phonemes of one number, or a language that is no plain name", () => {
    expect(() => piperVoice({ ...CONFIG, phoneme_id_map: { a: [1], b: [1] } })).toThrow("two phonemes have one number");
    for (const voice of ["../bg", "-w", "bg bg", ""]) expect(() => piperVoice({ ...CONFIG, espeak: { voice } }), voice).toThrow();
  });
});

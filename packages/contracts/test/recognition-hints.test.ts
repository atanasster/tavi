import { describe, expect, it } from "vitest";

import {
  formatVoiceHints,
  parseVoiceHints,
  RECOGNITION_HINTS_BYTES_MESSAGE,
  RECOGNITION_HINTS_MAX,
  RecognitionHintsSchema,
} from "../src/index.js";

describe("voice.hints", () => {
  it("reads phrases with mishearings and a language, and prints them back", () => {
    const hints = parseVoiceHints("Zlatina~Slatina~Zlatna, Пирин@bg ,Tavi");
    expect(hints).toEqual([{ phrase: "Zlatina", soundsLike: ["Slatina", "Zlatna"] }, { phrase: "Пирин", lang: "bg" }, { phrase: "Tavi" }]);
    expect(formatVoiceHints(hints ?? [])).toBe("Zlatina~Slatina~Zlatna,Пирин@bg,Tavi");
    expect(parseVoiceHints(formatVoiceHints(hints ?? []))).toEqual(hints);
  });

  it("reads none as no hints, and refuses an empty phrase, a phrase twice, an unknown language or too many mishearings", () => {
    expect(parseVoiceHints("none")).toEqual([]);
    expect(formatVoiceHints([])).toBe("none");
    expect(parseVoiceHints("")).toBeUndefined();
    expect(parseVoiceHints("Zlatina,,Tavi")).toBeUndefined();
    expect(parseVoiceHints("Zlatina,zlatina")).toBeUndefined();
    expect(parseVoiceHints("Zlatina@xx")).toBeUndefined();
    expect(parseVoiceHints("Zlatina~a~b~c~d")).toBeUndefined();
    expect(parseVoiceHints(`${"x".repeat(49)}`)).toBeUndefined();
    expect(parseVoiceHints(Array.from({ length: RECOGNITION_HINTS_MAX + 1 }, (_, n) => `p${String(n)}`).join(","))).toBeUndefined();
  });

  it("bounds a device's hints at 4 KiB of JSON", () => {
    const phrases = Array.from({ length: 64 }, (_, n) => ({ phrase: `p${String(n)}`, soundsLike: ["y".repeat(40), "z".repeat(40)] }));
    const parsed = RecognitionHintsSchema.safeParse({ revision: 1, phrases });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(RECOGNITION_HINTS_BYTES_MESSAGE);
    expect(RecognitionHintsSchema.safeParse({ revision: 1, phrases: phrases.slice(0, 10) }).success).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  isLoopbackServer,
  parseSamples,
  pictureCost,
  readStream,
  readingScore,
  summarizeRun,
  wroteThinking,
} from "../evals/vision/eval.js";

/** The vision eval's pure parts (evals/vision): its samples, scores, stream reading and summary. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("the vision eval's reading samples", () => {
  it("reads the example manifest: both languages, all three kinds", () => {
    const samples = parseSamples(JSON.parse(readFileSync(join(root, "evals", "vision", "samples.example.json"), "utf8")));
    expect(new Set(samples.map((sample) => sample.language))).toEqual(new Set(["en", "bg"]));
    expect(new Set(samples.map((sample) => sample.kind))).toEqual(new Set(["printed", "label", "receipt"]));
  });

  it("refuses a repeated id, an unknown language, a path for a file and a sample with nothing expected", () => {
    const sample = { id: "a", language: "en", kind: "label", file: "a.jpg", expected: ["jam"] };
    expect(() => parseSamples({ samples: [sample, sample] })).toThrow("a twice");
    expect(() => parseSamples({ samples: [{ ...sample, language: "de" }] })).toThrow("unknown language");
    expect(() => parseSamples({ samples: [{ ...sample, file: "../a.jpg" }] })).toThrow("a name in the samples folder");
    expect(() => parseSamples({ samples: [{ ...sample, expected: [] }] })).toThrow("at least one phrase");
    expect(() => parseSamples({})).toThrow("expected { samples");
  });

  it("scores a reading by the expected phrases it holds, ignoring case, spacing and Unicode form", () => {
    expect(readingScore(["Strawberry Jam", "best before"], "STRAWBERRY  jam\nBest before 2027")).toBe(1);
    expect(readingScore(["ягодово сладко", "най-добър до"], "Ягодово сладко")).toBe(0.5);
    expect(readingScore(["total"], "")).toBe(0);
  });
});

describe("the vision eval's run", () => {
  it("sends pictures only to a server on this machine", () => {
    for (const url of ["http://127.0.0.1:9931", "http://localhost:9931/v1", "http://[::1]:9931"])
      expect(isLoopbackServer(url), url).toBe(true);
    for (const url of ["http://192.168.1.5:9931", "https://api.example", "http://127.example", "not a url"])
      expect(isLoopbackServer(url), url).toBe(false);
  });

  it("reads a stream's text, its reasoning and when its first word came", () => {
    const event = (delta: Record<string, string>, elapsedMs: number) => ({
      line: `data: ${JSON.stringify({ choices: [{ delta }] })}`,
      elapsedMs,
    });
    const answer = readStream([
      event({ reasoning_content: "Let me look." }, 40),
      event({ content: " " }, 90),
      event({ content: "A red" }, 120),
      { line: ": keep-alive", elapsedMs: 130 },
      event({ content: " house." }, 150),
      { line: "data: [DONE]", elapsedMs: 160 },
    ]);
    expect(answer).toEqual({ content: " A red house.", reasoning: "Let me look.", firstWordMs: 120, totalMs: 160 });
    expect(wroteThinking(answer.content, answer.reasoning)).toBe(true);
    expect(wroteThinking("<think>hm</think>A house.", "")).toBe(true);
    expect(wroteThinking("A house.", "")).toBe(false);
  });

  it("counts a picture's cost as the difference it makes, and sums a run up", () => {
    expect(pictureCost({ promptTokens: 20, promptMs: 30.4 }, { promptTokens: 276, promptMs: 1830.9 })).toEqual({
      imageTokens: 256,
      imageMs: 1801,
    });
    const summary = summarizeRun({
      comparisons: [
        {
          id: "look",
          oneCall: { firstWordMs: 1_500, totalMs: 2_000 },
          twoCalls: { describeMs: 2_500, firstWordMs: 2_900, totalMs: 3_400 },
        },
      ],
      sizes: [{ edge: 448, imageTokens: 256, imageMs: 1801 }],
      readings: [
        { language: "en", score: 1 },
        { language: "en", score: 0.5 },
        { language: "bg", score: 0 },
      ],
      thinking: [false, false],
    });
    expect(summary).toEqual({
      oneCallSavesMs: { look: 1_400 },
      imageTokensByEdge: { 448: 256 },
      imageMsByEdge: { 448: 1801 },
      readingByLanguage: { en: 0.75, bg: 0 },
      thinks: false,
    });
  });
});

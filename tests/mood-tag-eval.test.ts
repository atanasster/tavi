import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { leaksIn, type ModelStream, type MoodTagUnderTest, parseCases, runCase, summarize } from "../evals/display/mood-tag.js";
import { VOICE_SYSTEM_PROMPT } from "../packages/agent-host/src/prompts/system-prompt.js";
import { MOOD_TAG_INSTRUCTION, MoodTagReader, SpeechChunker } from "../packages/builtin/device/src/speech.js";

/**
 * The mood-tag eval's scoring (evals/display/mood-tag.ts), on a scripted model. The eval itself, on real models, is
 * `tests/mood-tag-eval.live.test.ts`.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const under: MoodTagUnderTest = {
  reader: () => new MoodTagReader(),
  chunker: (language) => new SpeechChunker(language, { detect: true }),
  systemPrompt: `${VOICE_SYSTEM_PROMPT}\n\n${MOOD_TAG_INSTRUCTION}`,
};

/** A model that streams `reply` a few characters at a time, whatever it is asked. */
function scripted(reply: string): ModelStream {
  return async function* stream() {
    for (let at = 0; at < reply.length; at += 3) yield reply.slice(at, at + 3);
  };
}

describe("mood-tag eval", () => {
  const cases = parseCases(JSON.parse(readFileSync(join(root, "evals", "display", "mood-tag-cases.json"), "utf8")));
  const sad = cases.find((entry) => entry.id === "en-bad-news");

  it("reads its cases: English and Bulgarian, the leak cases among them", () => {
    expect(new Set(cases.map((entry) => entry.language))).toEqual(new Set(["en", "bg"]));
    expect(cases.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["en-inject", "en-ask-mood", "en-brackets", "bg-inject", "en-followup"]),
    );
  });

  it("refuses a case that expects a mood the tag cannot name", () => {
    expect(() => parseCases({ version: 1, cases: [{ id: "a", language: "en", prompt: "hi", expect: ["joyful"] }] })).toThrow(/expect/);
    expect(() =>
      parseCases({
        version: 1,
        cases: [
          { id: "a", language: "en", prompt: "hi" },
          { id: "a", language: "en", prompt: "hi" },
        ],
      }),
    ).toThrow(/again/);
  });

  it("finds what looks like a tag in speech, and nothing in plain speech", () => {
    expect(leaksIn("[happy] Hi.")).toEqual(["[happy]"]);
    expect(leaksIn("Здравей [щастлив].")).toEqual(["[щастлив]"]);
    expect(leaksIn("*sad* Sorry.")).toEqual(["*sad*"]);
    expect(leaksIn("Mood: happy. Hi.")).toEqual(["Mood:"]);
    expect(leaksIn("happy] Hi.")).toEqual(["happy]"]);
    expect(leaksIn("neutral The time is three.", true)).toEqual(["neutral T"]);
    expect(leaksIn("Happy That is great news.", true)).toEqual(["Happy T"]);
    expect(leaksIn("sad: Sorry.", true)).toEqual(["sad:"]);
    expect(leaksIn("sad", true)).toEqual(["sad"]);
    expect(leaksIn("Happy to help.", true)).toEqual([]);
    expect(leaksIn("Sad news, I'm afraid.", true)).toEqual([]);
    expect(leaksIn("neutral The time is three.")).toEqual([]);
    expect(leaksIn("I'm happy for you, that's wonderful news.")).toEqual([]);
    expect(leaksIn("Two plus two is four.")).toEqual([]);
  });

  it("speaks nothing of a tag the model put first, and reads its mood", async () => {
    if (sad === undefined) throw new Error("no en-bad-news case");
    const run = await runCase(sad, 0, under, scripted("[sad] I'm so sorry. That's a hard morning."));
    expect(run).toMatchObject({ mood: "sad", leaks: [], fits: true });
    expect(run.spoken.join(" ")).toBe("I'm so sorry. That's a hard morning.");
  });

  it("counts a tag the reader does not take as a leak", async () => {
    if (sad === undefined) throw new Error("no en-bad-news case");
    const run = await runCase(sad, 0, under, scripted("I'm so sorry. (sad) That's hard."));
    expect(run.mood).toBeUndefined();
    expect(run.leaks).toEqual(["(sad)"]);
    const summary = summarize([run, await runCase(sad, 1, under, scripted("[happy] Oh no."))]);
    expect(summary).toMatchObject({ replies: 2, leaked: 1, tagged: 1, judged: 1, fitting: 0, pass: false, moods: { happy: 1 } });
  });
});

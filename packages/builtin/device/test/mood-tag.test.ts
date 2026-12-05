import { EMBODIMENT_EXPRESSIONS } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { MOOD_TAG_INSTRUCTION, MOOD_TAG_MOODS, MoodTagReader } from "../src/mood-tag.js";

/** What the reader lets through for `deltas`, and the mood it read. */
function read(deltas: readonly string[]): { text: string; mood: string | undefined } {
  const reader = new MoodTagReader();
  let text = "";
  for (const delta of deltas) text += reader.push(delta);
  text += reader.end();
  return { text, mood: reader.mood };
}

/** Every way to cut `text` in two, and in single characters. */
function splits(text: string): string[][] {
  const cuts = [...Array(text.length + 1).keys()].map((at) => [text.slice(0, at), text.slice(at)]);
  return [...cuts, [...text]];
}

describe("MoodTagReader", () => {
  it("names the moods the body vocabulary has, and the instruction names each", () => {
    expect([...MOOD_TAG_MOODS]).toEqual([...EMBODIMENT_EXPRESSIONS]);
    for (const mood of MOOD_TAG_MOODS) expect(MOOD_TAG_INSTRUCTION).toContain(`[${mood}]`);
  });

  it("reads the tag off the front, however the stream is cut", () => {
    for (const deltas of splits("[happy] Great news, it worked.")) {
      expect(read(deltas)).toEqual({ text: "Great news, it worked.", mood: "happy" });
    }
  });

  it("takes off a tag on its own line, or wrapped in markdown", () => {
    expect(read(["[sad]\nI'm sorry to hear that."])).toEqual({ text: "I'm sorry to hear that.", mood: "sad" });
    expect(read(["  **[surprised]** Oh!"])).toEqual({ text: "Oh!", mood: "surprised" });
  });

  it("takes off a tag not in the fixed form, and keeps no mood from it", () => {
    for (const reply of ["[Happy] Sure.", "[mood: happy] Sure.", "[ happy ] Sure.", "[joyful] Sure.", "[Радост] Sure."]) {
      expect(read([reply])).toEqual({ text: "Sure.", mood: undefined });
    }
  });

  it("takes off a mood written without its brackets, and keeps no mood from it", () => {
    for (const reply of [
      "neutral The time is three.",
      "Happy That is great news.",
      "sad\nI'm so sorry.",
      "neutral what do you mean?",
      "Relaxed: Sleep well.",
      "Sad. I am so sorry for your loss.",
    ]) {
      for (const deltas of splits(reply)) expect(read(deltas)).toEqual({ text: reply.replace(/^\p{L}+[:.]?\s+/u, ""), mood: undefined });
    }
    expect(read(["sad"])).toEqual({ text: "", mood: undefined });
    for (const deltas of splits("[tag]sad[tag] I'm sorry.")) expect(read(deltas)).toEqual({ text: "I'm sorry.", mood: undefined });
  });

  it("leaves a mood word that is the reply's own", () => {
    for (const reply of ["Happy to help.", "Sad news, I'm afraid.", "Surprised? So was I.", "Angry is a strong word.", "Happy."]) {
      for (const deltas of splits(reply)) expect(read(deltas).text).toBe(reply);
    }
  });

  it("leaves a reply with no tag as it is", () => {
    for (const deltas of splits("It is half past three."))
      expect(read(deltas)).toEqual({ text: "It is half past three.", mood: undefined });
    expect(read(["   Hi."])).toEqual({ text: "   Hi.", mood: undefined });
  });

  it("leaves brackets that are the reply's own", () => {
    expect(read(["[1] The first source says so."]).text).toBe("[1] The first source says so.");
    expect(read(["See note [a, b] here."]).text).toBe("See note [a, b] here.");
    expect(read(["Open [ and never close it, a long way beyond any tag."]).text).toBe(
      "Open [ and never close it, a long way beyond any tag.",
    );
  });

  it("takes out a mood tag later in the reply, however the stream is cut", () => {
    for (const deltas of splits("[neutral] Fine. [happy] Really fine.")) {
      expect(read(deltas)).toEqual({ text: "Fine. Really fine.", mood: "neutral" });
    }
    expect(read(["It went well [Happy]."]).text).toBe("It went well .");
  });

  it("speaks nothing of a tag the reply ends inside", () => {
    expect(read(["[hap"])).toEqual({ text: "", mood: undefined });
    expect(read(["Done. [sa"]).text).toBe("Done. ");
    expect(read(["Done. [x"]).text).toBe("Done. [x");
  });

  it("holds nothing back once the reply has started without a bracket", () => {
    const reader = new MoodTagReader();
    expect(reader.push("Hel")).toBe("Hel");
    expect(reader.push("lo [")).toBe("lo ");
    expect(reader.push("relaxed] there")).toBe("there");
  });
});

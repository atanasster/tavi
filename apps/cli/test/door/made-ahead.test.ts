import { delay } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { madeAhead } from "../../src/features/door/made-ahead.js";
import type { Speaking } from "../../src/features/door/speech.js";

const sound = { samples: new Int16Array(4), chars: 3, last: true };

function engine() {
  const asked: string[] = [];
  const state = { fails: false };
  const speech: Speaking = {
    say: (text, lang, onSound, { ahead = false, voice } = {}) => {
      asked.push(`${lang}${voice === undefined ? "" : `/${voice}`} ${text}${ahead ? " ahead" : ""}`);
      if (!state.fails) onSound(sound);
      return { done: state.fails ? Promise.reject(new Error("no voice")) : Promise.resolve(), drop: () => {} };
    },
  };
  return { speech, asked, state };
}
const said = async (by: Speaking, text: string, lang: "en" | "bg" = "en"): Promise<number> => {
  let pieces = 0;
  await by.say(text, lang, () => void (pieces += 1)).done.catch(() => undefined);
  return pieces;
};

describe("words made into sound ahead", () => {
  it("are made once, and said from memory in the language they were made in", async () => {
    const { speech, asked } = engine();
    const voice = madeAhead(() => speech);
    voice.prepare([{ text: "One moment.", lang: "en" }]);
    voice.prepare([{ text: "One moment.", lang: "en" }]);
    await delay(1);
    voice.prepare([{ text: "One moment.", lang: "en" }]);
    expect(asked).toEqual(["en One moment. ahead"]);
    expect(await said(voice, "One moment.")).toBe(1);
    expect(await said(voice, "One moment.", "bg")).toBe(1);
    expect(asked).toEqual(["en One moment. ahead", "bg One moment."]);
  });

  it("are made when they are said where that failed, or there was no speech", async () => {
    const { speech, asked, state } = engine();
    let by: Speaking | undefined;
    const voice = madeAhead(() => by);
    voice.prepare([{ text: "Hm.", lang: "en" }]);
    expect(await said(voice, "Hm.")).toBe(0);
    by = speech;
    state.fails = true;
    voice.prepare([{ text: "Hm.", lang: "en" }]);
    await delay(1);
    state.fails = false;
    expect(await said(voice, "Hm.")).toBe(1);
    expect(asked).toEqual(["en Hm. ahead", "en Hm."]);
  });

  it("are made anew by other speech, whose voice may be another", async () => {
    const [first, second] = [engine(), engine()];
    let by: Speaking | undefined = first.speech;
    const voice = madeAhead(() => by);
    voice.prepare([{ text: "Hm.", lang: "en" }]);
    await delay(1);
    by = second.speech;
    expect(await said(voice, "Hm.")).toBe(1);
    voice.prepare([{ text: "Hm.", lang: "en" }]);
    expect(second.asked).toEqual(["en Hm.", "en Hm. ahead"]);
  });

  it("are made in each voice they are said in", async () => {
    const { speech, asked } = engine();
    const voice = madeAhead(() => speech);
    voice.prepare([{ text: "Hm.", lang: "bg", voice: "ivan" }]);
    await delay(1);
    voice.prepare([{ text: "Hm.", lang: "bg" }]);
    await delay(1);
    for (const one of ["ivan", undefined, "maria"]) await voice.say("Hm.", "bg", () => {}, { voice: one }).done;
    expect(asked).toEqual(["bg/ivan Hm. ahead", "bg Hm. ahead", "bg/maria Hm."]);
  });

  it("are the last two hundred and fifty-six", async () => {
    const { speech, asked } = engine();
    const voice = madeAhead(() => speech);
    voice.prepare(Array.from({ length: 257 }, (_, at) => ({ text: String(at), lang: "en" as const })));
    await delay(1);
    asked.length = 0;
    await said(voice, "0");
    await said(voice, "1");
    expect(asked).toEqual(["en 0"]);
  });
});

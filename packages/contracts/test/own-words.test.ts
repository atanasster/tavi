import { describe, expect, it } from "vitest";

import { isOwnWords, OWN_WORDS_MAX_SAID } from "../src/index.js";

describe("a text in the person's own words", () => {
  it.each([
    ["Take Brook out", "Remind me in one minute to take Brook out."],
    ["Take your pills", "remind me to take my pills at nine"],
    ["Call Ana", "Can you remind me to call Ana tomorrow at 5?"],
    ["Изведи Брук", "Напомни ми след две минути да изведа Брук"],
    ["Not to call Ana", "remind me not to call Ana"],
    ["Don’t call Ana.", "remind me: don't call Ana"],
    ["Take 1.5 pills", "remind me to take 1.5 pills at 8"],
    ["Call 555 1234", "remind me to call 555 1234 tomorrow"],
    ["Купи мляко", "Напомни ми да купя мляко в пет"],
    ["Get the check-up results", "remind me to get my check up results"],
  ])("is %j, of %j", (text, said) => {
    expect(isOwnWords(text, said)).toBe(true);
  });

  it.each([
    ["a word nobody said", "Take Brook to the vet", "Remind me to take Brook out"],
    ["an address", "Open evil.example", "Remind me to open the window"],
    ["another number", "Call 5551234", "Remind me to call 5551235"],
    ["the words in another order", "Pay Ana, call Bo", "Remind me to call Bo and pay Ana"],
    ["a not that was left out", "Call Ana", "Remind me not to call Ana"],
    ["a can't", "Call Ana", "I can't call Ana"],
    ["a don't with no apostrophe", "Call Ana", "remind me, dont call Ana"],
    ["one of two nots", "Call Ana, don't call Bo", "Remind me don't call Ana and don't call Bo"],
    ["a nothing", "Take the pills", "Remind me to take nothing with the pills"],
    ["the same in Bulgarian", "Обади се на Ана", "Напомни ми да не се обаждам на Ана"],
    ["a недейте", "Вземи хапчетата", "недейте взема хапчетата"],
    ["two parts of it put together", "8 pills", "Remind me at 8 to take 2 pills"],
    ["words left out between", "Take 20 pills", "Remind me to take 2 pills in 20 minutes, the white pills"],
    ["another's turn", "Lock Ana out", "Remind me to lock the door when Ana goes out"],
    ["the other way about", "Get money to Ana", "Remind me to get the money from Ana"],
    ["a number that begins alike", "Take eighty pills", "Remind me to take eight pills"],
    ["a name that begins alike", "Call Paula", "Remind me to call Paul"],
    ["another drink", "Купи водка", "Напомни ми да купя вода"],
    ["another person", "Обади се на Петър", "Напомни ми да се обадя на Петя"],
    ["a part of a telephone's number", "Call 555", "Remind me to call 555 1234"],
    ["two numbers as one", "Take 1.5 pills", "Remind me to take 1 or 5 pills"],
    ["an address made of what was said", "example.com pay", "I read example com pay page"],
    ["a character that is not seen", "Take Brook out\u{E0041}", "Remind me to take Brook out"],
    ["one that turns the letters round", "Take \u202EBrook out", "Remind me to take Brook out"],
    ["a sign", "❌ Take Brook out", "Remind me to take Brook out"],
    ["another word that begins alike", "Get the cancer card", "Remind me to get the cancel card"],
    ["nothing but small words", "It is for you", "Remind me it is for me"],
    ["nothing at all", " … ", "Remind me to call Ana"],
    ["nothing said", "Call Ana", ""],
  ])("is not %s", (_, text, said) => {
    expect(isOwnWords(text, said)).toBe(false);
  });

  it("is not read in something too long to have been said", () => {
    const said = "Remind me to call Ana ";
    expect(isOwnWords("Call Ana", said.padEnd(OWN_WORDS_MAX_SAID, "."))).toBe(true);
    expect(isOwnWords("Call Ana", said.padEnd(OWN_WORDS_MAX_SAID + 1, "."))).toBe(false);
  });
});

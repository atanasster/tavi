import { describe, expect, it } from "vitest";

import { withHints } from "../../src/features/door/hints.js";

const phrases = [
  { phrase: "Zlatina", soundsLike: ["Slatina", "Zlatino"] },
  { phrase: "Tavi", soundsLike: ["tabby", "tabby cat"] },
  { phrase: "Slatina", soundsLike: ["Zlatina hill"] },
  { phrase: "Пирин", soundsLike: ["Перин"], lang: "bg" as const },
  // As a Mac's file names have it: the letter, then its mark.
  { phrase: "Байкал", soundsLike: ["Ба\u0438\u0306кал", "бойкал"], lang: "bg" as const },
];

describe("the names a household gave", () => {
  it.each([
    ["Call slatina, please.", "en", "Call Zlatina, please."],
    // The longest heard at a place, and what was written is not read again.
    ["Hey TABBY CAT and tabby", "en", "Hey Tavi and Tavi"],
    ["Zlatina hill", "en", "Slatina"],
    // Whole words, in the language it is said in.
    ["Slatinas and mislatina", "en", "Slatinas and mislatina"],
    ["Отиваме на перин.", "bg", "Отиваме на Пирин."],
    ["Отиваме на перин.", "en", "Отиваме на перин."],
    ["До байкал и Бои\u0306кал.", "bg", "До Байкал и Байкал."],
    ["", "en", ""],
  ] as const)("are written in place of what was heard: %s", (heard, lang, written) => {
    expect(withHints(heard, lang, { phrases })).toBe(written);
  });
});

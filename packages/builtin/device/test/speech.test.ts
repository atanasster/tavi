import { describe, expect, it } from "vitest";

import {
  CLAUSE_CHUNK_MIN_CHARS,
  SHORT_FIRST_CLAUSE_CHARS,
  SpeechChunker,
  asksQuestion,
  cleanMarkdown,
  scriptLanguage,
  speakable,
} from "../src/speech.js";

/** Streams `text` into a chunker a few characters at a time, as a model would, and answers every chunk it spoke. */
function streamed(text: string, language = "en", step = 3): string[] {
  const chunker = new SpeechChunker(language);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += step) chunks.push(...chunker.push(text.slice(i, i + step)));
  return [...chunks, ...chunker.end()];
}

describe("asksQuestion", () => {
  it("is a piece that ends with a question mark, before any closing quote or bracket", () => {
    expect(["Shall I set it?", "Ще го включа ли? ", '"Five?"', "(at five?)", "Really?!", "Is it five?…"].map(asksQuestion)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(["It is set.", "Why? Because it rang.", ""].map(asksQuestion)).toEqual([false, false, false]);
  });
});

describe("scriptLanguage", () => {
  it("is Bulgarian for Cyrillic, English for Latin, and nothing with no words or words of both", () => {
    expect(scriptLanguage("Утре ще вали.")).toBe("bg");
    expect(scriptLanguage("It rains on example.com")).toBe("en");
    expect(scriptLanguage("Пусни Bohemian Rhapsody от Queen.")).toBeUndefined();
    expect(scriptLanguage("21 °C.")).toBeUndefined();
  });
});

describe("SpeechChunker", () => {
  it("reads each chunk in its own script's language when asked to, one with no letters in the one before", () => {
    const chunker = new SpeechChunker("en", { detect: true });
    const pieces = [...chunker.pushPieces("Утре е 21 °C. 5%. Spotify Premium струва 10 евро. It is 3 dollars. "), ...chunker.endPieces()];
    expect(pieces.map((piece) => [piece.language, piece.text])).toEqual([
      ["bg", "Утре е двадесет и един градус по Целзий."],
      ["bg", "пет процента."],
      // A name in the other script keeps the sentence's language.
      ["bg", "Spotify Premium струва десет евро."],
      ["en", "It is three dollars."],
    ]);
    // Without, the language it was made with reads everything.
    const fixed = new SpeechChunker("en");
    expect([...fixed.pushPieces("Утре е 5%. "), ...fixed.endPieces()].map((piece) => [piece.language, piece.text])).toEqual([
      ["en", "Утре е five percent."],
    ]);
  });

  it("says where each piece ends in the text pushed, across lines, a dropped fence and carriage returns", () => {
    const text = "Sure. It is sunny.\r\n```\ncode\n```\nBye now.";
    const chunker = new SpeechChunker("en");
    const pieces = [];
    for (let i = 0; i < text.length; i += 4) pieces.push(...chunker.pushPieces(text.slice(i, i + 4)));
    pieces.push(...chunker.endPieces());
    const pushed = text.replace(/\r/g, "");
    expect(pieces.map((piece) => [piece.text, pushed.slice(0, piece.end)])).toEqual([
      ["Sure.", "Sure."],
      ["It is sunny.", "Sure. It is sunny."],
      ["Bye now.", pushed],
    ]);
  });

  it("speaks each sentence as soon as it closes", () => {
    const chunker = new SpeechChunker("en");
    expect(chunker.push("Sure, I can help")).toEqual([]);
    expect(chunker.push(" with that. Here")).toEqual(["Sure, I can help with that."]);
    expect(chunker.push(" is the rest!")).toEqual([]);
    expect(chunker.end()).toEqual(["Here is the rest!"]);
  });

  it("closes a long clause at a comma, a short one not", () => {
    const long = `${"word ".repeat(Math.ceil(CLAUSE_CHUNK_MIN_CHARS / 5))}then more, and the end.`;
    const chunks = streamed(long);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.endsWith("then more,")).toBe(true);
    expect(streamed("Yes, sure. Bye.")).toEqual(["Yes, sure.", "Bye."]);
  });

  it("with a short first chunk, closes the first clause at a comma once it is short, and the rest as before", () => {
    const text = "Sure thing, the weather today is sunny, with a light breeze in the afternoon and clear skies, then rain.";
    const short = new SpeechChunker("en", { firstClauseMinChars: SHORT_FIRST_CLAUSE_CHARS });
    expect([...short.push(text), ...short.end()]).toEqual([
      // "Sure thing," is under 20 characters: the first clause runs to the next comma.
      "Sure thing, the weather today is sunny,",
      "with a light breeze in the afternoon and clear skies, then rain.",
    ]);
    const usual = new SpeechChunker("en");
    expect([...usual.push(text), ...usual.end()]).toEqual([
      "Sure thing, the weather today is sunny, with a light breeze in the afternoon and clear skies,",
      "then rain.",
    ]);
    // Streamed a few characters at a time, as the model writes it, the cuts are the same.
    const piecewise = new SpeechChunker("en", { firstClauseMinChars: SHORT_FIRST_CLAUSE_CHARS });
    const pieces: string[] = [];
    for (let at = 0; at < text.length; at += 3) pieces.push(...piecewise.push(text.slice(at, at + 3)));
    expect([...pieces, ...piecewise.end()]).toEqual([
      "Sure thing, the weather today is sunny,",
      "with a light breeze in the afternoon and clear skies, then rain.",
    ]);
    // A first line with nothing to say is dropped, and the first chunk said is still the short one.
    const ruled = new SpeechChunker("en", { firstClauseMinChars: SHORT_FIRST_CLAUSE_CHARS });
    expect([...ruled.push(`---\n${text}`), ...ruled.end()]).toEqual([
      "Sure thing, the weather today is sunny,",
      "with a light breeze in the afternoon and clear skies, then rain.",
    ]);
  });

  it("never cuts inside a number, a URL, inline code or a link", () => {
    expect(streamed("It costs 1,234.50 today. See https://example.com/a.b?c=1. Done.")).toEqual([
      "It costs one thousand two hundred thirty-four point five zero today.",
      "See example.com.",
      "Done.",
    ]);
    expect(streamed("Run `a. b` now. Read [the docs. Here](https://x.io/y) please.")).toEqual([
      "Run a. b now.",
      "Read the docs. Here please.",
    ]);
  });

  it("drops fenced code whole and reads lists, headings and tables as plain lines", () => {
    const reply = [
      "# Plan",
      "Here it is:",
      "```ts",
      "const x = 1. // never spoken",
      "```",
      "- **First** step",
      "2. Second _step_",
      "| Day | Max |",
      "| --- | --- |",
      "| Mon | 21°C |",
    ].join("\n");
    expect(streamed(reply, "en", 2)).toEqual([
      "Plan",
      "Here it is:",
      "First step",
      "Second step",
      "Day, Max",
      "Mon, twenty-one degrees Celsius",
    ]);
  });

  it("says nothing for a reply that is only markup", () => {
    expect(streamed("```\ncode\n```\n---\n")).toEqual([]);
  });
});

describe("cleanMarkdown", () => {
  it("keeps words and drops markers", () => {
    expect(cleanMarkdown("> **Note:** see ![a chart](x.png) and ~~old~~ <b>new</b>")).toBe("Note: see a chart and old new");
    expect(cleanMarkdown("snake_case stays, _emphasis_ goes")).toBe("snake_case stays, emphasis goes");
  });
});

describe("speakable", () => {
  it("writes English numbers, times, money, units and ordinals out", () => {
    expect(speakable("At 9:05 and 15:00 on the 22nd, it was -3 °C.", "en")).toBe(
      "At nine oh five and fifteen o'clock on the twenty-second, it was minus three degrees Celsius.",
    );
    expect(speakable("$1 or €2.50, 40% off, 1 km away at 50 km/h.", "en")).toBe(
      "one dollar or two euros and fifty cents, forty percent off, one kilometer away at fifty kilometers per hour.",
    );
    expect(speakable("In 2026 there were 1,000,000 of them.", "en")).toBe("In two thousand twenty-six there were one million of them.");
    // A long digit run (a phone number, an id) is read digit by digit.
    expect(speakable("Call 0888123456.", "en")).toBe("Call zero eight eight eight one two three four five six.");
  });

  it("writes Bulgarian numbers out with „и“ before the last part, and agreement in the hours and thousands", () => {
    expect(speakable("Часът е 15:05, а срещата е в 1:00.", "bg")).toBe("Часът е петнадесет и пет, а срещата е в един час.");
    expect(speakable("21 души, 105 лева, 1120 метра и 2021 г.", "bg")).toBe(
      "двадесет и едно души, сто и пет лева, хиляда сто и двадесет метра и две хиляди двадесет и едно г.",
    );
    expect(speakable("Навън е 21 °C, вятър 30 км/ч, отстъпка 15%.", "bg")).toBe(
      "Навън е двадесет и един градус по Целзий, вятър тридесет километра в час, отстъпка петнадесет процента.",
    );
    expect(speakable("Цена 1 200 лв., 3,5 кг.", "bg")).toBe("Цена хиляда и двеста лева, три цяло и пет килограма.");
    expect(speakable("22 000 души", "bg")).toBe("двадесет и две хиляди души");
  });

  it("reads an angle and a distance a device that moves says, in either language", () => {
    expect(speakable("I turned 90° to the left, then 1° more, and moved 30 cm.", "en")).toBe(
      "I turned ninety degrees to the left, then one degree more, and moved thirty centimeters.",
    );
    expect(speakable("Обърнах се на 90° и минах 21 см.", "bg")).toBe(
      "Обърнах се на деветдесет градуса и минах двадесет и един сантиметър.",
    );
  });

  it("leaves another language's numbers to its TTS engine", () => {
    expect(speakable("Es ist 15:05 und 21 °C.", "de")).toBe("Es ist 15:05 und 21 °C.");
  });

  it("reads a fraction's digits one by one, and money's two decimals as cents", () => {
    expect(speakable("€2.05, $0.99, $1.00, £3.50 and 3.14159", "en")).toBe(
      "two euros and five cents, ninety-nine cents, one dollar, three pounds and fifty pence and three point one four one five nine",
    );
    expect(speakable("0,05 и 3,25 и $1,50", "bg")).toBe("нула цяло нула пет и три цяло и двадесет и пет и един долар и петдесет цента");
  });

  it("reads each language's own number format: no NaN from a space, no decimal from an English list", () => {
    expect(speakable("Room 4 101, pages 3,4 and $1,000", "en")).toBe(
      "Room four one hundred one, pages three,four and one thousand dollars",
    );
    expect(speakable("1 000 000 души", "bg")).toBe("един милион души");
  });

  it("agrees Bulgarian counted words with their number", () => {
    expect(speakable("$2, €2, 1%, 11%, 21 °C и 2 кг", "bg")).toBe(
      "два долара, две евро, един процент, единадесет процента, двадесет и един градус по Целзий и два килограма",
    );
  });

  it("reads versions, addresses, dates, midnight and seconds whole", () => {
    expect(speakable("v1.2.3 at 192.168.0.1 on 2026-12-02 at 24:00 or 12:30:45", "en")).toBe(
      "vone dot two dot three at one hundred ninety-two dot one hundred sixty-eight dot zero dot one on December second, two thousand twenty-six at midnight or twelve thirty and forty-five seconds",
    );
    expect(speakable("На 2026-12-02 в 24:00", "bg")).toBe("На втори декември две хиляди двадесет и шеста година в полунощ");
    expect(speakable("2000-01-10", "bg")).toBe("десети януари две хиляди година");
  });

  it("puts a scale before the currency, and leaves a number run into a letter alone", () => {
    expect(speakable("$2.5 billion, $5k, 5G and x2", "en")).toBe("two point five billion dollars, five thousand dollars, 5G and x2");
  });
});

describe("SpeechChunker edge cases", () => {
  it("closes a sentence behind a closing quote or emphasis, but not after an abbreviation or an initial", () => {
    expect(streamed('**Done.** Next. "Hi." Then. „Да.“ Добре.')).toEqual(["Done.", "Next.", '"Hi."', "Then.", "„Да.“", "Добре."]);
    expect(streamed("Use e.g. salt. Ask Dr. Smith or J. Doe. Цена 5 лв. за кг.", "en")).toEqual([
      "Use e.g. salt.",
      "Ask Dr. Smith or J. Doe.",
      "Цена five лв. за кг.",
    ]);
  });

  it("drops a fence indented under a list item, and reads inline triple backticks as code", () => {
    expect(streamed("- Run it:\n    ```sh\n    rm -rf x.\n    ```\n```js x``` is fine. Bye.")).toEqual([
      "Run it:",
      "js x is fine.",
      "Bye.",
    ]);
  });

  it("reads a long line once, and an unmatched bracket does not hold cuts for the rest of it", () => {
    const long = `${"word ".repeat(4000)}end.`;
    const started = performance.now();
    expect(streamed(long, "en", 4)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(250);
    expect(streamed(`See [this ${"x ".repeat(200)}. And more. Done.`)).toEqual([`See [this ${"x ".repeat(200)}.`, "And more.", "Done."]);
  });
});

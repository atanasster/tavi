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
      "At nine oh five and three PM on the twenty-second, it was minus three degrees Celsius.",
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
      "двадесет и един души, сто и пет лева, хиляда сто и двадесет метра и две хиляди двадесет и първа година.",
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
    expect(speakable("2000-01-10", "bg")).toBe("десети януари двехилядна година");
  });

  it("puts a scale before the currency, and leaves a number run into a letter alone", () => {
    expect(speakable("$2.5 billion, $5k, 5G and x2", "en")).toBe("two point five billion dollars, five thousand dollars, 5G and x2");
  });
});

/** Each written form and what is said for it. */
const said = (language: string, forms: Readonly<Record<string, string>>): void => {
  expect(Object.fromEntries(Object.keys(forms).map((form) => [form, speakable(form, language)]))).toEqual(forms);
};

describe("speakable, on the digits a voice model writes", () => {
  it("reads English times, on a 12- or a 24-hour clock, and their ranges", () => {
    said("en", {
      "It is 14:05.": "It is two oh five PM.",
      "at 2:30 PM": "at two thirty PM",
      "9:00 AM to 5 p.m. today": "nine AM to five PM today",
      "Open 09:00–19:00": "Open nine o'clock to seven PM",
      "until 9 p.m. Then": "until nine PM. Then",
      "0:30": "twelve thirty AM",
    });
  });

  it("reads Bulgarian times, with their mark or without, and their ranges", () => {
    said("bg", {
      "в 14:30": "в четиринадесет и тридесет",
      "в 14:30 ч.": "в четиринадесет и тридесет часа.",
      "в 14.30 ч. утре": "в четиринадесет и тридесет часа утре",
      "14:00 часа": "четиринадесет часа",
      "08:00–17:30": "осем часа до седемнадесет и тридесет",
      "От 10 до 12 ч.": "От десет до дванадесет часа.",
      "в 1 ч.": "в един час.",
      "1/2 ч. път": "половин час път",
    });
  });

  it("reads a price with its sign, code or word on either side, cents and all", () => {
    said("en", {
      "$187.62": "one hundred eighty-seven dollars and sixty-two cents",
      "4,212.30 dollars": "four thousand two hundred twelve dollars and thirty cents",
      "4,212.30 US dollars": "four thousand two hundred twelve dollars and thirty cents",
      "268.40 USD": "two hundred sixty-eight dollars and forty cents",
      "€1.29/L": "one euro and twenty-nine cents per liter",
      "-$5": "minus five dollars",
      "¥7,770": "seven thousand seven hundred seventy yen",
    });
    said("bg", {
      "191,35 долара": "сто деветдесет и един долар и тридесет и пет цента",
      "1,29 €": "едно евро и двадесет и девет цента",
      "1.29 евро/л": "едно евро и двадесет и девет цента за литър",
      "4 180,70 USD": "четири хиляди сто и осемдесет долара и седемдесет цента",
      "3,50 лв. днес": "три лева и петдесет стотинки днес",
      "1 долар": "един долар",
      "1,1735 долара": "едно цяло едно седем три пет долара",
      "2,5 милиона евро": "две цяло и пет милиона евро",
    });
  });

  it("reads a figure copied from an English page by its own marks in Bulgarian", () => {
    said("bg", {
      "4,212.30 долара": "четири хиляди двеста и дванадесет долара и тридесет цента",
      "6,871.15": "шест хиляди осемстотин седемдесет и едно цяло и петнадесет",
      "1,200,000 души": "един милион и двеста хиляди души",
      "4.212,30": "четири хиляди двеста и дванадесет цяло и тридесет",
    });
  });

  it("reads every dash a model writes for a minus, and a plus", () => {
    for (const dash of ["-", "\u2011", "\u2212", "\u2013"]) {
      expect(speakable(`${dash}4 °C`, "en")).toBe("minus four degrees Celsius");
      expect(speakable(`до ${dash}4 °C`, "bg")).toBe("до минус четири градуса по Целзий");
    }
    said("en", { "+0.4% (-2.2 %)": "plus zero point four percent (minus two point two percent)", "~26": "about twenty-six" });
    said("bg", { "+2.0%": "плюс два процента", "-2,3%": "минус две цяло и три процента" });
  });

  it("reads narrow spaces, a bare C and either script's letters in a temperature", () => {
    said("en", { "31\u202f°C": "thirty-one degrees Celsius", "a high of 17\u202fC and": "a high of seventeen degrees Celsius and" });
    said("en", { "6\u202f871.15 points": "six thousand eight hundred seventy-one point one five points" });
    said("bg", {
      "26\u202f°С": "двадесет и шест градуса по Целзий",
      "74 °C (165 °F)": "седемдесет и четири градуса по Целзий (сто шестдесет и пет градуса по Фаренхайт)",
    });
  });

  it("tells a range from a score", () => {
    said("en", {
      "5-7 minutes": "five to seven minutes",
      "17–20 °C": "seventeen to twenty degrees Celsius",
      "-8 °C – -1 °C": "minus eight degrees Celsius to minus one degree Celsius",
      "won 3-1": "won three to one",
      "1939–1945": "nineteen thirty-nine to nineteen forty-five",
    });
    said("bg", {
      "5–7 минути": "пет до седем минути",
      "2-3 часа": "два до три часа",
      "Мачът завърши 1-3.": "Мачът завърши едно на три.",
      "3:1": "три на едно",
      "Лудогорец 0 - 1 Славия": "Лудогорец нула на едно Славия",
    });
  });

  it("reads dates in words and years as people say them", () => {
    said("en", {
      "on December 23": "on December twenty-third",
      "on July 20, 1969.": "on July twentieth, nineteen sixty-nine.",
      "23 December 2026": "the twenty-third of December, two thousand twenty-six",
      "24, 25 and 26 December": "the twenty-fourth, twenty-fifth and twenty-sixth of December",
      "It fell in 1989.": "It fell in nineteen eighty-nine.",
      "the 1990s": "the nineteen nineties",
      "the 2000s": "the two thousands",
      "12/24/2026": "December twenty-fourth, two thousand twenty-six",
      "1989 people": "one thousand nine hundred eighty-nine people",
    });
    said("bg", {
      "На 28 декември.": "На двадесет и осми декември.",
      "24, 25 и 26 декември": "двадесет и четвърти, двадесет и пети и двадесет и шести декември",
      "20 юли 1969 г. Това": "двадесети юли хиляда деветстотин шестдесет и девета година. Това",
      "през 681 г. хан": "през шестстотин осемдесет и първа година хан",
      "през 1945 година": "през хиляда деветстотин четиридесет и пета година",
      "през 1900 г. беше": "през хиляда и деветстотна година беше",
      "23.12.2026": "двадесет и трети декември две хиляди двадесет и шеста година",
      "на 5 г. и": "на пет години и",
      "500 г месо": "петстотин грама месо",
      "от 500 г. брашно": "от петстотин грама брашно",
      "1500 г захар": "хиляда и петстотин грама захар",
    });
  });

  it("agrees a plain Bulgarian number with the word after it", () => {
    said("bg", {
      "1 минута": "една минута",
      "21 минути": "двадесет и една минути",
      "21 минута": "двадесет и една минута",
      "21 часа": "двадесет и един часа",
      "1 час": "един час",
      "2 часа": "два часа",
      "2 дни": "два дни",
      "2 милиона": "два милиона",
      "2 минути": "две минути",
      "2 яйца": "две яйца",
      "2 места": "две места",
      "1 дете": "едно дете",
      "1 от 5": "едно от пет",
      "1 или 2 пъти": "един или два пъти",
      "-1 до 10 °C": "минус един до десет градуса по Целзий",
      "1-2 минути": "една до две минути",
      "1 млн. души": "един милион души",
    });
  });

  it("reads Bulgarian ordinals written with their ending", () => {
    said("bg", {
      "1-ви": "първи",
      "1-вият": "първият",
      "2-ра": "втора",
      "7-ма": "седма",
      "3-ма": "трима",
      "5-то": "пето",
      "20 век": "двадесети век",
    });
  });

  it("reads sums, fractions, slashes and phone numbers", () => {
    said("en", {
      "7 × 8 = 56": "seven times eight equals fifty-six",
      "144 / 12 = 12": "one hundred forty-four divided by twelve equals twelve",
      "10 - 3 = 7": "ten minus three equals seven",
      "2 1/2 cups": "two and a half cups",
      "¾ cup": "three quarters cup",
      "4/5": "four out of five",
      "555-1234": "five five five, one two three four",
    });
    said("bg", {
      "7 × 8 = 56": "седем по осем е петдесет и шест",
      "25% от 200 = 50": "двадесет и пет процента от двеста е петдесет",
      "0888 123 456": "нула осем осем осем, едно две три, четири пет шест",
    });
    expect(cleanMarkdown("7 * 8 = 56 and **bold** 5*6")).toBe("7 × 8 = 56 and bold 5 × 6");
  });

  it("leaves words and names alone", () => {
    for (const text of ["A twenty percent tip is seventeen dollars.", "Flight LH1703, gate B4, 5G"])
      expect(speakable(text, "en")).toBe(text);
    expect(speakable("Бензин А95", "bg")).toBe("Бензин А95");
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

  it("does not end a sentence after a time's or an amount's abbreviation, nor inside a price", () => {
    expect(streamed("It opens at 8 a.m. tomorrow. Bye.")).toEqual(["It opens at eight AM tomorrow.", "Bye."]);
    expect(streamed("Струва 1,5 млн. евро. Идва в 14:30 ч. утре.", "bg")).toEqual([
      "Струва едно цяло и пет милиона евро.",
      "Идва в четиринадесет и тридесет часа утре.",
    ]);
  });

  it("reads the narrow spaces a model writes about its figures, through the whole path", () => {
    expect(streamed("It closed at 6\u202f871.15, up 0.6\u202f%. About 7\u00a0770 yen. The Moon is 384\u2009400 km away.")).toEqual([
      "It closed at six thousand eight hundred seventy-one point one five, up zero point six percent.",
      "About seven thousand seven hundred seventy yen.",
      "The Moon is three hundred eighty-four thousand four hundred kilometers away.",
    ]);
    expect(streamed("Walk at 15\u202f30 with Sam.")).toEqual(["Walk at three thirty PM with Sam."]);
    expect(streamed("Златото е 4\u202f180,70 USD, а навън е \u20114\u202f°C.", "bg")).toEqual([
      "Златото е четири хиляди сто и осемдесет долара и седемдесет цента, а навън е минус четири градуса по Целзий.",
    ]);
    expect(cleanMarkdown("one\u00a0two\u202f three")).toBe("one two three");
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
    // The quickest of a few: a busy machine may hold up any one of them.
    const took = Array.from({ length: 5 }, () => {
      const started = performance.now();
      expect(streamed(long, "en", 4)).toHaveLength(1);
      return performance.now() - started;
    });
    expect(Math.min(...took)).toBeLessThan(250);
    expect(streamed(`See [this ${"x ".repeat(200)}. And more. Done.`)).toEqual([`See [this ${"x ".repeat(200)}.`, "And more.", "Done."]);
  });
});

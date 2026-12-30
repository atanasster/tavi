import { describe, expect, it } from "vitest";

import { peakOf, piecesOf, silence, spokenText, wavOf } from "../../src/features/speech/spoken-text.js";

describe("a text as a voice is to say it", () => {
  it("has no marks, addresses or code in it, and keeps the words", () => {
    const note = [
      "---",
      "title: Notes",
      "---",
      "# The plan",
      "",
      "Read **this** and _that_, then `run it`: see [the guide](https://example.com/a_(b)) or <https://example.com>.",
      "",
      "```sh",
      "rm -rf /",
      "```",
      "",
      "- [x] First, at https://example.com/x",
      "2. Second ![a cat](cat.png)",
      "> quoted ~~old~~ words",
      "",
      "| Name | Size |",
      "| :--- | ---: |",
      "| voice | 63 MB |",
      "",
      "---",
      "<!-- hidden --> A snake_case_name stays, 2 * 3 * 4 too. [ref][1]",
      "",
      "[1]: https://example.com/ref",
    ].join("\n");
    expect(spokenText(note)).toBe(
      [
        "The plan.",
        "",
        "Read this and that, then run it: see the guide or.",
        "",
        "First, at",
        "Second a cat",
        "quoted old words",
        "",
        "Name, Size",
        "voice, 63 MB",
        "",
        "A snake_case_name stays, 2 * 3 * 4 too. ref",
      ].join("\n"),
    );
    // A heading is a paragraph of its own, and ends as it was written.
    expect(spokenText("## Is it far?\nNo.")).toBe("Is it far?\n\nNo.");
    expect(spokenText("```\nonly code")).toBe("");
  });

  it("keeps prose that only looks like a mark: code closed on its line, a rule at the top, words between angle brackets", () => {
    expect(spokenText("```npm test``` runs them all.\n\nThen ship.")).toBe("npm test runs them all.\n\nThen ship.");
    expect(spokenText("---\nFirst part.\n\n---\n\nSecond part.")).toBe("First part.\n\nSecond part.");
    expect(spokenText('Take a <b and c> here, <br/> and <a href="x">this</a>.')).toBe("Take a <b and c> here, and this.");
    expect(spokenText("**bold _and_ `code`** with snake_case and 2 * 3 * 4")).toBe("bold and code with snake_case and 2 * 3 * 4");
  });

  it("takes no longer for a long line of marks than for its length", () => {
    const lines = ["*a ", "_a ", "`a ", "[a ", "<!-- ", "<a ", "~~a ", "| a ", "# #", "- "].map((mark) =>
      mark.repeat(100_000 / mark.length),
    );
    const begun = performance.now();
    for (const line of lines) {
      spokenText(line);
      spokenText(`# ${line}`);
    }
    expect(performance.now() - begun).toBeLessThan(2_000);
  });

  it("is cut into paragraphs, a long one at its sentences, and a long sentence between words", () => {
    expect(piecesOf("One.\nStill one.\n\nTwo!", 100)).toEqual([
      { text: "One. Still one.", pauseMs: 600 },
      { text: "Two!", pauseMs: 600 },
    ]);
    expect(piecesOf("Aaa bbb. Ccc ddd? Eee.", 12)).toEqual([
      { text: "Aaa bbb.", pauseMs: 250 },
      { text: "Ccc ddd?", pauseMs: 250 },
      { text: "Eee.", pauseMs: 600 },
    ]);
    const long = piecesOf(`${"word ".repeat(9)}end. Next.`, 20);
    expect(long.map(({ text }) => text)).toEqual(["word word word word", "word word word word", "word end. Next."]);
    expect(long.every(({ text }) => text.length <= 20)).toBe(true);
    expect(piecesOf("x".repeat(25), 10).map(({ text }) => text.length)).toEqual([10, 10, 5]);
    expect(piecesOf(" \n\n ", 10)).toEqual([]);
  });

  it("cuts a stretch with no mark in it into breaths, between words, with no pause between them", () => {
    // A voice makes such a stretch all at once: 2,000 characters of it took the engine past its memory.
    const run = piecesOf(`${"word ".repeat(300).trim()}. Then a short one.`, 2_000);
    // No stretch between two marks is longer than a breath.
    expect(Math.max(...run.flatMap(({ text }) => text.split(/[.,;:!?]/u).map((stretch) => stretch.length)))).toBeLessThanOrEqual(100);
    expect(run.length).toBeGreaterThanOrEqual(15);
    expect(run.map(({ text }) => text).join(" ")).toBe(`${"word ".repeat(300).trim()}. Then a short one.`);
    expect(run.map(({ pauseMs }) => pauseMs)).toEqual([...run.slice(1).map(() => 0), 600]);
    // Text with marks is left as it was: commas and sentences are breaths already.
    const marked = `${"One, two; three: four. ".repeat(80).trim()}`;
    expect(piecesOf(marked, 2_000)).toEqual([{ text: marked, pauseMs: 600 }]);
    // A word with no end is cut in itself.
    expect(piecesOf("a".repeat(250), 2_000).map(({ text }) => text.length)).toEqual([100, 100, 50]);
  });

  it("cleans a text made to be slow in a moment", () => {
    for (const unit of ["~", "[", "<!--", "*", "_", "`", "[a](", "#", "~~~\n", "<a "]) {
      const started = Date.now();
      spokenText(unit.repeat(Math.floor(100_000 / unit.length)));
      expect(Date.now() - started, unit).toBeLessThan(1_500);
    }
    // A fence of tildes is still a fence.
    expect(spokenText("Before.\n\n~~~\ncode\n~~~\n\nAfter.")).toBe("Before.\n\nAfter.");
    expect(spokenText("Before.\n\n~~~~ js\ncode\n~~~~\n\nAfter.")).toBe("Before.\n\nAfter.");
  });

  it("has no empty piece in it, whatever stands between its words", () => {
    const pieces = piecesOf(`One.${" ".repeat(500)}Two.\n\n${"x".repeat(45)}${" ".repeat(90)}y`, 40);
    expect(pieces.every(({ text }) => text !== "")).toBe(true);
    expect(
      pieces
        .map(({ text }) => text)
        .join(" ")
        .replace(/\s+/gu, " "),
    ).toBe(`One. Two. ${"x".repeat(40)} ${"x".repeat(5)} y`);
  });

  it("is a WAV of what was said, with its silences", () => {
    const wav = Buffer.from(wavOf([Int16Array.of(1, -2), silence(0.5, 4), Int16Array.of(300)], 22_050));
    expect(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 16) + wav.toString("latin1", 36, 40)).toBe("RIFFWAVEfmt data");
    expect([wav.readUInt32LE(4), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt32LE(28), wav.readUInt32LE(40)]).toEqual([
      36 + 10,
      1,
      22_050,
      44_100,
      10,
    ]);
    expect([wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48), wav.readInt16LE(52)]).toEqual([1, -2, 0, 300]);
    expect([peakOf(Int16Array.of(3, -32_768, 9)), peakOf(new Int16Array(4))]).toEqual([32_768, 0]);
  });
});

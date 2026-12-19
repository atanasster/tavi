import { describe, expect, it } from "vitest";

import { speechText } from "../../src/lib/speech-text.js";

describe("speechText", () => {
  it("takes off emphasis, inline code and strike-through, keeping their words", () => {
    expect(speechText("I'm the **gpt-oss-20b** model, *really* __bold__ _soft_ ~~gone~~ and `rm -f x`.")).toBe(
      "I'm the gpt-oss-20b model, really bold soft gone and rm -f x.",
    );
  });

  it("keeps a word's underscores and a lone star or multiplication", () => {
    expect(speechText("Call read_file_now with 6 * 7 stars.")).toBe("Call read_file_now with 6 * 7 stars.");
  });

  it("drops fence lines and says a fenced block's lines as written", () => {
    expect(speechText("Before:\n\n```python\nprint(6*7)  # **not** emphasis\n```\n\nAfter.")).toBe(
      "Before:\n\nprint(6*7)  # **not** emphasis\n\nAfter.",
    );
    expect(speechText("~~~\ncode\n~~~")).toBe("code");
  });

  it("keeps a link's text, a picture's alt text, and an autolink's address", () => {
    expect(speechText("See [the docs](https://example.com/a) and ![a mug](mug.jpg) or <https://example.com>.")).toBe(
      "See the docs and a mug or https://example.com.",
    );
  });

  it("takes off heading marks, quote marks, list markers, task boxes and rules", () => {
    expect(speechText("## Steps ##\n\n> quoted\n\n- one\n* two\n1. three\n2) four\n- [x] done\n\n---\n\nEnd")).toBe(
      "Steps\n\nquoted\n\none\ntwo\nthree\nfour\ndone\n\nEnd",
    );
  });

  it("says a table row's cells one after another, and its separator not at all", () => {
    expect(speechText("| Name | Size |\n|---|:---:|\n| mug | 12 cm |")).toBe("Name, Size\n\nmug, 12 cm");
  });
});

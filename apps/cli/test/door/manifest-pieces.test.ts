import { sha256Hex } from "@tavi/node-kit";
import { describe, expect, it } from "vitest";

import { manifestPieces } from "../../src/features/door/manifest-pieces.js";

const TEXT = '{"device":{"model":"оранжерия"},"manifest":1}';
const claim = { digest: sha256Hex(TEXT), bytes: Buffer.byteLength(TEXT) };
const piece = (n: number, text: string, last = false) => ({ type: "manifest" as const, n, text, last });

describe("a manifest in pieces", () => {
  it("is whole with its last piece, and may be begun again", () => {
    const pieces = manifestPieces(claim);
    pieces.ask();
    expect(pieces.take(piece(0, TEXT.slice(0, 10)))).toBe("more");
    expect(pieces.take(piece(0, TEXT.slice(0, 20)))).toBe("more");
    expect(pieces.take(piece(1, TEXT.slice(20, 30)))).toBe("more");
    expect(pieces.waited()).toBe(true);
    expect(pieces.take(piece(2, TEXT.slice(30), true))).toEqual({ text: TEXT });
    expect(pieces.waited()).toBe(false);
  });

  it("is wrong when nobody asked, out of order, too long, too short, or of another digest", () => {
    const unasked = manifestPieces(claim);
    expect(unasked.take(piece(0, TEXT, true))).toBe("wrong");
    for (const sent of [
      [piece(1, TEXT, true)],
      [piece(0, TEXT.slice(0, 10)), piece(2, TEXT.slice(10), true)],
      [piece(0, `${TEXT} `, true)],
      [piece(0, TEXT.slice(0, 10), true)],
      [piece(0, TEXT.replace("model", "modul"), true)],
    ]) {
      const pieces = manifestPieces(claim);
      pieces.ask();
      expect(sent.map((one) => pieces.take(one)).at(-1)).toBe("wrong");
      expect(pieces.waited()).toBe(false);
    }
  });
});

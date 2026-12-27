import { describe, expect, it } from "vitest";

import { LINK_HOME_PIECE_BYTES, linkChartPieces, LinkServerMessageSchema, type HomeChart } from "../src/index.js";

describe("the pieces of a chart", () => {
  const read = (pieces: ReturnType<typeof linkChartPieces>) =>
    pieces.map((piece) => {
      expect(LinkServerMessageSchema.parse(piece)).toEqual(piece);
      expect(new TextEncoder().encode(JSON.stringify(piece)).byteLength).toBeLessThanOrEqual(LINK_HOME_PIECE_BYTES);
      return piece;
    });

  it("are each within a line that a board can take, whatever was read", () => {
    const widest = (value: number): HomeChart => ({
      day: Array(144).fill(value),
      past: Array(30).fill([-30_000, -30_000, -30_000]),
      hours: Array(168).fill(value),
    });
    const [day, past, hours] = read(linkChartPieces(4_294_967_295, widest(30_000)));
    expect([day?.day?.[0], hours?.hours?.[0], past?.past?.[0]]).toEqual([30_000, 9_999, [-30_000, -30_000, -30_000]]);
    const [cold, , week] = read(linkChartPieces(4_294_967_295, widest(-30_000)));
    expect([cold?.day?.[0], week?.hours?.[0]]).toEqual([-9_999, -999]);
  });

  it("are one with nothing in it where nothing is known, and leave a gap as it is", () => {
    expect(read(linkChartPieces(7, {}))).toEqual([{ type: "chart", id: 7, n: 0, of: 1 }]);
    const hours = Array.from({ length: 168 }, (_, hour) => (hour % 24 === 3 ? null : 200));
    expect(read(linkChartPieces(7, { hours }))).toEqual([{ type: "chart", id: 7, n: 0, of: 1, hours }]);
  });
});

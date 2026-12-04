import { DESKTOP_TILE_GRID } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { screenChange } from "../../src/features/computer-use/screen-change.js";

const scale = { imageWidth: 1280, imageHeight: 800 };
const tiles = (changed: readonly number[] = []): string[] =>
  Array.from({ length: DESKTOP_TILE_GRID.columns * DESKTOP_TILE_GRID.rows }, (_, index) =>
    changed.includes(index) ? `new-${String(index)}` : `old-${String(index)}`,
  );

describe("whether an action changed the screen", () => {
  it("is unchanged when the bytes are, or when every tile hashes alike", () => {
    expect(screenChange({ data: "a", scale }, { data: "a", scale })).toEqual({ kind: "unchanged" });
    expect(screenChange({ data: "a", tileHashes: tiles(), scale }, { data: "b", tileHashes: tiles(), scale })).toEqual({
      kind: "unchanged",
    });
  });

  it("boxes the tiles that differ, in the screenshot's pixels, cut where the helper cuts them", () => {
    // Tiles 17 and 34: columns 1–2, rows 1–2 of the 16×10 grid; each tile 80×80 on a 1280×800 picture.
    const change = screenChange({ data: "a", tileHashes: tiles(), scale }, { data: "b", tileHashes: tiles([17, 34]), scale });
    expect(change).toEqual({ kind: "changed", changedRegion: { x: 80, y: 80, width: 160, height: 160 } });
    const odd = { imageWidth: 1000, imageHeight: 625 };
    const last = DESKTOP_TILE_GRID.columns * DESKTOP_TILE_GRID.rows - 1;
    expect(screenChange({ data: "a", tileHashes: tiles(), scale: odd }, { data: "b", tileHashes: tiles([last]), scale: odd })).toEqual({
      kind: "changed",
      changedRegion: { x: 937, y: 562, width: 63, height: 63 },
    });
  });

  it("says changed, with no region, when the sizes differ or there are no hashes to compare", () => {
    expect(screenChange({ data: "a", scale }, { data: "a", scale: { imageWidth: 640, imageHeight: 400 } })).toEqual({ kind: "changed" });
    expect(screenChange({ data: "a", scale }, { data: "b", scale })).toEqual({ kind: "changed" });
    expect(screenChange({ data: "a", tileHashes: ["x"], scale }, { data: "b", tileHashes: ["x"], scale })).toEqual({ kind: "changed" });
  });
});

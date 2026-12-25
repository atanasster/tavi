// @vitest-environment jsdom
import { unitLabel } from "@tavi/contracts";
import { encode } from "uqr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { scanLabel } from "../../../src/features/settings/scan-label.js";

/** The pixels of a picture `edge` wide with that code in it, `dot` pixels a module; with none, a white one. */
function picture(text: string | undefined, edge = 400, dot = 8): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(edge * edge * 4).fill(255);
  if (text === undefined) return pixels;
  const { data } = encode(text, { border: 4 });
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let line = y * dot; line < (y + 1) * dot; line += 1)
        pixels.fill(0, (line * edge + x * dot) * 4, (line * edge + (x + 1) * dot) * 4);
    });
  });
  for (let alpha = 3; alpha < pixels.length; alpha += 4) pixels[alpha] = 255;
  return pixels;
}

function shows(data: Uint8ClampedArray, edge = 400) {
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", async () => ({ width: edge, height: edge, close }));
  const context = { drawImage: () => undefined, getImageData: () => ({ data, width: edge, height: edge }) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  return close;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a photo of a unit's label", () => {
  it("is read as what its code says, and let go", async () => {
    const label = unitLabel("5f".repeat(16), "48151623");
    const close = shows(picture(label));
    expect(await scanLabel(new Blob())).toBe(label);
    expect(close).toHaveBeenCalledOnce();
  });

  it("is nothing without a code", async () => {
    const close = shows(picture(undefined));
    expect(await scanLabel(new Blob())).toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
  });
});

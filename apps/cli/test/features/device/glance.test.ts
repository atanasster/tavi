import { describe, expect, it } from "vitest";

import {
  DEFAULT_GLANCE_EDGE,
  DETAIL_MAX_EDGE,
  detailEdgeOf,
  framePixels,
  glanceEdgeOf,
  predictedGlanceMs,
  type VisionBench,
} from "../../../src/features/device/glance.js";

/** A bench where every image token takes `msPerToken` and every 1000 pixels make one token. */
function bench(msPerToken: number): VisionBench {
  return {
    connectionId: "box",
    model: "qwen3.5-2b",
    measuredAt: "2026-12-03T00:00:00.000Z",
    samples: [224, 448, 768].map((edge) => {
      const imageTokens = Math.round(framePixels(edge) / 1000);
      return { edge, imageTokens, promptMs: imageTokens * msPerToken };
    }),
  };
}

describe("the camera's glance size", () => {
  it("is 448 with no measurement, whatever the budget", () => {
    expect(glanceEdgeOf(undefined, 4000)).toBe(DEFAULT_GLANCE_EDGE);
    expect(glanceEdgeOf(undefined, 500)).toBe(448);
    expect(glanceEdgeOf({ ...bench(10), samples: [] }, 4000)).toBe(448);
    expect(glanceEdgeOf({ ...bench(10), samples: [{ edge: 448, imageTokens: 0, promptMs: 0 }] }, 4000)).toBe(448);
  });

  it("predicts a glance's time from the bench's tokens per pixel and milliseconds per token", () => {
    // 768 × 576 pixels make about 442 tokens at one per thousand pixels; at 10 ms each, about 4.4 s (the samples'
    // tokens are whole numbers, so within a few ms).
    expect(predictedGlanceMs(bench(10), 768)).toBeCloseTo((framePixels(768) / 1000) * 10, -1);
  });

  it("is the largest size that reads within the budget", () => {
    // A fast board: even 768 (≈442 tokens) reads within 4 s at 5 ms a token.
    expect(glanceEdgeOf(bench(5), 4000)).toBe(768);
    // 20 ms a token: 448 (≈150 tokens, 3 s) fits 4 s; 560 (≈235 tokens, 4.7 s) does not.
    expect(glanceEdgeOf(bench(20), 4000)).toBe(448);
    // A longer budget allows more.
    expect(glanceEdgeOf(bench(20), 10_000)).toBe(768);
    // Nothing fits: the smallest.
    expect(glanceEdgeOf(bench(1000), 4000)).toBe(224);
  });

  it("is one size smaller at conserve and the smallest at minimal, never refused", () => {
    expect(glanceEdgeOf(bench(5), 4000, "conserve")).toBe(560);
    expect(glanceEdgeOf(undefined, 4000, "conserve")).toBe(336);
    expect(glanceEdgeOf(bench(1000), 4000, "conserve")).toBe(224);
    expect(glanceEdgeOf(bench(5), 4000, "minimal")).toBe(224);
  });

  it("looks closer at the next size up, at most 1024, and refuses a closer look while the board is pressed", () => {
    expect(detailEdgeOf(448)).toEqual({ edge: 560 });
    expect(detailEdgeOf(768)).toEqual({ edge: DETAIL_MAX_EDGE });
    expect(detailEdgeOf(DETAIL_MAX_EDGE)).toEqual({ edge: DETAIL_MAX_EDGE });
    expect(detailEdgeOf(448, "conserve")).toEqual({ refused: expect.stringContaining("closer look") });
    expect(detailEdgeOf(448, "minimal")).toHaveProperty("refused");
  });
});

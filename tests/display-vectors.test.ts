import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DISPLAY_VECTORS_PATH, displayVectors, serializeDisplayVectors } from "../scripts/display-vectors.mjs";

describe("the display's test vectors", () => {
  it("are what faceStep gives now (regenerate: pnpm --filter @tavi/contracts run build && node scripts/display-vectors.mjs)", () => {
    expect(readFileSync(DISPLAY_VECTORS_PATH, "utf8")).toBe(serializeDisplayVectors(displayVectors()));
  });

  it("show a sad face after a failed turn and a mouth that moves with the voice", () => {
    const { channels, scenarios } = displayVectors();
    const at = (scenario: string, frame: number, channel: string) =>
      scenarios.find((one) => one.name.startsWith(scenario))?.faces[frame]?.[channels.indexOf(channel)] ?? Number.NaN;
    expect(at("sad after", 30, "mouthCurve")).toBeLessThan(-10);
    expect(at("sad after", 79, "mouthCurve")).toBeGreaterThan(at("sad after", 30, "mouthCurve"));
    const mouth = Array.from({ length: 40 }, (_, frame) => at("a turn", 46 + frame, "mouthOpen"));
    expect(Math.max(...mouth)).toBeGreaterThan(50);
    expect(new Set(mouth).size).toBeGreaterThan(5);
    // Shaped: the width moves with the shapes (D wider, F puckered), and the mouth opens wide on D.
    const width = (frame: number) => at("speaking with mouth shapes", frame, "mouthWidth");
    // Frames 11–14 are D and 27–30 F, each over the mood's width as its spring settles toward happy's.
    expect(width(14) - width(29)).toBeGreaterThan(30);
    expect(at("speaking with mouth shapes", 14, "mouthOpen")).toBe(80);
  });
});

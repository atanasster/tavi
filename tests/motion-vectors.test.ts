import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { MOTION_VECTORS_PATH, motionVectors, serializeMotionVectors } from "../scripts/motion-vectors.mjs";

describe("the motion test vectors", () => {
  it("are what the realiser gives now (regenerate: pnpm --filter @tavi/contracts run build && node scripts/motion-vectors.mjs)", () => {
    expect(readFileSync(MOTION_VECTORS_PATH, "utf8")).toBe(serializeMotionVectors(motionVectors()));
  });

  it("record a head that attends within the envelope and one that turns fully with faceVoice", () => {
    const { scenarios } = motionVectors();
    const last = (name: string) => scenarios.find((one) => one.name.startsWith(name))?.poses.at(-1);
    expect(Math.abs(last("attends within")?.panDeg ?? Number.NaN)).toBeLessThanOrEqual(20);
    expect(last("turns fully")?.panDeg).toBeCloseTo(60, 0);
  });
});

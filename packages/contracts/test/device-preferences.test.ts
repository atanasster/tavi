import { describe, expect, it } from "vitest";

import {
  learnedVoiceSectors,
  sectorOfVoiceIgnoreDirectionKey,
  voiceIgnoreDirectionKey,
  voiceSectorsOverlap,
  withLearnedSectors,
} from "../src/index.js";

const rules = (sectors: { fromDeg: number; toDeg: number; label?: string }[]) => ({ sectors, beams: [], minConfidence: 0.6 });

describe("device preferences kept as memories", () => {
  it("names a learned sector in its key, and reads only keys under the prefix", () => {
    expect(voiceIgnoreDirectionKey({ fromDeg: 165, toDeg: -165 })).toBe("voice.ignoreDirection.165..-165");
    expect(sectorOfVoiceIgnoreDirectionKey("voice.ignoreDirection.165..-165")).toEqual({ fromDeg: 165, toDeg: -165 });
    expect(sectorOfVoiceIgnoreDirectionKey("voice.ignoreDirection.0..170")).toBeUndefined();
    expect(sectorOfVoiceIgnoreDirectionKey("reply.language")).toBeUndefined();
  });

  it("applies an approved sector within the floor, and nothing under another key or past 60°", () => {
    const sectors = learnedVoiceSectors([
      { key: "voice.ignoreDirection.130..160", value: { fromDeg: 130, toDeg: 160, label: "learned" } },
      { key: "voice.ignoreDirection.0..90", value: { fromDeg: 0, toDeg: 90 } },
      { key: "voice.ignoreDirection.bad", value: "130..160" },
      { key: "display.textScale", value: { fromDeg: 10, toDeg: 20 } },
    ]);
    expect(sectors).toEqual([{ fromDeg: 130, toDeg: 160, label: "learned" }]);
  });

  it("puts the person's own sectors first, skips a learned one overlapping them, and keeps four in all", () => {
    expect(voiceSectorsOverlap({ fromDeg: 170, toDeg: -170 }, { fromDeg: -175, toDeg: -150 })).toBe(true);
    expect(voiceSectorsOverlap({ fromDeg: 10, toDeg: 20 }, { fromDeg: 30, toDeg: 40 })).toBe(false);
    const own = [{ fromDeg: 120, toDeg: 150, label: "tv" }];
    const learned = [
      { fromDeg: 140, toDeg: 170 },
      { fromDeg: -90, toDeg: -60 },
      { fromDeg: -40, toDeg: -10 },
      { fromDeg: 20, toDeg: 50 },
      { fromDeg: 60, toDeg: 90 },
    ];
    expect(withLearnedSectors(rules(own), learned).sectors).toEqual([
      own[0],
      { fromDeg: -90, toDeg: -60 },
      { fromDeg: -40, toDeg: -10 },
      { fromDeg: 20, toDeg: 50 },
    ]);
  });
});

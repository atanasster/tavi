import { describe, expect, it } from "vitest";

import {
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  formatVoiceIgnoreDirections,
  ignoredSpeechOf,
  inVoiceSector,
  newerDeviceFieldOf,
  parseVoiceIgnoreBeams,
  parseVoiceIgnoreDirections,
  sectorWidthDeg,
  voiceDirectionRulesOf,
} from "../src/index.js";

describe("voice.ignoreDirections", () => {
  it("reads sectors with labels, one wrapping through 180, and prints them back", () => {
    const sectors = parseVoiceIgnoreDirections("130..160:tv, 170..-170 , -90..-60:radio");
    expect(sectors).toEqual([
      { fromDeg: 130, toDeg: 160, label: "tv" },
      { fromDeg: 170, toDeg: -170 },
      { fromDeg: -90, toDeg: -60, label: "radio" },
    ]);
    expect(formatVoiceIgnoreDirections(sectors ?? [])).toBe("130..160:tv,170..-170,-90..-60:radio");
    expect(parseVoiceIgnoreDirections("none")).toEqual([]);
    expect(formatVoiceIgnoreDirections([])).toBe("none");
  });

  it("refuses a sector wider than 120 degrees, an empty one, one out of range, and more than four", () => {
    for (const bad of ["-100..100", "10..10", "150..200", "0..10,20..30,40..50,60..70,80..90", "130-160", "130..160:", "a..b"])
      expect(parseVoiceIgnoreDirections(bad), bad).toBeUndefined();
    expect(sectorWidthDeg({ fromDeg: 170, toDeg: -170 })).toBe(20);
  });

  it("holds a direction within a sector, its edges included, through 180 too", () => {
    expect(inVoiceSector({ fromDeg: 130, toDeg: 160 }, 145)).toBe(true);
    expect(inVoiceSector({ fromDeg: 130, toDeg: 160 }, 130)).toBe(true);
    expect(inVoiceSector({ fromDeg: 130, toDeg: 160 }, 161)).toBe(false);
    expect(inVoiceSector({ fromDeg: 170, toDeg: -170 }, 180)).toBe(true);
    expect(inVoiceSector({ fromDeg: 170, toDeg: -170 }, -175)).toBe(true);
    expect(inVoiceSector({ fromDeg: 170, toDeg: -170 }, 0)).toBe(false);
  });

  it("reads beams each once, 0 to 15", () => {
    expect(parseVoiceIgnoreBeams("2, 5")).toEqual([2, 5]);
    expect(parseVoiceIgnoreBeams("none")).toEqual([]);
    for (const bad of ["16", "2,2", "-1", "1.5", "x"]) expect(parseVoiceIgnoreBeams(bad), bad).toBeUndefined();
  });
});

describe("ignoredSpeechOf", () => {
  const rules = voiceDirectionRulesOf({ voiceIgnoreDirections: [{ fromDeg: 130, toDeg: 160, label: "tv" }], voiceIgnoreBeams: [5] });

  it("ignores speech from a marked sector or beam, and acts on any other, on none and on an unsure one", () => {
    expect(rules.minConfidence).toBe(0.6);
    expect(ignoredSpeechOf({ azimuthDeg: 145, confidence: 0.9 }, rules)).toEqual({
      by: "sector",
      sector: { fromDeg: 130, toDeg: 160, label: "tv" },
      azimuthDeg: 145,
    });
    expect(ignoredSpeechOf({ beam: 5 }, rules)).toEqual({ by: "beam", beam: 5 });
    expect(ignoredSpeechOf({ azimuthDeg: 0, beam: 2 }, rules)).toBeUndefined();
    expect(ignoredSpeechOf(undefined, rules)).toBeUndefined();
    expect(ignoredSpeechOf({ azimuthDeg: 145, confidence: 0.5 }, rules)).toBeUndefined();
    expect(ignoredSpeechOf({ azimuthDeg: 145 }, voiceDirectionRulesOf({}))).toBeUndefined();
  });
});

describe("device protocol fields by version", () => {
  it("names a speech source from a connection below 10, and never a sensor's own source", () => {
    expect(DEVICE_PROTOCOL_VERSION).toBe(20);
    const said = { action: "utterance", text: "Stop", utteranceId: "u1", source: { azimuthDeg: 145 } };
    expect(newerDeviceFieldOf(said, DEVICE_PROTOCOL_MIN_VERSION)).toEqual({ field: "source", since: 10 });
    expect(newerDeviceFieldOf(said, 10)).toBeUndefined();
    expect(newerDeviceFieldOf({ action: "brief", taskId: "t1" } as never, 10)).toEqual({ field: "taskId", since: 11 });
    expect(newerDeviceFieldOf({ action: "brief", taskId: "t1" } as never, 11)).toBeUndefined();
    expect(newerDeviceFieldOf({ action: "notice", noticeId: "fire-0001", answer: "said" } as never, 11)).toEqual({
      field: "noticeId",
      since: 12,
    });
    const sensed = { action: "sensor", source: "cam0" };
    expect(newerDeviceFieldOf(sensed, DEVICE_PROTOCOL_MIN_VERSION)).toBeUndefined();
    const watch = { action: "watch", cameras: [{ id: "cam0" }, { id: "door", source: "eye" }] };
    expect(newerDeviceFieldOf(watch, 13)).toEqual({ field: "cameras.source", since: 14 });
    expect(newerDeviceFieldOf({ ...watch, cameras: [{ id: "cam0" }] } as never, 13)).toBeUndefined();
  });
});

import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { matchFastIntent } from "../../../src/features/device/intents.js";
import {
  DEVICE_DIRECTIONS_FILE,
  type DirectionLine,
  deviceDirectionsLog,
  roundedAzimuth,
  sectorToLearn,
} from "../../../src/features/device/voice-learning.js";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
/** `count` requests from `azimuthDeg`, `dismissed` of them dismissed, `daysAgo` days before now. */
const requests = (azimuthDeg: number, count: number, dismissed: number, daysAgo = 1): DirectionLine[] => {
  const at = new Date(NOW - daysAgo * DAY).toISOString();
  return [
    ...Array.from({ length: count }, () => ({ at, azimuthDeg, outcome: "acted" as const })),
    ...Array.from({ length: dismissed }, () => ({ at, azimuthDeg, outcome: "dismissed" as const })),
  ];
};

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("learning where speech to ignore comes from", () => {
  it("proposes a 30° sector once five dismissals within 30 days gather there, and four do not", () => {
    expect(sectorToLearn([...requests(140, 2, 2), ...requests(145, 2, 2)], NOW)).toBeUndefined();
    const learned = sectorToLearn([...requests(140, 3, 3), ...requests(150, 2, 2), ...requests(-20, 10, 1)], NOW);
    expect(learned).toEqual({ sector: { fromDeg: 130, toDeg: 160, label: "learned" }, dismissals: 5 });
  });

  it("needs the dismissals to be 60% of the requests from there, and counts only the last 30 days", () => {
    // Five of ten: the person also talks from there.
    expect(sectorToLearn(requests(140, 10, 5), NOW)).toBeUndefined();
    // Six of ten: enough.
    expect(sectorToLearn(requests(140, 10, 6), NOW)?.dismissals).toBe(6);
    expect(sectorToLearn(requests(140, 5, 5, 31), NOW)).toBeUndefined();
  });

  it("centres a sector behind the device across 180°", () => {
    const learned = sectorToLearn([...requests(175, 3, 3), ...requests(-175, 2, 2)], NOW);
    expect(learned?.sector).toEqual({ fromDeg: 165, toDeg: -165, label: "learned" });
    expect(roundedAzimuth(-178)).toBe(180);
    expect(roundedAzimuth(92)).toBe(90);
  });

  it("keeps the log as numbers, private to the owner, and reads it back", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tavi-directions-"));
    folders.push(folder);
    const log = deviceDirectionsLog(folder);
    await log.append({ at: new Date(NOW).toISOString(), azimuthDeg: 145, outcome: "acted" });
    await log.append({ at: new Date(NOW).toISOString(), azimuthDeg: 145, outcome: "dismissed" });
    expect((await log.read()).map((line) => line.outcome)).toEqual(["acted", "dismissed"]);
    const path = join(folder, DEVICE_DIRECTIONS_FILE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toBe(
      '{"at":"2026-12-06T12:00:00.000Z","azimuthDeg":145,"outcome":"acted"}\n{"at":"2026-12-06T12:00:00.000Z","azimuthDeg":145,"outcome":"dismissed"}\n',
    );
  });

  it('hears "not you" in English and Bulgarian, and keeps "stop" apart', () => {
    for (const said of ["I wasn't talking to you.", "Tavi, not you", "That wasn't for you"])
      expect(matchFastIntent(said, "en"), said).toEqual({ kind: "notYou" });
    for (const said of ["Не говорех на теб", "това не беше за теб"]) expect(matchFastIntent(said, "bg"), said).toEqual({ kind: "notYou" });
    expect(matchFastIntent("stop", "en")).toEqual({ kind: "stop" });
    expect(matchFastIntent("not you again, tell me a joke", "en")).toBeUndefined();
  });
});

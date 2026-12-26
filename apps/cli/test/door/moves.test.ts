import { describe, expect, it } from "vitest";

import {
  floorSense,
  isElsewhere,
  isOtherLean,
  leanData,
  motionSense,
  nearest,
  targetSense,
  type Lean,
} from "../../src/features/door/moves.js";

const G = 9.81;
const every = (stepMs: number, untilMs: number): readonly number[] =>
  Array.from({ length: Math.floor(untilMs / stepMs) + 1 }, (_, at) => at * stepMs);

describe("a ranger", () => {
  const range = (distanceMm: number, status = "valid") => ({ type: "range", distanceMm, status });
  const ahead = { bearingDeg: 10, fieldDeg: 40 };

  it("says how far the nearest thing is, that nothing came back, and nothing of a bad reading", () => {
    expect(nearest({}, range(811.6))).toEqual({ mm: 812, deg: 0 });
    expect(nearest(ahead, range(30, "too-close"))).toEqual({ mm: 30, deg: 10 });
    expect(nearest(ahead, range(0, "nothing-in-reach"))).toEqual({ mm: null, deg: 10 });
    expect(nearest(ahead, range(500, "bad"))).toBeUndefined();
    expect(nearest({ bearingDeg: 270 }, range(99_999))).toEqual({ mm: 40_000, deg: -90 });
  });

  it("finds the nearest zone of a grid and point of a turn, and which way it is", () => {
    const zones = [range(900), range(400, "bad"), range(700), range(0, "nothing-in-reach")];
    expect(nearest(ahead, { type: "zones", columns: 2, rows: 2, zones })).toEqual({ mm: 700, deg: 0, sensor: "tof" });
    const nothing = zones.map(() => range(0, "nothing-in-reach"));
    expect(nearest(ahead, { type: "zones", columns: 2, rows: 2, zones: nothing })).toEqual({ mm: null, deg: 10, sensor: "tof" });
    const point = (angleDeg: number, distanceMm: number, quality = 9) => ({ angleDeg, distanceMm, quality });
    expect(nearest(ahead, { type: "scan", points: [point(0, 900), point(-90, 300, 0), point(185, 450)] })).toEqual({
      mm: 450,
      deg: -165,
      sensor: "lidar",
    });
    expect(nearest(ahead, { type: "scan", points: [point(0, 900, 0)] })).toMatchObject({ mm: null });
    expect(nearest(ahead, { type: "scan", points: [] })).toBeUndefined();
  });

  it("refuses what is no measurement, and passes over what it does not know", () => {
    for (const bad of [
      { type: "range", distanceMm: "near", status: "valid" },
      { type: "range", distanceMm: 1, status: "fine" },
      { type: "zones", columns: 0, rows: 1, zones: [] },
      { type: "zones", columns: 2, zones: [range(1), range(2)] },
      { type: "zones", columns: 2, rows: 2, zones: [range(1), range(2)] },
      { type: "scan", points: [{}] },
    ])
      expect(nearest({}, bad), JSON.stringify(bad)).toBe("malformed");
    expect(nearest({}, { type: "echo" })).toBeUndefined();
  });

  it("is elsewhere two centimetres or a twentieth off, or ten degrees round, over the back too", () => {
    const at = (mm: number | null, deg = 0) => ({ mm, deg });
    expect(isElsewhere(at(100), at(119))).toBe(false);
    expect(isElsewhere(at(100), at(120))).toBe(true);
    expect(isElsewhere(at(1_000), at(1_049))).toBe(false);
    expect(isElsewhere(at(1_000), at(950))).toBe(true);
    expect(isElsewhere(at(1_000, 176), at(1_000, -175))).toBe(false);
    expect(isElsewhere(at(1_000, 175), at(1_000, -175))).toBe(true);
    expect(isElsewhere(at(null, 0), at(null, 90))).toBe(false);
    expect(isElsewhere(at(null), at(1_000))).toBe(true);
  });
});

describe("a floor sensor", () => {
  const floor = (reflectance: number) => ({ type: "floor", reflectance });

  it("says an edge once the floor is gone for a moment, and that it is back", () => {
    const sense = floorSense();
    for (const at of every(50, 1_000)) expect(sense(floor(0.6), at)).toBe(false);
    expect(sense(floor(0.05), 1_050)).toBe(false);
    expect(sense(floor(0.6), 1_060)).toBe(false);
    expect(sense(floor(0.05), 1_100)).toBe(false);
    expect(sense(floor(0.05), 1_130)).toBe(true);
    expect(sense(floor(0.6), 1_150)).toBe(false);
  });

  it("sees a drop it was switched on over, and rides a dark floor without one", () => {
    const over = floorSense();
    over(floor(0.01), 0);
    expect(over(floor(0.01), 30)).toBe(true);
    const dark = floorSense();
    for (const at of every(50, 500)) expect(dark(floor(0.1), at)).toBe(false);
    expect(dark(floor(2), 600)).toBe("malformed");
  });
});

describe("a motion sensor", () => {
  const report = (kind: string, ms2: readonly number[]) => ({ type: "imu", report: kind, ms2, status: 3 });
  const tap = (double = false) => ({ type: "imu", report: "tap", axes: [], double, status: 3 });

  it("says a fall with how long it was, and neither a knock nor a drop onto something soft", () => {
    const falls = (freeMs: number, landing: number) => {
      const sense = motionSense();
      const seen = every(10, 1_500).map((at) => {
        const z = at < 500 ? G : at < 500 + freeMs ? 0.5 : at === 500 + freeMs ? landing : G;
        return sense(report("acceleration", [0, 0, z]), at);
      });
      return { seen: seen.flatMap((one) => (one !== "malformed" && one.happened !== undefined ? [one.happened] : [])), sense };
    };
    const { seen, sense } = falls(300, 60);
    expect(seen).toEqual([{ kind: "motion.fall", data: { freefallMs: 300 } }]);
    // Its landing is no tap.
    expect(sense(tap(), 1_700)).toEqual({});
    expect(sense(tap(true), 2_000)).toEqual({ happened: { kind: "motion.tap", data: { count: 2 } } });
    expect(falls(100, 60).seen).toEqual([]);
    expect(falls(300, 12).seen).toEqual([]);
  });

  it("says once that it was picked up, and again only after it settled", () => {
    const sense = motionSense();
    const lifts = (from: number): number =>
      every(20, 200).filter((at) => {
        const read = sense(report("linear-acceleration", [0, 0, 2]), from + at);
        return read !== "malformed" && read.happened?.kind === "motion.pickup";
      }).length;
    const rests = (from: number, forMs: number): void => {
      for (const at of every(20, forMs)) sense(report("linear-acceleration", [0, 0, 0.1]), from + at);
    };
    expect(sense(report("gravity", [0, 0, G]), 0)).toEqual({});
    expect(lifts(0)).toBe(0);
    rests(300, 1_100);
    expect(lifts(1_500)).toBe(1);
    rests(1_800, 500);
    expect(lifts(2_400)).toBe(0);
    rests(2_700, 1_100);
    // Moved along a table is not picked up.
    for (const at of every(20, 200)) expect(sense(report("linear-acceleration", [3, 0, 0]), 3_900 + at)).toEqual({});
  });

  it("says how it leans once it held still, lying on its side too", () => {
    const sense = motionSense();
    const leans = (ms2: readonly number[], from: number, forMs = 500): Lean | undefined => {
      const all = every(100, forMs).map((at) => sense(report("gravity", ms2), from + at));
      const last = all.at(-1);
      return last === "malformed" ? undefined : last?.lean;
    };
    const up = leans([0, 0, G], 0);
    expect(up === undefined ? undefined : leanData(up)).toEqual({ upright: true, pitchDeg: 0, rollDeg: 0 });
    expect(leans([0, G, 0], 600, 400)).toBeUndefined();
    const side = leans([0, G, 0], 1_100);
    expect(side === undefined ? undefined : leanData(side)).toEqual({ upright: false, pitchDeg: 0, rollDeg: 90 });
    const lean = (deg: number): Lean => ({
      upright: true,
      gravity: [G * Math.sin((deg * Math.PI) / 180), 0, G * Math.cos((deg * Math.PI) / 180)],
    });
    expect(isOtherLean(lean(0), lean(9))).toBe(false);
    expect(isOtherLean(lean(0), lean(11))).toBe(true);
    expect(isOtherLean(lean(0), { ...lean(0), upright: false })).toBe(true);
  });

  it("refuses a report that is not whole, and passes over those it makes nothing of", () => {
    const sense = motionSense();
    expect(sense({ type: "imu", report: "gravity", ms2: [0, 0] }, 0)).toBe("malformed");
    expect(sense({ type: "imu", report: "warmth" }, 0)).toBe("malformed");
    expect(sense({ type: "imu", report: "stability", class: "on-table", status: 3 }, 0)).toEqual({});
  });
});

describe("a radar that places people", () => {
  it("has somebody there until it placed nobody for five seconds", () => {
    const sense = targetSense();
    const frame = (count: number) => ({ type: "targets", targets: Array.from({ length: count }, () => ({ xMm: 1, yMm: 1, speedCmS: 0 })) });
    expect(sense(frame(0), 0)).toBe(false);
    expect(sense(frame(1), 100)).toBe(true);
    expect(sense(frame(0), 200)).toBe(true);
    expect(sense(frame(2), 4_000)).toBe(true);
    expect(sense(frame(0), 5_000)).toBe(true);
    expect(sense(frame(0), 9_999)).toBe(true);
    expect(sense(frame(0), 10_000)).toBe(false);
    expect(sense(frame(4), 10_100)).toBe("malformed");
    expect(sense({ type: "targets", targets: [{}] }, 10_200)).toBe("malformed");
  });
});

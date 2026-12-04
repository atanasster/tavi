import { describe, expect, it } from "vitest";

import { cpuTimeMs, footprintMb, median, parseArgs, procStatCpuMs, verdict } from "../scripts/profile-screens.mjs";

const quiet = (rssMb: number, heapMb: number, cpuMs: number) => ({ rssMb, heapMb, cpuMs });

describe("profile-screens", () => {
  it("attaches four screens by default, one at the device and three on the network", () => {
    expect(parseArgs([])).toMatchObject({ screens: 4, local: 1 });
    expect(parseArgs(["--screens", "2"])).toMatchObject({ screens: 2, local: 1 });
    expect(parseArgs(["--screens", "1", "--local", "2"])).toMatchObject({ screens: 1, local: 1 });
  });

  it("refuses more screens than the owner takes, or more on the network than three", () => {
    expect(() => parseArgs(["--screens", "5"])).toThrow(/from 1 to 4/);
    expect(() => parseArgs(["--local", "3"])).toThrow(/from 0 to 2/);
    expect(() => parseArgs(["--local", "0"])).toThrow(/at most 3 screens attach on the network/);
    expect(() => parseArgs(["--screen", "2"])).toThrow(/unknown option/);
    expect(() => parseArgs(["--out"])).toThrow(/--out takes a path/);
    expect(() => parseArgs(["--client", "--screens", "2"])).toThrow(/--client takes a path/);
  });

  it("reads ps's CPU time and footprint's total", () => {
    expect(cpuTimeMs("0:00.52")).toBe(520);
    expect(cpuTimeMs("1:02.50")).toBe(62_500);
    expect(cpuTimeMs("1-02:00:00")).toBe(26 * 3_600_000);
    expect(cpuTimeMs("01:02:03")).toBe(3_723_000);
    expect(footprintMb("node [42]: 64-bit    Footprint: 162 MB (16384 bytes per page)")).toBe(162);
    expect(footprintMb("bash [7]: 64-bit    Footprint: 5120 KB (16384 bytes per page)")).toBe(5);
    expect(() => footprintMb("footprint: no such process")).toThrow(/no total/);
  });

  it("reads Linux's CPU time in ticks from /proc, a name with spaces and parentheses included", () => {
    const stat = "4242 (node (tavi) serve) S 1 4242 4242 0 -1 4194304 1234 0 0 0 152 48 0 0 20 0 11 0 99 0 0";
    expect(procStatCpuMs(stat, 100)).toBe(2_000);
    expect(procStatCpuMs(stat, 250)).toBe(800);
    expect(() => procStatCpuMs("4242 (node) S 1", 100)).toThrow(/no CPU time/);
  });

  it("judges the median round against the target, so one noisy round does not decide it", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    const within = verdict([
      { none: quiet(160, 94.5, 0), screens: quiet(161, 94.9, 170) },
      { none: quiet(161, 94.9, 0), screens: quiet(162, 95.0, 0) },
      { none: quiet(162, 95.0, 10), screens: quiet(162, 95.3, 0) },
    ]);
    expect(within).toMatchObject({ addedRssMb: 1, addedCpuMs: 0, withinRss: true, withinCpu: true });
    expect(within.addedHeapMb).toBeCloseTo(0.3);
    expect(verdict([{ none: quiet(160, 90, 0), screens: quiet(163, 93, 50) }])).toMatchObject({ withinRss: false, withinCpu: false });
  });
});

import { describe, expect, it } from "vitest";

import { startSweepLoop } from "../src/schedulers/sweep-loop.js";

describe("a sweep loop that is held", () => {
  it("runs no sweep while held, and sweeps again once let go", async () => {
    let held = true;
    let runs = 0;
    const swept: number[] = [];
    const loop = startSweepLoop({
      intervalMs: 60_000,
      every: () => () => undefined,
      held: async () => held,
      run: async () => {
        runs += 1;
        return runs;
      },
      onSwept: (result) => void swept.push(result),
      onError: (error) => {
        throw error;
      },
    });
    expect(await loop.sweep()).toBeUndefined();
    expect(runs).toBe(0);
    held = false;
    expect(await loop.sweep()).toBe(1);
    expect(swept).toEqual([1]);
    await loop.stop();
  });
});

import { serialLock } from "@tavi/node-kit";
import { delay } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WholeFaultList } from "../../src/features/device/fault-lists.js";
import { boardFaults } from "../../src/features/door/faults.js";

/** The lists of faults of a board, over time: which the owner is given, how old, and when again. */

const SECOND = 1_000;
const list = (codes: readonly string[], more: Partial<WholeFaultList> = {}): WholeFaultList => ({
  ...{ list: "stored", from: null, ageS: 0, codes, more: false },
  ...more,
});

describe("a board's lists of faults at its door", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function board() {
    /** `slow`: how long it takes over each piece. */
    const owner = { takes: true, slowMs: 0, given: [] as string[] };
    const inTurn = serialLock();
    const connects = () =>
      boardFaults(
        async ({ list: id, from = "", ageS, n, last, codes }) => {
          owner.given.push(`${id}${from} ${String(ageS)}s ${String(n)}${last ? "." : ""} ${codes.join(",")}`);
          if (owner.slowMs > 0) await delay(owner.slowMs);
          return owner.takes;
        },
        () => Date.now(),
        inTurn,
      );
    return { owner, faults: connects(), connects };
  }
  const settled = async (): Promise<unknown> => await vi.advanceTimersByTimeAsync(0);

  it("are given again until the owner takes them, as old as they are by then, the last of each alone", async () => {
    const { owner, faults } = board();
    owner.takes = false;
    faults.holds(list(["P0420"], { ageS: 90 }), 0);
    await settled();
    expect(owner.given.splice(0)).toEqual(["stored 90s 0. P0420"]);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    faults.holds(list(["P0171"], { ageS: 5 }), 0);
    faults.holds(list([], { from: "7E8" }), 0);
    await settled();
    expect(owner.given.splice(0)).toEqual(["stored 5s 0. P0171", "stored7E8 0s 0. "]);
    owner.takes = true;
    // Half a minute after the first that it did not take: what comes meanwhile puts that off no more.
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(owner.given.splice(0)).toEqual(["stored 25s 0. P0171", "stored7E8 20s 0. "]);
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    expect(owner.given).toEqual([]);
    // Taken, they are given again only to an owner that begins anew.
    faults.retry();
    await settled();
    expect(owner.given).toEqual([]);
    faults.retry(true);
    await settled();
    expect(owner.given).toHaveLength(2);
  });

  it("are given in their pieces, one after another, and none after the first that is not taken", async () => {
    const { owner, faults } = board();
    const codes = Array.from({ length: 20 }, (_, n) => `C${String(n)}`);
    faults.holds(list(codes), 0);
    await settled();
    expect(owner.given.splice(0).map((said) => said.split(" ")[2])).toEqual(["0", "1."]);
    owner.takes = false;
    faults.holds(list(codes.slice(1)), 0);
    await settled();
    expect(owner.given.splice(0)).toHaveLength(1);
    // At once where the owner may take it now, and no more once the board is gone.
    owner.takes = true;
    faults.retry();
    await settled();
    expect(owner.given.splice(0)).toHaveLength(2);
    owner.takes = false;
    faults.holds(list([]), 0);
    await settled();
    faults.close();
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(owner.given).toHaveLength(1);
  });

  it("are given whole, one after another, where the board is back while those of its last connection are still given", async () => {
    const { owner, faults, connects } = board();
    owner.slowMs = SECOND;
    const codes = Array.from({ length: 20 }, (_, n) => `C${String(n)}`);
    faults.holds(list(codes), 0);
    await settled();
    faults.close();
    connects().holds(list(codes.slice(1)), 0);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(owner.given.map((said) => said.split(/[ ,]/).slice(2, 4))).toEqual([
      ["0", "C0"],
      ["1.", "C16"],
      ["0", "C1"],
      ["1.", "C17"],
    ]);
  });

  it("are each given in turn, where one of them comes all the time", async () => {
    const { owner, faults } = board();
    for (let n = 0; n < 64; n += 1) faults.holds(list([], { from: `F${String(n)}` }), 0);
    await settled();
    expect(owner.given.splice(0)).toHaveLength(64);
    faults.holds(list(["P0420"], { from: "F1" }), 0);
    for (let n = 0; n < 10; n += 1) {
      faults.holds(list([], { from: "F0" }), 0);
      await vi.advanceTimersByTimeAsync(3 * SECOND);
    }
    expect(owner.given.filter((said) => said.includes("P0420"))).toHaveLength(1);
    expect(owner.given.length).toBeGreaterThan(3);
  });

  it("are held back from a board that floods, and the last of them is given all the same", async () => {
    const { owner, faults } = board();
    for (let n = 0; n < 200; n += 1) {
      faults.holds(list([`C${String(n)}`]), 0);
      await settled();
    }
    expect(owner.given).toHaveLength(64);
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(owner.given.at(-1)).toBe("stored 5s 0. C199");
    expect(owner.given).toHaveLength(65);
  });
});

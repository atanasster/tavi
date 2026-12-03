import { describe, expect, it } from "vitest";

import { createClockHold } from "../../src/runtime/clock-hold.js";

const LAST_SEEN = "2026-12-01T09:00:00.000Z";

/** A board's clock and its sync state, both moved by the test. */
function board(at: string, synced: boolean | undefined) {
  const state = { now: Date.parse(at), synced, asked: 0 };
  const hold = createClockHold({
    synced: async () => {
      state.asked += 1;
      return state.synced;
    },
    newestStored: async () => LAST_SEEN,
    now: () => state.now,
  });
  return { state, hold };
}

describe("a device's reminders and schedules while its clock cannot be trusted", () => {
  it("wait while the clock is not synchronised and reads earlier than the owner last saw, until NTP answers", async () => {
    const { state, hold } = board("2026-11-30T12:00:00.000Z", false);
    expect(await hold.held()).toBe(true);
    state.synced = true;
    // The sync state is asked again a minute later at most.
    state.now += 60_000;
    expect(await hold.held()).toBe(false);
    // Released for good: a later step back does not hold again.
    state.synced = false;
    state.now -= 3_600_000;
    expect(await hold.held()).toBe(false);
  });

  it("go on with no network once the clock passes what it last saw", async () => {
    const { state, hold } = board("2026-12-01T08:59:00.000Z", false);
    expect(await hold.held()).toBe(true);
    state.now = Date.parse("2026-12-01T09:00:00.000Z");
    expect(await hold.held()).toBe(false);
  });

  it("never wait for a clock that is ahead, synchronised, or that cannot say", async () => {
    expect(await board("2026-12-02T00:00:00.000Z", false).hold.held()).toBe(false);
    expect(await board("2026-11-30T00:00:00.000Z", true).hold.held()).toBe(false);
    expect(await board("2026-11-30T00:00:00.000Z", undefined).hold.held()).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { REAL_DEVICE_TIME } from "../../../src/features/device/device-time.js";
import { homeIdleFold, type HomeIdleFoldDependencies } from "../../../src/features/device/idle-fold.js";

const WRITTEN = "2026-12-03T10:00:00.000Z";
const MINUTE = 60_000;

/**
 * A Home last written at `WRITTEN`, idle `idleMs`, looked at `minutes` after it on both clocks; `stepped` moves the
 * wall clock alone, as a time sync does.
 */
function setup(overrides: Partial<HomeIdleFoldDependencies> = {}) {
  const state = { minutes: 0, stepped: 0, busy: false, lastWrite: WRITTEN as string | undefined };
  const prepared: string[] = [];
  const deps: HomeIdleFoldDependencies = {
    idleMs: async () => 10 * MINUTE,
    home: async () => ({ taskId: "home-1", threadId: "thread-home-1" }),
    busy: () => state.busy,
    lastWriteAt: async () => state.lastWrite,
    prepare: async ({ threadId }) => {
      prepared.push(threadId);
      return true;
    },
    now: () => Date.parse(WRITTEN) + state.minutes * MINUTE + state.stepped,
    time: { ...REAL_DEVICE_TIME, monotonicMs: () => state.minutes * MINUTE },
    ...overrides,
  };
  return { state, prepared, look: homeIdleFold(deps, new AbortController().signal) };
}

describe("Home's idle fold on a spoken device", () => {
  it("is prepared once Home has been idle the set time, once for each quiet stretch", async () => {
    const { state, prepared, look } = setup();
    state.minutes = 9;
    await look();
    expect(prepared).toEqual([]);
    state.minutes = 10;
    await look();
    expect(prepared).toEqual(["thread-home-1"]);
    state.minutes = 30;
    await look();
    expect(prepared).toHaveLength(1);
    // Home is written again (a turn), and is quiet again for the set time.
    state.lastWrite = "2026-12-03T10:40:00.000Z";
    state.minutes = 45;
    await look();
    expect(prepared).toHaveLength(1);
    state.minutes = 50;
    await look();
    expect(prepared).toHaveLength(2);
  });

  it("measures the quiet on the monotonic clock once it has seen the write, so a time sync folds no turn early", async () => {
    const { state, prepared, look } = setup();
    state.minutes = 1;
    await look();
    // NTP sets the wall clock a day on: Home has still been quiet two minutes, not a day.
    state.stepped = 24 * 60 * MINUTE;
    state.minutes = 2;
    await look();
    expect(prepared).toEqual([]);
    state.minutes = 10;
    await look();
    expect(prepared).toEqual(["thread-home-1"]);
    // Set back an hour, it holds no fold off: a turn written at the new time, quiet ten minutes, is folded.
    state.stepped = -60 * MINUTE;
    state.lastWrite = new Date(Date.parse(WRITTEN) + 11 * MINUTE - 60 * MINUTE).toISOString();
    state.minutes = 11;
    await look();
    state.stepped = -60 * MINUTE - 24 * 60 * MINUTE;
    state.minutes = 21;
    await look();
    expect(prepared).toHaveLength(2);
  });

  it("is never prepared while a turn runs, when it is off, or before Home has a turn", async () => {
    const busy = setup();
    busy.state.minutes = 20;
    busy.state.busy = true;
    await busy.look();
    expect(busy.prepared).toEqual([]);
    // It wrote nothing as it ended: the quiet still counts from when it was last seen running.
    busy.state.busy = false;
    busy.state.minutes = 29;
    await busy.look();
    expect(busy.prepared).toEqual([]);
    busy.state.minutes = 30;
    await busy.look();
    expect(busy.prepared).toHaveLength(1);

    const off = setup({ idleMs: async () => 0 });
    off.state.minutes = 600;
    await off.look();
    expect(off.prepared).toEqual([]);

    const none = setup({ home: async () => undefined });
    none.state.minutes = 600;
    await none.look();
    expect(none.prepared).toEqual([]);
  });

  it("says why a fold could not be prepared, and does not try again until Home is written again", async () => {
    const diagnostics: string[] = [];
    let tries = 0;
    const { state, look } = setup({
      prepare: async () => {
        tries += 1;
        throw new Error("no model");
      },
      onDiagnostic: (message) => void diagnostics.push(message),
    });
    state.minutes = 20;
    await look();
    await look();
    expect(tries).toBe(1);
    expect(diagnostics).toEqual(["Home's idle fold could not be prepared"]);
  });
});

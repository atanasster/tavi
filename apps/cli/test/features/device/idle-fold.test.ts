import { describe, expect, it } from "vitest";

import { homeIdleFold, type HomeIdleFoldDependencies } from "../../../src/features/device/idle-fold.js";

const WRITTEN = "2026-12-03T10:00:00.000Z";
const MINUTE = 60_000;

/** A Home last written at `WRITTEN`, idle `idleMs`, looked at `minutes` after it. */
function setup(overrides: Partial<HomeIdleFoldDependencies> = {}) {
  const state = { minutes: 0, busy: false, lastWrite: WRITTEN as string | undefined };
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
    now: () => Date.parse(WRITTEN) + state.minutes * MINUTE,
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

  it("is never prepared while a turn runs, when it is off, or before Home has a turn", async () => {
    const busy = setup();
    busy.state.minutes = 20;
    busy.state.busy = true;
    await busy.look();
    expect(busy.prepared).toEqual([]);
    busy.state.busy = false;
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

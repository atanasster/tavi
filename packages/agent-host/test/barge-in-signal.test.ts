import { TaviError, bargeInStop } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { throughBargeIn } from "../src/workflow/barge-in.js";

/** A side-effecting call that started before a barge-in finishes through it; any other stop still ends it. */
describe("throughBargeIn", () => {
  it("is not aborted by a barge-in, until its hard stop fires", () => {
    const turn = new AbortController();
    const hard = new AbortController();
    const call = throughBargeIn(turn.signal);
    turn.abort(bargeInStop(hard.signal));
    expect(turn.signal.aborted).toBe(true);
    expect(call.signal?.aborted).toBe(false);
    const later = new TaviError("STOPPED", "stopped");
    hard.abort(later);
    expect(call.signal?.aborted).toBe(true);
    expect(call.signal?.reason).toBe(later);
  });

  it("is aborted by any other stop, with its reason", () => {
    const turn = new AbortController();
    const call = throughBargeIn(turn.signal);
    const stop = new TaviError("STOPPED", "stopped");
    turn.abort(stop);
    expect(call.signal?.aborted).toBe(true);
    expect(call.signal?.reason).toBe(stop);
  });

  it("answers a signal already aborted, or none, as it is: a call not started yet sees the turn stopped", () => {
    const turn = new AbortController();
    turn.abort(bargeInStop(new AbortController().signal));
    expect(throughBargeIn(turn.signal).signal).toBe(turn.signal);
    expect(throughBargeIn(undefined).signal).toBeUndefined();
  });

  it("listens no longer once released", () => {
    const turn = new AbortController();
    const call = throughBargeIn(turn.signal);
    call.release();
    turn.abort(new TaviError("STOPPED", "stopped"));
    expect(call.signal?.aborted).toBe(false);
  });
});

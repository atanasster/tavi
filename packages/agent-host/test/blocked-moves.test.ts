import type { WorkflowMessage } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { heldByBlockedMove, movedAsAsked } from "../src/workflow/nodes/tools/moves.js";

const result = (toolName: string, output: unknown): WorkflowMessage => ({
  id: `tool-${toolName}`,
  role: "tool",
  text: "",
  toolName,
  output,
});

/** A step's moves are legs of one way: past a blocked one the rest are not run. */
describe("heldByBlockedMove", () => {
  it("holds every move after a blocked one, however many ran between", () => {
    const ran = [result("motion.move", { outcome: "blocked" }), result("memory.search", { hits: [] })];
    for (const move of ["motion.move", "motion.turn", "motion.look_at"]) expect(heldByBlockedMove(move, ran)).toContain("not run");
  });

  it("holds them on a replay, which answers with the blocked move's receipt", () => {
    const replayed = result("motion.move", { replayed: true, state: "accepted", receipt: { outcome: "blocked" } });
    expect(heldByBlockedMove("motion.turn", [replayed])).toContain("not run");
  });

  it("never holds a stop, another tool, or a move after one that was not blocked", () => {
    const blocked = [result("motion.move", { outcome: "blocked" })];
    expect(heldByBlockedMove("motion.stop", blocked)).toBeUndefined();
    expect(heldByBlockedMove("memory.search", blocked)).toBeUndefined();
    expect(heldByBlockedMove("motion.move", [])).toBeUndefined();
    expect(heldByBlockedMove("motion.move", [result("motion.turn", { outcome: "done" })])).toBeUndefined();
    expect(heldByBlockedMove("motion.move", [result("browser.click", { outcome: "blocked" })])).toBeUndefined();
  });
});

/** Whether a spoken turn may take another step: only from where it was asked to be. */
describe("movedAsAsked", () => {
  const asked: WorkflowMessage = { id: "asked", role: "assistant", text: "" };
  const done = result("motion.turn", { outcome: "done" });

  it("is so when every move of the last calls ended as asked, a replayed one too", () => {
    expect(movedAsAsked([asked, done])).toBe(true);
    expect(movedAsAsked([asked, done, result("memory.search", { hits: [] })])).toBe(true);
    expect(movedAsAsked([asked, result("motion.move", { replayed: true, state: "accepted", receipt: { outcome: "done" } })])).toBe(true);
  });

  it("is not after a move that ended any other way, was refused or never ran, or after a stop", () => {
    for (const outcome of ["blocked", "limit", "stopped"])
      expect(movedAsAsked([asked, done, result("motion.move", { outcome })])).toBe(false);
    expect(movedAsAsked([asked, done, result("motion.move", { error: "MOVE_BLOCKED" })])).toBe(false);
    expect(movedAsAsked([asked, done, result("motion.stop", { stopped: true })])).toBe(false);
  });

  it("reads the last calls only, and needs a move among them", () => {
    expect(movedAsAsked([])).toBe(false);
    expect(movedAsAsked([asked, done, { ...asked, id: "next" }, result("memory.search", { hits: [] })])).toBe(false);
    expect(movedAsAsked([asked, result("motion.move", { outcome: "blocked" }), { ...asked, id: "next" }, done])).toBe(true);
  });
});

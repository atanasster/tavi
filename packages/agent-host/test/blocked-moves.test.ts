import type { WorkflowMessage } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { heldByBlockedMove } from "../src/workflow/nodes/tools/moves.js";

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

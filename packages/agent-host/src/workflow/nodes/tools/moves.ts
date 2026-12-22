import { MOTION_TOOL_PREFIX, type MotionOutcome, type WorkflowMessage } from "@tavi/contracts";

/** A tool that moves the device; `motion.stop` never is, so a stop asked for after a block still runs. */
const moves = (toolName: string | undefined): boolean => toolName?.startsWith(MOTION_TOOL_PREFIX) === true && toolName !== "motion.stop";

/** How a move ended, from its result or, on a replay, from the receipt of it. */
function outcomeOf(output: unknown): unknown {
  const said = output as { readonly outcome?: unknown; readonly receipt?: { readonly outcome?: unknown } | null } | null | undefined;
  return said?.outcome ?? said?.receipt?.outcome;
}

/**
 * Why `toolName` is not run after the calls of its step that ran before it (`results`): the moves of one step are legs
 * of a way, each from where the last one ends, so past a blocked leg the rest would drive a way nobody asked for.
 */
export function heldByBlockedMove(toolName: string, results: readonly WorkflowMessage[]): string | undefined {
  if (!moves(toolName)) return undefined;
  const blocked = results.some((result) => moves(result.toolName) && outcomeOf(result.output) === ("blocked" satisfies MotionOutcome));
  return blocked ? "not run: something was in the way of an earlier move, so the device is not where this one starts" : undefined;
}

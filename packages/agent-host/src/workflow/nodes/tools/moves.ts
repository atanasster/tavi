import { MOTION_TOOL_PREFIX, type MotionOutcome, type WorkflowMessage } from "@tavi/contracts";

/** A tool that moves the device; `motion.stop` never is, so a stop asked for after a block still runs. */
export const canMove = (toolName: string | undefined): boolean =>
  toolName?.startsWith(MOTION_TOOL_PREFIX) === true && toolName !== "motion.stop";

/** How a move ended, from its result or, on a replay, from the receipt of it. */
function outcomeOf(output: unknown): unknown {
  const said = output as { readonly outcome?: unknown; readonly receipt?: { readonly outcome?: unknown } | null } | null | undefined;
  return said?.outcome ?? said?.receipt?.outcome;
}

/**
 * Whether the turn's last calls moved the device and every move ended as asked, so a way it is on may go on. Not after a
 * move that was blocked, cut short, stopped or refused: the device is not where the next leg starts.
 */
export function movedAsAsked(conversation: readonly WorkflowMessage[]): boolean {
  const results = conversation.slice(conversation.findLastIndex((message) => message.role === "assistant") + 1);
  const moved = results.filter((result) => result.role === "tool" && canMove(result.toolName));
  return (
    moved.length > 0 &&
    moved.every((result) => outcomeOf(result.output) === ("done" satisfies MotionOutcome)) &&
    !results.some((result) => result.toolName === "motion.stop")
  );
}

/**
 * Why `toolName` is not run after the calls of its step that ran before it (`results`): the moves of one step are legs
 * of a way, each from where the last one ends, so past a blocked leg the rest would drive a way nobody asked for.
 */
export function heldByBlockedMove(toolName: string, results: readonly WorkflowMessage[]): string | undefined {
  if (!canMove(toolName)) return undefined;
  const blocked = results.some((result) => canMove(result.toolName) && outcomeOf(result.output) === ("blocked" satisfies MotionOutcome));
  return blocked ? "not run: something was in the way of an earlier move, so the device is not where this one starts" : undefined;
}

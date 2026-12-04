import { evaluateGate, type MotionOutcome, type ToolRule } from "@tavi/contracts";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import type { GoalRequest, MotionLink } from "./motion.js";

/**
 * The motion tools: high-level goals only (look at, turn, move), which the
 * actuator controller turns into motor moves within its own limits, and stop.
 * Each move is a `mutating` call, so it is asked about unless a rule allows
 * it, and none may be approved by voice (`MOTION_TOOL_PREFIX`): a spoken
 * "yes" can come from anyone in the room. `motion.stop` is allowed by a
 * shipped rule, and a spoken "stop" stops the controller without the model.
 */
export const MOTION_TOOL_IDS = ["motion.look_at", "motion.turn", "motion.move", "motion.stop"] as const;
/** How long a goal may take before the owner tells the controller to stop. */
export const MOTION_GOAL_TIMEOUT_MS = 30_000;

/**
 * Whether `rules` let a turn on the device run `toolId` with no approval, as the approval gate would decide it for
 * a call from the device's own connection (`ipc`), in a clean conversation: what a spoken command reads before it
 * moves the device itself. Anything but `allow` — a rule that asks, or none — is a no.
 */
export function motionAllowedBy(rules: readonly ToolRule[], toolId: string): boolean {
  return (
    evaluateGate({
      toolId,
      effect: "mutating",
      rules,
      sessionGrants: [],
      gatedEffects: new Set(["mutating", "external"]),
      tainted: false,
      origin: "ipc",
    }).decision === "allow"
  );
}

const NOTES: Readonly<Record<MotionOutcome, string>> = {
  done: "Done.",
  blocked: "Something was in the way, so it stopped before it got there.",
  limit: "It went as far as it can and stopped at its limit.",
  stopped: "It was stopped before it finished.",
};

const goalTool = (
  tools: ToolRegistry,
  link: MotionLink,
  id: string,
  description: string,
  inputSchema: z.ZodType,
  goalOf: (input: never) => GoalRequest,
) =>
  tools.register({
    id,
    sink: "none",
    version: "1.0.0",
    description,
    effect: "mutating",
    requiredPermissions: ["tools.invoke"],
    offered: () => link.moves !== false,
    inputSchema,
    handler: async ({ input, signal }) => {
      const outcome = await link.goal(goalOf(inputSchema.parse(input) as never), { timeoutMs: MOTION_GOAL_TIMEOUT_MS, signal });
      return { outcome, note: NOTES[outcome] };
    },
  });

/** Offered while the board that last said hello has something to move, or before any has: a screen alone has none. */
export function registerMotionTools(tools: ToolRegistry, link: MotionLink): void {
  goalTool(
    tools,
    link,
    "motion.look_at",
    "Point the device's head or camera: panDeg left (negative) or right (positive) of straight ahead, tiltDeg down (negative) or up (positive).",
    z.strictObject({ panDeg: z.number().min(-180).max(180), tiltDeg: z.number().min(-90).max(90) }),
    (input: { panDeg: number; tiltDeg: number }) => ({ goal: "look_at", panDeg: input.panDeg, tiltDeg: input.tiltDeg }),
  );
  goalTool(
    tools,
    link,
    "motion.turn",
    "Turn the device on the spot: degrees left (negative) or right (positive).",
    z.strictObject({ degrees: z.number().min(-360).max(360) }),
    (input: { degrees: number }) => ({ goal: "turn", degrees: input.degrees }),
  );
  goalTool(
    tools,
    link,
    "motion.move",
    "Drive the device forward (positive) or back (negative), in centimetres. It stops when something is in the way.",
    z.strictObject({ distanceCm: z.number().min(-1000).max(1000) }),
    (input: { distanceCm: number }) => ({ goal: "move", distanceCm: input.distanceCm }),
  );
  tools.register({
    id: "motion.stop",
    sink: "none",
    version: "1.0.0",
    description: "Stop every motor of the device now.",
    effect: "mutating",
    requiredPermissions: ["tools.invoke"],
    offered: () => link.moves !== false,
    inputSchema: z.strictObject({}),
    handler: async () => {
      const sent = link.stop();
      return {
        stopped: sent,
        note: sent
          ? "Every motor was told to stop."
          : "No controller is connected now: it has stopped on its own, and nothing waiting will move.",
      };
    },
  });
}

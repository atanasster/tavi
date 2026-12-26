import { type CallAssessment, evaluateGate, type InvocationContext, type MotionOutcome, TaviError, type ToolRule } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { cardWords } from "../approvals/card-words.js";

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

/**
 * What a move's approval card says, and what the device says aloud when it asks: the move in words ("Turn 30° to the
 * right"), not the tool's id (SER8 DEV-15). Moves are always asked, never weighed lighter for it.
 */
function motionCard(title: string): CallAssessment {
  return { subjects: [], risk: "medium", reasons: [], display: { title: title.slice(0, 300) } };
}

const side = (t: CoreT, value: number, negative: "left" | "down" | "back", positive: "right" | "up" | "forward") =>
  t(`approval.card.motion.${value < 0 ? negative : positive}`);

/** A goal tool: its input, the goal it sends, and its card's words from that input. */
interface MotionGoalTool<T> {
  readonly id: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<T>;
  readonly goalOf: (input: T) => GoalRequest;
  readonly card: (input: T, t: CoreT) => string;
}
const goal = <T>(tool: MotionGoalTool<T>): MotionGoalTool<unknown> => tool as MotionGoalTool<unknown>;

const MOTION_GOAL_TOOLS: readonly MotionGoalTool<unknown>[] = [
  goal({
    id: "motion.look_at",
    description:
      "Point the device's head or camera: panDeg left (negative) or right (positive) of straight ahead, tiltDeg down (negative) or up (positive).",
    inputSchema: z.strictObject({ panDeg: z.number().min(-180).max(180), tiltDeg: z.number().min(-90).max(90) }),
    goalOf: (input) => ({ goal: "look_at", panDeg: input.panDeg, tiltDeg: input.tiltDeg }),
    card: (input, t) =>
      t("approval.card.motion.lookAt", {
        pan: String(Math.abs(input.panDeg)),
        panSide: side(t, input.panDeg, "left", "right"),
        tilt: String(Math.abs(input.tiltDeg)),
        tiltSide: side(t, input.tiltDeg, "down", "up"),
      }),
  }),
  goal({
    id: "motion.turn",
    description: "Turn the device on the spot: degrees left (negative) or right (positive).",
    inputSchema: z.strictObject({ degrees: z.number().min(-360).max(360) }),
    goalOf: (input) => ({ goal: "turn", degrees: input.degrees }),
    card: (input, t) =>
      t("approval.card.motion.turn", { degrees: String(Math.abs(input.degrees)), side: side(t, input.degrees, "left", "right") }),
  }),
  goal({
    id: "motion.move",
    description: "Drive the device forward (positive) or back (negative), in centimetres. It stops when something is in the way.",
    inputSchema: z.strictObject({ distanceCm: z.number().min(-1000).max(1000) }),
    goalOf: (input) => ({ goal: "move", distanceCm: input.distanceCm }),
    card: (input, t) =>
      t("approval.card.motion.move", {
        distance: String(Math.abs(input.distanceCm)),
        direction: side(t, input.distanceCm, "back", "forward"),
      }),
  }),
];

/** A move's assessment, for its approval card and the device's spoken ask; a call that does not parse is "Move the device". */
export function assessMotion(toolId: string, input: unknown, context?: InvocationContext): CallAssessment {
  const t = cardWords(context);
  const tool = MOTION_GOAL_TOOLS.find((candidate) => candidate.id === toolId);
  const parsed = tool?.inputSchema.safeParse(input);
  return motionCard(tool !== undefined && parsed?.success === true ? tool.card(parsed.data, t) : t("approval.card.motion.any"));
}

const goalTool = (tools: ToolRegistry, link: MotionLink, movedByName: () => boolean, tool: MotionGoalTool<unknown>) =>
  tools.register({
    id: tool.id,
    sink: "none",
    version: "1.0.0",
    description: tool.description,
    effect: "mutating",
    requiredPermissions: ["tools.invoke"],
    offered: () => link.moves !== false,
    inputSchema: tool.inputSchema,
    assess: (input, context) => assessMotion(tool.id, input, context),
    handler: async ({ input, signal }) => {
      if (movedByName()) throw new TaviError("UNAVAILABLE", "another chat moves it now, by its name: nothing was done");
      const outcome = await link.goal(tool.goalOf(tool.inputSchema.parse(input)), { timeoutMs: MOTION_GOAL_TIMEOUT_MS, signal });
      return { outcome, note: NOTES[outcome] };
    },
  });

/**
 * Offered while the board that last said hello has something to move, or before any has: a screen alone has none.
 * `movedByName`: a chat moves what is on this line now, as a device served by name.
 */
export function registerMotionTools(tools: ToolRegistry, link: MotionLink, movedByName: () => boolean = () => false): void {
  for (const tool of MOTION_GOAL_TOOLS) goalTool(tools, link, movedByName, tool);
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

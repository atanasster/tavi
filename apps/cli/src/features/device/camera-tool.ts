import { CAMERA_ZONES, TOOL_MEDIA_KEY, TaviError, type DeviceQosLevel } from "@tavi/contracts";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import type { DeviceCamera } from "./camera.js";
import { detailEdgeOf } from "./glance.js";

/**
 * `camera.look`: one frame from a spoken device's camera, for a local vision
 * model to see. Only on a device's owner (`--profile device`); the frame is
 * held in memory (`DeviceCamera`), shown only to a model on a local connection, and
 * never saved.
 */
export const CAMERA_LOOK_TOOL_ID = "camera.look";
/** How long the sidecar has to answer with a frame. */
const CAMERA_CAPTURE_TIMEOUT_MS = 5_000;

export interface CameraToolDependencies {
  readonly camera: DeviceCamera;
  /** Whether the device's mute switch is on: then its camera is off too. */
  readonly muted: () => boolean;
  /** The longer side the frame is shrunk to by the sidecar: a glance sized to the board (`glanceEdgeOf`). */
  readonly glanceEdge: () => Promise<number>;
  /** How hard the board is pressed now (`device.qos`): a closer look is refused unless it is `normal`. */
  readonly qosLevel: () => DeviceQosLevel;
}

const CameraLookInputSchema = z.strictObject({ closer: z.boolean().optional(), zone: z.enum(CAMERA_ZONES).optional() });

export function registerCameraTool(tools: ToolRegistry, deps: CameraToolDependencies): void {
  tools.register({
    id: CAMERA_LOOK_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      "Take one picture with the device's camera and look at it, when asked what you see or to look at something. closer: a larger picture; zone: only that part. Not saved.",
    effect: "read-only",
    // "Let me look.", said after the usual silence while the picture is taken.
    voiceFiller: "looking",
    requiredPermissions: ["tools.invoke"],
    inputSchema: CameraLookInputSchema,
    handler: async ({ input: raw }) => {
      const input = CameraLookInputSchema.parse(raw);
      if (deps.muted()) throw new TaviError("UNAVAILABLE", "the device's camera is off: its mute switch is on");
      const glance = await deps.glanceEdge();
      const detail = input.closer === true ? detailEdgeOf(glance, deps.qosLevel()) : undefined;
      const maxEdge = detail !== undefined && "edge" in detail ? detail.edge : glance;
      const { reference, frame, zone } = await deps.camera.capture(
        CAMERA_CAPTURE_TIMEOUT_MS,
        maxEdge,
        input.zone === undefined ? {} : { zone: input.zone },
      );
      const notes = [
        "A picture from the device's camera, now. It is not saved; only a model on a local connection sees it.",
        ...(detail !== undefined && "refused" in detail ? [`Not closer: ${detail.refused}.`] : []),
        ...(input.zone !== undefined && zone === undefined
          ? [`The camera does not crop the ${input.zone}: this is the whole picture.`]
          : []),
      ];
      return {
        note: notes.join(" "),
        [TOOL_MEDIA_KEY]: { artifactId: reference, mediaType: frame.mediaType },
      };
    },
  });
}

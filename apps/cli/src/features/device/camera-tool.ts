import { TOOL_MEDIA_KEY, TaviError } from "@tavi/contracts";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import type { DeviceCamera } from "./camera.js";

/**
 * `camera.look`: one frame from a spoken device's camera, for a local vision
 * model to see. Only on a device's owner (`--profile device`); the frame is
 * held in memory (`DeviceCamera`), shown only to a model on a local connection, and
 * never saved.
 */
export const CAMERA_LOOK_TOOL_ID = "camera.look";
/** How long the sidecar has to answer with a frame. */
const CAMERA_CAPTURE_TIMEOUT_MS = 5_000;
/** The longer side a frame is shrunk to by the sidecar: what a small vision model reads. */
export const CAMERA_FRAME_MAX_EDGE = 768;

export interface CameraToolDependencies {
  readonly camera: DeviceCamera;
  /** Whether the device's mute switch is on: then its camera is off too. */
  readonly muted: () => boolean;
}

export function registerCameraTool(tools: ToolRegistry, deps: CameraToolDependencies): void {
  tools.register({
    id: CAMERA_LOOK_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      "Take one picture with the device's camera and look at it, when the person asks what you can see or to look at something. The picture is not saved.",
    effect: "read-only",
    // "Let me look.", said after the usual silence while the picture is taken.
    voiceFiller: "looking",
    requiredPermissions: ["tools.invoke"],
    inputSchema: z.strictObject({}),
    handler: async () => {
      if (deps.muted()) throw new TaviError("UNAVAILABLE", "the device's camera is off: its mute switch is on");
      const { reference, frame } = await deps.camera.capture(CAMERA_CAPTURE_TIMEOUT_MS);
      return {
        note: "A picture from the device's camera, now. It is not saved; only a model on a local connection sees it.",
        [TOOL_MEDIA_KEY]: { artifactId: reference, mediaType: frame.mediaType },
      };
    },
  });
}

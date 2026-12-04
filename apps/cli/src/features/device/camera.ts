import { randomUUID } from "node:crypto";

import { CAMERA_FRAME_PREFIX, TaviError } from "@tavi/contracts";

/**
 * A spoken device's camera, as the owner reaches it: through the sidecar,
 * which holds the camera and takes a frame only when asked (`device watch`,
 * then a `camera.capture` event; the sidecar answers with `device frame`).
 * A frame is kept in memory only, a few minutes at most, under a reference a
 * tool result names (`CAMERA_FRAME_PREFIX`), and is shown to a local vision
 * model alone: never written to the database or a file.
 */

/** How long a frame is kept for the model to see: a turn's few steps, not a history. */
export const CAMERA_FRAME_TTL_MS = 10 * 60_000;
/** The most frames kept at once; an older one is forgotten first. */
export const CAMERA_FRAMES_KEPT = 4;

export interface CameraFrame {
  readonly mediaType: "image/jpeg" | "image/png";
  readonly data: Uint8Array;
}

/**
 * Asks the sidecar for one frame, its longer side shrunk to `maxEdge`: what its `device watch` subscription is sent.
 * False when it could not be sent.
 */
export type CaptureRequest = (captureId: string, maxEdge: number) => boolean;

export interface DeviceCamera {
  /** The sidecar that watches, by its subscription; `undefined` when it stops. */
  attach(request: CaptureRequest | undefined): void;
  readonly attached: boolean;
  /** Whether `request` is the one attached now: a closing connection lets go only of its own. */
  requestIs(request: CaptureRequest): boolean;
  /** One frame from the sidecar at `maxEdge`, kept under a fresh reference; refused when no camera answers in time. */
  capture(timeoutMs: number, maxEdge: number): Promise<{ readonly reference: string; readonly frame: CameraFrame }>;
  /** The sidecar's answer to a capture it was sent: false when nothing waits on that id. */
  deliver(captureId: string, frame: CameraFrame): boolean;
}

/**
 * The frames kept for the model, by reference, in this process's memory:
 * one map, so the model adapter finds a frame by its reference alone (each a
 * fresh UUID), whichever owner's camera took it.
 */
const kept = new Map<string, { readonly frame: CameraFrame; readonly at: number }>();

/** A kept frame, while it is kept (`CAMERA_FRAME_TTL_MS`); undefined once it is gone, or for any other reference. */
export function cameraFrameOf(reference: string, nowMs: number = Date.now()): CameraFrame | undefined {
  const entry = kept.get(reference);
  if (entry === undefined) return undefined;
  if (nowMs - entry.at > CAMERA_FRAME_TTL_MS) {
    kept.delete(reference);
    return undefined;
  }
  return entry.frame;
}

export function createDeviceCamera(now: () => number = Date.now): DeviceCamera {
  let request: CaptureRequest | undefined;
  const waiting = new Map<string, (frame: CameraFrame) => void>();
  return {
    attach(next) {
      request = next;
    },
    get attached() {
      return request !== undefined;
    },
    requestIs(candidate) {
      return request === candidate;
    },
    async capture(timeoutMs, maxEdge) {
      const ask = request;
      const unattached = () => new TaviError("UNAVAILABLE", "no camera is attached: the device's sidecar is not watching");
      if (ask === undefined) throw unattached();
      const captureId = randomUUID();
      const frame = await new Promise<CameraFrame>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(captureId);
          reject(new TaviError("UNAVAILABLE", `the camera did not answer within ${String(timeoutMs)} ms`));
        }, timeoutMs);
        waiting.set(captureId, (answer) => {
          clearTimeout(timer);
          resolve(answer);
        });
        if (ask(captureId, maxEdge)) return;
        // Its subscription is gone (unsubscribed, or the connection is closing): no camera, now rather than in `timeoutMs`.
        clearTimeout(timer);
        waiting.delete(captureId);
        if (request === ask) request = undefined;
        reject(unattached());
      });
      const reference = `${CAMERA_FRAME_PREFIX}${randomUUID()}`;
      kept.set(reference, { frame, at: now() });
      for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - CAMERA_FRAMES_KEPT))) kept.delete(old);
      return { reference, frame };
    },
    deliver(captureId, frame) {
      const resolve = waiting.get(captureId);
      if (resolve === undefined) return false;
      waiting.delete(captureId);
      resolve(frame);
      return true;
    },
  };
}

/** Whether `data` starts as the image `mediaType` says: a JPEG's or a PNG's magic bytes. */
export function isFrameOf(mediaType: CameraFrame["mediaType"], data: Uint8Array): boolean {
  return mediaType === "image/jpeg"
    ? data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    : data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
}

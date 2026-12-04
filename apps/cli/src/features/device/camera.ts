import { randomUUID } from "node:crypto";

import {
  CAMERA_FRAME_PREFIX,
  CAMERA_STALE_MS,
  DEFAULT_CAMERA_ID,
  TaviError,
  type CameraZone,
  type DeviceCameraSpec,
} from "@tavi/contracts";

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
  /** The camera that took it, when the sidecar said. */
  readonly cameraId?: string;
  /** Its pixels as the sidecar sent it, when it said. */
  readonly width?: number;
  readonly height?: number;
  /** How old the picture was when it was sent, when the sidecar said. */
  readonly ageMs?: number;
}

/** What one capture asks a camera for: its longer side at most `maxEdge`, from `cameraId`, cropped to `zone` first. */
export interface CaptureAsk {
  readonly maxEdge: number;
  readonly cameraId: string;
  readonly zone?: CameraZone;
}

/** Asks the sidecar for one frame: what its `device watch` subscription is sent. False when it could not be sent. */
export type CaptureRequest = (captureId: string, ask: CaptureAsk) => boolean;

/** What `capture` took: the frame under its reference, which camera took it, and the zone, when one was cropped. */
export interface CameraCapture {
  readonly reference: string;
  readonly frame: CameraFrame;
  readonly cameraId: string;
  readonly zone?: CameraZone;
}

export interface DeviceCamera {
  /**
   * The sidecar that watches, by its subscription, holds `cameras` (none named: one, `DEFAULT_CAMERA_ID`); a camera
   * another watch held is taken over.
   */
  attach(request: CaptureRequest, cameras?: readonly DeviceCameraSpec[]): void;
  /** Lets go of every camera `request` holds; true when it held one. A closing connection lets go only of its own. */
  detach(request: CaptureRequest): boolean;
  /** Whether any camera is held. */
  readonly attached: boolean;
  /** The cameras held now, in the order they were first watched. */
  cameras(): readonly DeviceCameraSpec[];
  /**
   * One frame at `maxEdge` (at most what the camera can send), from `cameraId` (absent: the first held), cropped to
   * `zone` when the camera crops one; kept under a fresh reference. Refused when no camera answers in time, or when
   * the picture was older than `CAMERA_STALE_MS` when it was sent.
   */
  capture(timeoutMs: number, maxEdge: number, options?: { readonly cameraId?: string; readonly zone?: CameraZone }): Promise<CameraCapture>;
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

/** Keeps `frame` for the model under a fresh reference (`CAMERA_FRAME_PREFIX`), forgetting the oldest past `CAMERA_FRAMES_KEPT`. */
export function keepCameraFrame(frame: CameraFrame, at: number): string {
  const reference = `${CAMERA_FRAME_PREFIX}${randomUUID()}`;
  kept.set(reference, { frame, at });
  for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - CAMERA_FRAMES_KEPT))) kept.delete(old);
  return reference;
}

export function createDeviceCamera(now: () => number = Date.now): DeviceCamera {
  const held = new Map<string, { readonly spec: DeviceCameraSpec; readonly request: CaptureRequest }>();
  const waiting = new Map<string, (frame: CameraFrame) => void>();
  const unattached = () => new TaviError("UNAVAILABLE", "no camera is attached: the device's sidecar is not watching");
  const detach = (request: CaptureRequest): boolean => {
    let any = false;
    for (const [id, entry] of held)
      if (entry.request === request) {
        held.delete(id);
        any = true;
      }
    return any;
  };
  return {
    attach(request, cameras = [{ id: DEFAULT_CAMERA_ID }]) {
      for (const spec of cameras) held.set(spec.id, { spec, request });
    },
    detach,
    get attached() {
      return held.size > 0;
    },
    cameras() {
      return [...held.values()].map((entry) => entry.spec);
    },
    async capture(timeoutMs, maxEdge, options = {}) {
      const entry = options.cameraId === undefined ? held.values().next().value : held.get(options.cameraId);
      if (entry === undefined)
        throw options.cameraId === undefined || held.size === 0
          ? unattached()
          : new TaviError("NOT_FOUND", `the device has no camera ${options.cameraId}`);
      const { spec, request: ask } = entry;
      // A zone is cropped only by a camera that says it crops it; otherwise the whole picture is taken.
      const zone = options.zone !== undefined && spec.zones?.includes(options.zone) === true ? options.zone : undefined;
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
        const sent = ask(captureId, {
          maxEdge: Math.min(maxEdge, spec.maxEdge ?? maxEdge),
          cameraId: spec.id,
          ...(zone === undefined ? {} : { zone }),
        });
        if (sent) return;
        // Its subscription is gone (unsubscribed, or the connection is closing): no camera, now rather than in `timeoutMs`.
        clearTimeout(timer);
        waiting.delete(captureId);
        detach(ask);
        reject(unattached());
      });
      if (frame.cameraId !== undefined && frame.cameraId !== spec.id)
        throw new TaviError("UNAVAILABLE", `the picture came from camera ${frame.cameraId}, not ${spec.id}`);
      if (frame.ageMs !== undefined && frame.ageMs > CAMERA_STALE_MS)
        throw new TaviError(
          "UNAVAILABLE",
          `the camera was slow: its picture was ${String(frame.ageMs)} ms old when it was sent, so it is not shown`,
        );
      const reference = keepCameraFrame(frame, now());
      return { reference, frame, cameraId: spec.id, ...(zone === undefined ? {} : { zone }) };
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

import { randomUUID } from "node:crypto";

import {
  CAMERA_FRAME_PREFIX,
  CAMERA_STALE_MS,
  DEFAULT_CAMERA_ID,
  TaviError,
  type CameraCode,
  type CameraZone,
  type DeviceWatchedCamera,
} from "@tavi/contracts";
import { type DeviceTime, REAL_DEVICE_TIME } from "./device-time.js";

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

/**
 * What one capture asks a camera for: its longer side at most `maxEdge`, from `cameraId`, cropped to `zone` first;
 * with `read: "code"`, the codes in its sharpest still instead of a frame.
 */
export interface CaptureAsk {
  readonly maxEdge: number;
  readonly cameraId: string;
  readonly zone?: CameraZone;
  readonly read?: "code";
}

/** What a code read answered: the codes the sidecar decoded, and the camera and age it said. */
interface CameraCodes {
  readonly codes: readonly CameraCode[];
  readonly cameraId?: string;
  readonly ageMs?: number;
}

/** Asks the sidecar for one frame: what its `device watch` subscription is sent. False when it could not be sent. */
export type CaptureRequest = (captureId: string, ask: CaptureAsk) => boolean;

/** What `capture` took: the frame under its reference, which camera took it, and the zone, when one was cropped. */
interface CameraCapture {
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
  attach(request: CaptureRequest, cameras?: readonly DeviceWatchedCamera[]): void;
  /** Lets go of every camera `request` holds; true when it held one. A closing connection lets go only of its own. */
  detach(request: CaptureRequest): boolean;
  /** Whether any camera is held. */
  readonly attached: boolean;
  /** The cameras held now, in the order they were first watched. */
  cameras(): readonly DeviceWatchedCamera[];
  /**
   * One frame at `maxEdge` (at most what the camera can send), from `cameraId` (absent: the first held), cropped to
   * `zone` when the camera crops one; kept under a fresh reference. Refused when no camera answers in time, or when
   * the picture was older than `CAMERA_STALE_MS` when it was sent.
   */
  capture(timeoutMs: number, maxEdge: number, options?: { readonly cameraId?: string; readonly zone?: CameraZone }): Promise<CameraCapture>;
  /**
   * The codes `cameraId`'s camera (absent: the first held) reads in its sharpest still, decoded by the sidecar: no frame
   * is taken to the owner. Refused as `capture` is.
   */
  readCodes(
    timeoutMs: number,
    options?: { readonly cameraId?: string },
  ): Promise<{ readonly codes: readonly CameraCode[]; readonly cameraId: string }>;
  /** The sidecar's answer to a capture it was sent: false when nothing waits on that id, or it waits for codes. */
  deliver(captureId: string, frame: CameraFrame): boolean;
  /** The sidecar's answer to a code read it was sent: false when nothing waits on that id, or it waits for a frame. */
  deliverCodes(captureId: string, codes: CameraCodes): boolean;
}

type CameraAnswer = { readonly kind: "frame"; readonly frame: CameraFrame } | ({ readonly kind: "codes" } & CameraCodes);

/**
 * The frames kept for the model, by reference, in this process's memory:
 * one map, so the model adapter finds a frame by its reference alone (each a
 * fresh UUID), whichever owner's camera took it.
 */
const kept = new Map<string, { readonly frame: CameraFrame; readonly at: number }>();

/**
 * A kept frame, while it is kept (`CAMERA_FRAME_TTL_MS`); undefined once it is gone, or for any other reference. Its
 * age is read on the real monotonic clock, as the camera keeps it: a board's wall clock jumps when it first syncs, and a
 * simulated owner's steps must not expire a frame the model is about to read.
 */
export function cameraFrameOf(reference: string, nowMs: number = REAL_DEVICE_TIME.monotonicMs()): CameraFrame | undefined {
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

/** A device camera; `now` dates the frames it keeps, on the real monotonic clock unless a test passes its own. */
export function createDeviceCamera(
  now: () => number = () => REAL_DEVICE_TIME.monotonicMs(),
  time: DeviceTime = REAL_DEVICE_TIME,
): DeviceCamera {
  const held = new Map<string, { readonly spec: DeviceWatchedCamera; readonly request: CaptureRequest }>();
  const waiting = new Map<string, { readonly kind: CameraAnswer["kind"]; readonly resolve: (answer: CameraAnswer) => void }>();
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
  /** The camera `cameraId` names (absent: the first held), or why there is none. */
  const cameraOf = (cameraId: string | undefined) => {
    const entry = cameraId === undefined ? held.values().next().value : held.get(cameraId);
    if (entry === undefined)
      throw cameraId === undefined || held.size === 0 ? unattached() : new TaviError("NOT_FOUND", `the device has no camera ${cameraId}`);
    return entry;
  };
  /** One request to the sidecar, answered by `kind` within `timeoutMs`: refused when it could not be sent. */
  const askFor = async <K extends CameraAnswer["kind"]>(
    kind: K,
    timeoutMs: number,
    request: CaptureRequest,
    ask: CaptureAsk,
  ): Promise<Extract<CameraAnswer, { kind: K }>> => {
    const captureId = randomUUID();
    return await new Promise((resolve, reject) => {
      const timer = time.setTimeout(() => {
        waiting.delete(captureId);
        reject(new TaviError("UNAVAILABLE", `the camera did not answer within ${String(timeoutMs)} ms`));
      }, timeoutMs);
      waiting.set(captureId, {
        kind,
        resolve: (answer) => {
          time.clearTimeout(timer);
          resolve(answer as Extract<CameraAnswer, { kind: K }>);
        },
      });
      if (request(captureId, ask)) return;
      // Its subscription is gone (unsubscribed, or the connection is closing): no camera, now rather than in `timeoutMs`.
      time.clearTimeout(timer);
      waiting.delete(captureId);
      detach(request);
      reject(unattached());
    });
  };
  /** Refuses an answer from another camera than the one asked, or one older than `CAMERA_STALE_MS`. */
  const checked = (answer: { readonly cameraId?: string; readonly ageMs?: number }, cameraId: string): void => {
    if (answer.cameraId !== undefined && answer.cameraId !== cameraId)
      throw new TaviError("UNAVAILABLE", `the picture came from camera ${answer.cameraId}, not ${cameraId}`);
    if (answer.ageMs !== undefined && answer.ageMs > CAMERA_STALE_MS)
      throw new TaviError(
        "UNAVAILABLE",
        `the camera was slow: its picture was ${String(answer.ageMs)} ms old when it was sent, so it is not shown`,
      );
  };
  const answered = (captureId: string, answer: CameraAnswer): boolean => {
    const entry = waiting.get(captureId);
    if (entry === undefined || entry.kind !== answer.kind) return false;
    waiting.delete(captureId);
    entry.resolve(answer);
    return true;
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
      const { spec, request } = cameraOf(options.cameraId);
      // A zone is cropped only by a camera that says it crops it; otherwise the whole picture is taken.
      const zone = options.zone !== undefined && spec.zones?.includes(options.zone) === true ? options.zone : undefined;
      const { frame } = await askFor("frame", timeoutMs, request, {
        maxEdge: Math.min(maxEdge, spec.maxEdge ?? maxEdge),
        cameraId: spec.id,
        ...(zone === undefined ? {} : { zone }),
      });
      checked(frame, spec.id);
      const reference = keepCameraFrame(frame, now());
      return { reference, frame, cameraId: spec.id, ...(zone === undefined ? {} : { zone }) };
    },
    async readCodes(timeoutMs, options = {}) {
      const { spec, request } = cameraOf(options.cameraId);
      // The sidecar decodes at its own full size: `maxEdge` says only how much it may send, and it sends no frame.
      const answer = await askFor("codes", timeoutMs, request, { maxEdge: spec.maxEdge ?? 4096, cameraId: spec.id, read: "code" });
      checked(answer, spec.id);
      return { codes: answer.codes, cameraId: spec.id };
    },
    deliver: (captureId, frame) => answered(captureId, { kind: "frame", frame }),
    deliverCodes: (captureId, codes) => answered(captureId, { kind: "codes", ...codes }),
  };
}

/** Whether `data` starts as the image `mediaType` says: a JPEG's or a PNG's magic bytes. */
export function isFrameOf(mediaType: CameraFrame["mediaType"], data: Uint8Array): boolean {
  return mediaType === "image/jpeg"
    ? data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    : data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
}

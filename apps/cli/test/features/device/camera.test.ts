import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CAMERA_FRAME_TTL_MS,
  CAMERA_FRAMES_KEPT,
  type CameraFrame,
  cameraFrameOf,
  createDeviceCamera,
  isFrameOf,
} from "../../../src/features/device/camera.js";

const jpeg: CameraFrame = { mediaType: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) };

/** A camera whose sidecar answers each capture at once with `jpeg`. */
function answering(now: () => number = Date.now) {
  const camera = createDeviceCamera(now);
  const asked: string[] = [];
  const edges: number[] = [];
  camera.attach((captureId, maxEdge) => {
    asked.push(captureId);
    edges.push(maxEdge);
    queueMicrotask(() => camera.deliver(captureId, jpeg));
    return true;
  });
  return { camera, asked, edges };
}

describe("the device camera", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes a frame when asked, and keeps it under a fresh reference", async () => {
    const { camera, asked, edges } = answering();
    const { reference, frame } = await camera.capture(1000, 448);
    expect(asked).toHaveLength(1);
    expect(edges).toEqual([448]);
    expect(reference).toMatch(/^camera-frame:[0-9a-f-]{36}$/);
    expect(frame).toBe(jpeg);
    expect(cameraFrameOf(reference)).toBe(jpeg);
    expect(cameraFrameOf("camera-frame:unknown")).toBeUndefined();
  });

  it("forgets a frame after its time, and keeps only the latest few", async () => {
    let now = 1_000_000;
    const { camera } = answering(() => now);
    const first = await camera.capture(1000, 448);
    expect(cameraFrameOf(first.reference, now + CAMERA_FRAME_TTL_MS + 1)).toBeUndefined();
    const references: string[] = [];
    for (let index = 0; index <= CAMERA_FRAMES_KEPT; index += 1) {
      now += 1;
      references.push((await camera.capture(1000, 448)).reference);
    }
    expect(cameraFrameOf(references[0] ?? "", now)).toBeUndefined();
    for (const reference of references.slice(1)) expect(cameraFrameOf(reference, now)).toBe(jpeg);
  });

  it("is refused with no camera attached, or when the camera does not answer in time", async () => {
    const camera = createDeviceCamera();
    await expect(camera.capture(1000, 448)).rejects.toThrow("no camera is attached");
    vi.useFakeTimers();
    const silent = () => true;
    camera.attach(silent);
    expect(camera.attached).toBe(true);
    expect(camera.requestIs(silent)).toBe(true);
    const late = camera.capture(500, 448);
    const refused = expect(late).rejects.toThrow("did not answer within 500 ms");
    await vi.advanceTimersByTimeAsync(501);
    await refused;
    camera.attach(undefined);
    expect(camera.attached).toBe(false);
  });

  it("lets go of a camera whose request can no longer be sent, at once rather than after the timeout", async () => {
    const camera = createDeviceCamera();
    camera.attach(() => false);
    await expect(camera.capture(60_000, 448)).rejects.toThrow("no camera is attached");
    expect(camera.attached).toBe(false);
  });

  it("takes an answer only for a capture that waits on it", () => {
    expect(createDeviceCamera().deliver("nobody", jpeg)).toBe(false);
  });

  it("checks a frame is the image it says it is", () => {
    expect(isFrameOf("image/jpeg", jpeg.data)).toBe(true);
    expect(isFrameOf("image/png", jpeg.data)).toBe(false);
    expect(isFrameOf("image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe(true);
    expect(isFrameOf("image/jpeg", new Uint8Array([0x89, 0x50]))).toBe(false);
  });
});

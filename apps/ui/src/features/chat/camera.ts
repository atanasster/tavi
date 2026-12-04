import { ATTACHMENT_UPLOAD_IMAGE_MAX_BYTES, imageBudgetOf } from "@tavi/contracts";

import { translateNow } from "../../lib/i18n.js";
import { SHRUNK_PHOTO_QUALITY, photoTooBig, sizeWithin, type UploadAttachment } from "./attachments.js";

/**
 * The composer's camera: one picture, taken when the person clicks, from a stream that is stopped as soon as the
 * picture is drawn, cancelled or fails. Nothing stays open in the background, and every picture is its own click.
 */

/** How the camera is reached: a live stream in the page, or the phone's own camera through a file input. */
export type CameraMode = "stream" | "file";

/** What the page offers: a stream only in a secure context (HTTPS or localhost) with `getUserMedia`. */
export interface CameraHost {
  readonly isSecureContext: boolean;
  readonly navigator: { readonly mediaDevices?: Pick<MediaDevices, "getUserMedia"> | undefined };
}

/** `file` where no stream can be had: no secure context (the UI opened by LAN address over HTTP), no `getUserMedia`. */
export function cameraMode(
  host: CameraHost = { isSecureContext: globalThis.isSecureContext, navigator: globalThis.navigator },
): CameraMode {
  return host.isSecureContext && typeof host.navigator.mediaDevices?.getUserMedia === "function" ? "stream" : "file";
}

/**
 * Why the camera could not be opened, when the file input should be offered instead: the person's or the browser's
 * no (`refused`), or no camera that can give a picture (`none`). Undefined for any other failure.
 */
export function cameraUnavailable(error: unknown): "refused" | "none" | undefined {
  // A `DOMException` by name: it is not an `Error` in every engine.
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
  if (name === "NotAllowedError" || name === "SecurityError") return "refused";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "none";
  return undefined;
}

/** Whether opening failed only because the session was closed first: nothing to say. */
export function isCameraClosed(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

/** The video's current frame as a JPEG, within the photo budget (`imageBudgetOf`). */
export async function grabFrame(video: HTMLVideoElement, longEdge: number = imageBudgetOf().longEdge): Promise<File> {
  // No frame yet (the stream has not shown one): no picture, rather than an empty one.
  if (video.videoWidth === 0 || video.videoHeight === 0) throw new Error(translateNow("chat.camera.failed"));
  const { width, height } = sizeWithin(video.videoWidth, video.videoHeight, longEdge);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error(translateNow("chat.camera.failed"));
  context.drawImage(video, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", SHRUNK_PHOTO_QUALITY));
  if (blob === null) throw new Error(translateNow("chat.camera.failed"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return new File([blob], `camera-${stamp}.jpg`, { type: "image/jpeg" });
}

/** A camera picture as an attachment, uploaded as any photo is: already within the budget, so not drawn again. */
export function cameraAttachment(file: File): UploadAttachment {
  if (file.size > ATTACHMENT_UPLOAD_IMAGE_MAX_BYTES) throw photoTooBig(file.name);
  return { kind: "upload", media: "image", name: file.name, file };
}

/**
 * One opening of the camera: `open` asks for the stream, `take` draws one picture from it, and `close` lets it go.
 * The stream's tracks are stopped after `take`, whether it gave a picture or failed, on `close`, and at once when the
 * stream arrives after `close` (the dialog was cancelled while the browser was still asking).
 */
export class CameraSession {
  private stream: MediaStream | undefined;
  private closed = false;

  private readonly media: Pick<MediaDevices, "getUserMedia">;

  constructor(media: Pick<MediaDevices, "getUserMedia">) {
    this.media = media;
  }

  /** The camera's stream, the back camera where there is one. */
  async open(): Promise<MediaStream> {
    const stream = await this.media.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    if (this.closed) {
      stopTracks(stream);
      throw new DOMException("The camera was closed", "AbortError");
    }
    this.stream = stream;
    return stream;
  }

  /** One picture, through `grab`; the camera is off once it returns or throws. */
  async take(grab: (stream: MediaStream) => Promise<File>): Promise<File> {
    const stream = this.stream;
    if (stream === undefined) throw new Error(translateNow("chat.camera.failed"));
    try {
      return await grab(stream);
    } finally {
      this.close();
    }
  }

  /** The camera off, now and for any stream still on its way. */
  close(): void {
    this.closed = true;
    if (this.stream !== undefined) stopTracks(this.stream);
    this.stream = undefined;
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

/**
 * How large a picture put in front of a model is, in one place, so no producer invents its own number: the
 * desktop's and the browser's screenshots and a video's stills take these constants, and the web UI asks
 * `imageBudgetOf`. A screenshot (the browser's, the desktop's) is at most `SCREENSHOT_BUDGET`; a photo is
 * shrunk to `longEdge` on its longer side where the pixels are (the web UI's canvas, the device's sidecar, a video's
 * frames). A cloud provider resizes a larger picture itself; a local model is not sent one larger than
 * `LOCAL_IMAGE_LONG_EDGE`: the owner shrinks a stored picture for it (`fitLocalImage`), since `llama-server` turns a
 * full photo into tens of thousands of tokens (SER8 UI-35).
 */

/** The size a screenshot is taken at for a model: what computer-use models are trained on. */
export const SCREENSHOT_BUDGET = { width: 1280, height: 800 } as const;
/** A photo's longer side for a model that names no other: Claude's, past which its API scales a picture down. */
export const DEFAULT_IMAGE_LONG_EDGE = 1568;
/**
 * A photo's longer side for a chat on a local model: a small vision model's context is short, and a full photo's
 * thousands of image tokens on top of the prompt overflow it (SER8 QA: a 42 302-token request to a 16K model).
 */
export const LOCAL_IMAGE_LONG_EDGE = 1024;

export interface ImageBudget {
  /** A photo's longer side, in pixels. */
  readonly longEdge: number;
  /** A screenshot's largest size. */
  readonly screenshot: { readonly width: number; readonly height: number };
}

/** The budget a picture is sized to: smaller for a chat on a local model (`local`). */
export function imageBudgetOf(local = false): ImageBudget {
  return { longEdge: local ? LOCAL_IMAGE_LONG_EDGE : DEFAULT_IMAGE_LONG_EDGE, screenshot: SCREENSHOT_BUDGET };
}

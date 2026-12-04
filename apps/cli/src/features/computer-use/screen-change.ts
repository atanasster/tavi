import { DESKTOP_TILE_GRID } from "@tavi/contracts";

/**
 * Whether an action changed the screen, judged from two captures: equal bytes are the same screen; with a hash per
 * tile of `DESKTOP_TILE_GRID` on both, equal hashes are, and otherwise the box around the tiles that differ is where it
 * changed. With neither (a helper that computes no hashes), only equal bytes say unchanged.
 */

/** What the model is told, with no image, when an action left the screen as it was. */
export const SCREEN_UNCHANGED = "The screen did not change after that action";

/** What a changed screen's `changedRegion` is, beside the image. */
export const CHANGED_REGION_NOTE = "changedRegion: the part of this screenshot that changed, in its pixels";

export interface ComparableCapture {
  /** The image's bytes, as stored (base64 or raw): equal only when the pictures are. */
  readonly data: string;
  readonly tileHashes?: readonly string[];
  readonly scale: { readonly imageWidth: number; readonly imageHeight: number };
}

export interface ScreenBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type ScreenChange = { readonly kind: "unchanged" } | { readonly kind: "changed"; readonly changedRegion?: ScreenBox };

const UNCHANGED: ScreenChange = { kind: "unchanged" };

/** How `after` differs from `before`, in `after`'s image pixels. */
export function screenChange(before: ComparableCapture, after: ComparableCapture): ScreenChange {
  const { imageWidth: width, imageHeight: height } = after.scale;
  if (before.scale.imageWidth !== width || before.scale.imageHeight !== height) return { kind: "changed" };
  if (before.data === after.data) return UNCHANGED;
  const { columns, rows } = DESKTOP_TILE_GRID;
  const was = before.tileHashes;
  const now = after.tileHashes;
  if (was === undefined || now === undefined || was.length !== columns * rows || now.length !== columns * rows) return { kind: "changed" };
  let left: number = columns;
  let right = -1;
  let top: number = rows;
  let bottom = -1;
  for (let index = 0; index < now.length; index += 1) {
    if (was[index] === now[index]) continue;
    const column = index % columns;
    const row = Math.floor(index / columns);
    left = Math.min(left, column);
    right = Math.max(right, column);
    top = Math.min(top, row);
    bottom = Math.max(bottom, row);
  }
  if (right < 0) return UNCHANGED;
  // The tiles' edges as the helper cuts them: `index * size / count`, rounded down.
  const x = Math.floor((left * width) / columns);
  const y = Math.floor((top * height) / rows);
  return {
    kind: "changed",
    changedRegion: {
      x,
      y,
      width: Math.floor(((right + 1) * width) / columns) - x,
      height: Math.floor(((bottom + 1) * height) / rows) - y,
    },
  };
}

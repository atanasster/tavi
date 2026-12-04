import type { DeviceQosLevel } from "@tavi/contracts";

/**
 * How large a frame the device's camera is asked for: a glance sized to what the board can read within
 * `camera.glanceBudgetMs`, from what `tavi models bench --vision` measured of the model that reads it, and smaller
 * when the board is pressed (`device.qos`). A detail frame (a closer look) is the next size up.
 */

/** The longer sides a glance may have, smallest first. */
export const GLANCE_EDGES = [224, 336, 448, 560, 768] as const;
/** A glance's longer side when nothing was measured. */
export const DEFAULT_GLANCE_EDGE = 448;
/** The longest side a detail frame may have. */
export const DETAIL_MAX_EDGE = 1024;
/** A frame's shorter side, for a camera's 4:3 picture: what a measurement's tokens are counted against. */
export const FRAME_ASPECT = 3 / 4;

/** One size a bench sent: the image's longer side, the tokens it took and how long they took to read. */
export interface VisionBenchSample {
  readonly edge: number;
  readonly imageTokens: number;
  readonly promptMs: number;
}

/** What `tavi models bench --vision` recorded of one connection's model. */
export interface VisionBench {
  readonly connectionId: string;
  readonly model: string;
  readonly measuredAt: string;
  readonly samples: readonly VisionBenchSample[];
}

/** A frame's pixels at `edge` on its longer side. */
export function framePixels(edge: number): number {
  return edge * Math.round(edge * FRAME_ASPECT);
}

/**
 * How long a glance at `edge` would take to read, from a bench: its prompt milliseconds per image token, times the
 * tokens its pixels would make. `undefined` when the bench measured nothing usable.
 */
export function predictedGlanceMs(bench: VisionBench, edge: number): number | undefined {
  const usable = bench.samples.filter((sample) => sample.imageTokens > 0 && sample.promptMs > 0 && sample.edge > 0);
  if (usable.length === 0) return undefined;
  const tokens = usable.reduce((sum, sample) => sum + sample.imageTokens, 0);
  const msPerToken = usable.reduce((sum, sample) => sum + sample.promptMs, 0) / tokens;
  const tokensPerPixel = tokens / usable.reduce((sum, sample) => sum + framePixels(sample.edge), 0);
  return Math.round(framePixels(edge) * tokensPerPixel * msPerToken);
}

/**
 * The glance's longer side: the largest of `GLANCE_EDGES` the bench says reads within `budgetMs` (the smallest when
 * none does), `DEFAULT_GLANCE_EDGE` with no usable bench; one size smaller at `conserve`, the smallest at `minimal`.
 */
export function glanceEdgeOf(bench: VisionBench | undefined, budgetMs: number, level: DeviceQosLevel = "normal"): number {
  const fitting =
    bench === undefined || predictedGlanceMs(bench, GLANCE_EDGES[0]) === undefined
      ? DEFAULT_GLANCE_EDGE
      : ([...GLANCE_EDGES].reverse().find((edge) => (predictedGlanceMs(bench, edge) ?? Infinity) <= budgetMs) ?? GLANCE_EDGES[0]);
  if (level === "minimal") return GLANCE_EDGES[0];
  if (level === "conserve") return [...GLANCE_EDGES].reverse().find((edge) => edge < fitting) ?? GLANCE_EDGES[0];
  return fitting;
}

/** A closer look: the next size above the glance, at most `DETAIL_MAX_EDGE`; refused, with a reason to say, while the board is pressed. */
export function detailEdgeOf(
  glanceEdge: number,
  level: DeviceQosLevel = "normal",
): { readonly edge: number } | { readonly refused: string } {
  if (level !== "normal") return { refused: "the board is busy, so a closer look is not taken now; the ordinary picture was" };
  const larger = [...GLANCE_EDGES, DETAIL_MAX_EDGE].find((edge) => edge > glanceEdge);
  return { edge: Math.min(larger ?? DETAIL_MAX_EDGE, DETAIL_MAX_EDGE) };
}

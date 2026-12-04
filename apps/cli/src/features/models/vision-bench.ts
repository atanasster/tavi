import { readFileSync } from "node:fs";
import { join } from "node:path";

import { encodePng } from "@tavi/child-kit";
import { DEFAULT_CAMERA_GLANCE_BUDGET_MS, TaviError, type ModelConfigPort as ModelConfigService } from "@tavi/contracts";
import { errorMessage, nowTimestamp } from "@tavi/contracts/util";
import { connectionLocality } from "@tavi/agent-host/task-summarizer";
import { writeJsonAtomic } from "@tavi/node-kit";
import { sanitizeFailureMessage } from "@tavi/runtime";
import { z } from "zod";

import { FRAME_ASPECT, glanceEdgeOf, predictedGlanceMs, type VisionBench, type VisionBenchSample } from "../device/glance.js";
import type { CredentialResolver } from "./actions.js";

/**
 * `tavi models bench --vision`: a bundled test picture sent to a local connection's model at three sizes, and the
 * prompt timings `llama-server` answers with (`timings.prompt_n`, `timings.prompt_ms`). The question is sent once
 * without a picture and then once with it at each size, with the server's prompt cache off, so each size's difference
 * from the first is the picture's own: its tokens and the milliseconds they took. The result is kept per connection and model in `vision-bench.json` in the
 * data directory, where the owner reads it to size a camera glance (`glanceEdgeOf`). Only a local connection is
 * benched: the picture is not sent anywhere else, and only a local server reports its timings.
 */

/** The sizes sent: a small, the default and the largest glance. */
export const BENCH_EDGES = [224, 448, 768] as const;
/** How long one request may take: a board's first image read can be slow. */
const BENCH_REQUEST_TIMEOUT_MS = 180_000;
/** Where the results are kept, in the data directory. */
export const VISION_BENCH_FILE = "vision-bench.json";
const BENCH_PROMPT = "Describe this picture in one word.";

const SampleSchema = z.strictObject({
  edge: z.number().int().min(1).max(4096),
  imageTokens: z.number().int().min(0),
  promptMs: z.number().min(0),
});
const BenchSchema = z.strictObject({
  connectionId: z.string().min(1).max(64),
  model: z.string().min(1).max(256),
  measuredAt: z.string().min(1).max(64),
  samples: z.array(SampleSchema).max(16),
});
const BenchFileSchema = z.strictObject({ benches: z.array(BenchSchema).max(256) });

/** Every bench kept in `dataDirectory`; none when the file is missing or unreadable. */
export function readVisionBenches(dataDirectory: string): readonly VisionBench[] {
  try {
    const parsed = BenchFileSchema.safeParse(JSON.parse(readFileSync(join(dataDirectory, VISION_BENCH_FILE), "utf8")));
    return parsed.success ? parsed.data.benches : [];
  } catch {
    return [];
  }
}

/** The bench kept for one connection's model, if any. */
export function visionBenchOf(dataDirectory: string, connectionId: string, model: string): VisionBench | undefined {
  return readVisionBenches(dataDirectory).find((bench) => bench.connectionId === connectionId && bench.model === model);
}

/** Keeps `bench`, replacing the one before it for the same connection and model. */
export function recordVisionBench(dataDirectory: string, bench: VisionBench): void {
  const others = readVisionBenches(dataDirectory).filter((kept) => kept.connectionId !== bench.connectionId || kept.model !== bench.model);
  writeJsonAtomic(
    join(dataDirectory, VISION_BENCH_FILE),
    { benches: [...others, bench].slice(-256) },
    { indent: 2, trailingNewline: true },
  );
}

/**
 * The bundled test picture at `edge` on its longer side (4:3, as a camera's): a sky-to-ground gradient with three
 * solid shapes, so the model has a scene to read. Made here, pixel by pixel, the same at every call.
 */
export function benchPicture(edge: number): Uint8Array {
  const width = edge;
  const height = Math.round(edge * FRAME_ASPECT);
  const pixels = new Uint8Array(width * height * 3);
  const inside = (x: number, y: number, left: number, top: number, right: number, bottom: number): boolean =>
    x >= left * width && x < right * width && y >= top * height && y < bottom * height;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sky = y < height * 0.6;
      let rgb: readonly [number, number, number] = sky
        ? [90 + Math.round((60 * y) / height), 150 + Math.round((60 * y) / height), 230]
        : [70, 130 - Math.round((40 * (y - height * 0.6)) / height), 60];
      if ((x - width * 0.8) ** 2 + (y - height * 0.2) ** 2 < (height * 0.1) ** 2) rgb = [250, 220, 60];
      else if (inside(x, y, 0.15, 0.4, 0.45, 0.8)) rgb = [200, 60, 50];
      else if (inside(x, y, 0.6, 0.55, 0.7, 0.85)) rgb = [120, 80, 40];
      pixels.set(rgb, (y * width + x) * 3);
    }
  }
  return encodePng(pixels, width, height, { channels: 3 });
}

/** What `tavi models bench --vision` answers. */
export interface VisionBenchResult {
  readonly connectionId: string;
  readonly modelId: string;
  readonly ok: boolean;
  readonly samples: readonly VisionBenchSample[];
  /** Prompt milliseconds per image token, over every size sent. */
  readonly msPerImageToken?: number;
  /** The glance the workspace's `camera.glanceBudgetMs` allows from this measurement, and how long it would take to read. */
  readonly glanceEdge: number;
  readonly glanceMs?: number;
  readonly message?: string;
}

interface Timings {
  readonly promptTokens: number;
  readonly promptMs: number;
}

/**
 * Runs the bench against `connectionId`'s model (`model`, else its default) and keeps the result when every size
 * was measured. A failure keeps nothing, so the owner goes on with what it had (with nothing, the default glance).
 */
export async function benchVisionAndRecord(
  service: ModelConfigService,
  connectionId: string,
  model: string | undefined,
  readSecret: CredentialResolver,
  dataDirectory: string,
  options: { readonly fetch?: typeof globalThis.fetch; readonly timeoutMs?: number; readonly budgetMs?: number } = {},
): Promise<VisionBenchResult> {
  const connection = await service.getConnection(connectionId);
  if (connectionLocality(connection) !== "local")
    throw new TaviError(
      "UNSUPPORTED",
      `models bench --vision measures a local connection only: ${connectionId} is not one, and its pictures would leave this machine`,
    );
  const modelId = model ?? connection.defaultModel;
  if (modelId === undefined || modelId.trim() === "" || modelId.length > 256)
    throw new TaviError("INVALID_INPUT", "models bench --vision needs --model or a connection default of 1-256 characters");
  const secret = await readSecret(connection.credentialRef);
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? BENCH_REQUEST_TIMEOUT_MS;
  const ask = async (picture: Uint8Array | undefined): Promise<Timings> => {
    const content = [
      { type: "text", text: BENCH_PROMPT },
      ...(picture === undefined
        ? []
        : [{ type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(picture).toString("base64")}` } }]),
    ];
    const response = await fetcher(`${connection.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(connection.headers ?? {}),
        ...(secret === null || secret === "" ? {} : { authorization: `Bearer ${secret}` }),
      },
      // `cache_prompt: false`: each request reads its whole prompt, so the timings are of this picture alone.
      body: JSON.stringify({ model: modelId, messages: [{ role: "user", content }], max_tokens: 1, stream: false, cache_prompt: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`the server answered ${String(response.status)}`);
    const timings = ((await response.json()) as { readonly timings?: { readonly prompt_n?: unknown; readonly prompt_ms?: unknown } })
      .timings;
    if (typeof timings?.prompt_n !== "number" || typeof timings.prompt_ms !== "number")
      throw new Error("the server reported no prompt timings: the bench reads llama-server's timings");
    return { promptTokens: timings.prompt_n, promptMs: timings.prompt_ms };
  };
  const samples: VisionBenchSample[] = [];
  let message: string | undefined;
  try {
    const text = await ask(undefined);
    for (const edge of BENCH_EDGES) {
      const seen = await ask(benchPicture(edge));
      const imageTokens = seen.promptTokens - text.promptTokens;
      if (imageTokens <= 0) throw new Error("the picture added no prompt tokens: the model may not read images (is --mmproj loaded?)");
      samples.push({ edge, imageTokens, promptMs: Math.max(0, Math.round(seen.promptMs - text.promptMs)) });
    }
  } catch (error) {
    message = sanitizeFailureMessage(errorMessage(error));
  }
  const ok = message === undefined;
  const bench: VisionBench = { connectionId, model: modelId, measuredAt: nowTimestamp(), samples };
  if (ok) recordVisionBench(dataDirectory, bench);
  const tokens = samples.reduce((sum, sample) => sum + sample.imageTokens, 0);
  const glanceEdge = glanceEdgeOf(ok ? bench : undefined, options.budgetMs ?? DEFAULT_CAMERA_GLANCE_BUDGET_MS);
  const glanceMs = ok ? predictedGlanceMs(bench, glanceEdge) : undefined;
  return {
    connectionId,
    modelId,
    ok,
    samples,
    ...(ok && tokens > 0
      ? { msPerImageToken: Math.round((samples.reduce((sum, sample) => sum + sample.promptMs, 0) / tokens) * 100) / 100 }
      : {}),
    glanceEdge,
    ...(glanceMs === undefined ? {} : { glanceMs }),
    ...(message === undefined ? {} : { message }),
  };
}

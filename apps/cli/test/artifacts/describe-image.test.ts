import type { InvocationContext, ModelPort } from "@tavi/contracts";
import { TaviError } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  DESCRIBE_LOCAL_TIMEOUT_MS,
  describeImageFor,
  type DescribeImageDependencies,
} from "../../src/features/artifacts/describe-image.js";

/** `artifacts.view_image`'s describer: a chat whose model reads no images is handed a model's words for the picture. */

const context = { workspaceId: "default", runId: "run-1", principalId: "alice" } as unknown as InvocationContext;
const image = { artifactId: "art-1", mediaType: "image/jpeg" };
const vision = { connectionId: "vision", model: "qwen3.5-2b" };

function deps(
  over: Partial<DescribeImageDependencies> & { readonly answer?: string; readonly asked?: unknown[] } = {},
): DescribeImageDependencies {
  const stream: ModelPort["stream"] = async (request, options) => {
    over.asked?.push({ request, timeout: options.signal });
    return { status: "completed", text: over.answer ?? "A red square on the left, a blue circle on the right." } as never;
  };
  return {
    models: { stream },
    chatReadsImages: async () => false,
    target: async () => vision,
    readsImages: async () => true,
    local: async () => true,
    newId: () => "id",
    now: () => "2026-12-19T00:00:00.000Z",
    ...over,
  };
}

describe("describing a picture for a chat that cannot see", () => {
  it("leaves a chat whose model reads images alone", async () => {
    expect(await describeImageFor(deps({ chatReadsImages: async () => true }), context, image, undefined)).toBeUndefined();
  });

  it("asks the vision model with the picture and hands back its words and its name", async () => {
    const asked: { request: Parameters<ModelPort["stream"]>[0] }[] = [];
    const seen = await describeImageFor(deps({ asked }), context, image, undefined);
    expect(seen).toEqual({ description: "A red square on the left, a blue circle on the right.", describedBy: "vision/qwen3.5-2b" });
    const request = asked[0]?.request;
    expect(request).toMatchObject({ connectionId: "vision", model: "qwen3.5-2b", purpose: "vision", tools: [] });
    // The picture goes as the media reference the adapter resolves for the model that reads it.
    expect(JSON.stringify(request?.messages)).toContain('"taviMedia":{"artifactId":"art-1","mediaType":"image/jpeg"}');
    expect(DESCRIBE_LOCAL_TIMEOUT_MS).toBe(300_000);
  });

  it("says why there is no description: no model may, none reads images, an empty answer, a failure", async () => {
    const refused = await describeImageFor(
      deps({
        target: async () => {
          throw new TaviError("NOT_CONFIGURED", "This chat runs on a local model");
        },
      }),
      context,
      image,
      undefined,
    );
    expect(refused).toEqual({ unseen: expect.stringContaining("no model may describe it here (This chat runs on a local model)") });
    expect(await describeImageFor(deps({ readsImages: async () => false }), context, image, undefined)).toEqual({
      unseen: expect.stringContaining("no bound model reads images"),
    });
    const empty = await describeImageFor(deps({ answer: "  " }), context, image, undefined);
    expect(empty).toEqual({
      unseen: expect.stringContaining("vision/qwen3.5-2b, which reads images, gave no description (an empty answer)"),
    });
    // The model is bound already: the person is not told to bind one (SER8 re-test RT-UI-4).
    expect(empty).toEqual({ unseen: expect.stringContaining("is already set to describe pictures") });
    expect(empty).toEqual({ unseen: expect.not.stringContaining("they can bind a model that reads images to a role") });
    const failing = deps({
      models: {
        stream: async () => {
          throw new TaviError("MODEL_FAILED", "out of device memory");
        },
      },
    });
    expect(await describeImageFor(failing, context, image, undefined)).toEqual({
      unseen: expect.stringContaining("failed (out of device memory)"),
    });
    // Each tells the model what the person can do.
    expect(refused && "unseen" in refused ? refused.unseen : "").toContain("tavi models set-role vision");
  });
});

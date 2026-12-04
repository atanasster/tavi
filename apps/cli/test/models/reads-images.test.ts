import { describe, expect, it } from "vitest";

import { readsImagesOf } from "../../src/features/models/reads-images.js";

/** Whether a model is sent images: by its name, or by what its endpoint reported when discovered. */
describe("readsImagesOf", () => {
  const catalog = (capabilities: readonly string[]) => ({
    listCatalog: async () => [
      {
        connectionId: "box",
        modelId: "my-own-finetune.gguf",
        provenance: "live" as const,
        state: "available" as const,
        capabilities: [...capabilities],
      },
    ],
  });

  it("reads images for a model of any name whose catalog row says a projector is loaded", async () => {
    const target = { connectionId: "box", model: "my-own-finetune.gguf" };
    expect(await readsImagesOf(catalog(["image"]), target)).toBe(true);
    expect(await readsImagesOf(catalog([]), target)).toBe(false);
    // Another model on the same connection is not lent the row's capability.
    expect(await readsImagesOf(catalog(["image"]), { connectionId: "box", model: "other" })).toBe(false);
  });

  it("knows a vision family by its name without asking the catalog", async () => {
    let asked = false;
    const untouched = {
      listCatalog: () => {
        asked = true;
        return [];
      },
    };
    expect(await readsImagesOf(untouched, { connectionId: "box", model: "qwen3.5-2b" })).toBe(true);
    expect(asked).toBe(false);
  });
});

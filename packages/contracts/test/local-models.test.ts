import { describe, expect, it } from "vitest";

import {
  LOCAL_MODEL_TABLE,
  LocalModelTableSchema,
  pickLocalModel,
  sizedModelName,
  type Computer,
  type LocalModelTable,
} from "../src/index.js";

/** The bundled rows as if each had been tried. */
const TRIED: LocalModelTable = {
  ...LOCAL_MODEL_TABLE,
  models: LOCAL_MODEL_TABLE.models.map((row) => ({ ...row, tried: { shared: "2027-01-01", card: "2027-01-01" } })),
};
const mac = (memoryGb: number, freeDiskGb = 500): Computer => ({
  memoryGb,
  freeDiskGb,
  graphics: { kind: "shared", memoryGb },
});
const card = (cardGb: number): Computer => ({ memoryGb: 32, freeDiskGb: 500, graphics: { kind: "card", memoryGb: cardGb } });
const picked = (computer: Computer, table = TRIED) => {
  const choice = pickLocalModel(computer, table);
  return "row" in choice ? choice.row.model : choice.reason;
};

describe("the model offered for a computer", () => {
  it.each([
    [mac(8), "qwen3.5:4b"],
    [mac(16), "qwen3.5:9b"],
    [mac(24), "qwen3.5:9b"],
    [mac(32), "gemma4:26b"],
    [mac(64), "qwen3.6:35b-a3b"],
    // What a computer of that size says it has.
    [mac(15.4), "qwen3.5:9b"],
    [mac(4), "memory"],
    [card(6), "qwen3.5:4b"],
    [card(7.99), "qwen3.5:9b"],
    [card(24), "gemma4:26b"],
    [card(4), "memory"],
    [{ memoryGb: 64, freeDiskGb: 500 }, "no-graphics"],
    [{ memoryGb: 16, freeDiskGb: 500, raspberryPi: true }, "raspberry-pi"],
  ] satisfies [Computer, string][])("%j: %s", (computer, model) => {
    expect(picked(computer)).toBe(model);
  });

  it("is a smaller one where the disk holds no larger, and how much to free where it holds none", () => {
    expect(picked(mac(32, 14))).toBe("qwen3.5:9b");
    expect(pickLocalModel(mac(32, 3), TRIED)).toEqual({ reason: "disk", needsGb: 9 });
    // One that is here already takes no more of it.
    expect(pickLocalModel(mac(16, 3), TRIED, new Set(["qwen3.5:9b"]))).toMatchObject({ row: { model: "qwen3.5:9b" } });
    // Not known, it stands in no one's way.
    expect(picked({ memoryGb: 16, graphics: { kind: "shared", memoryGb: 16 } })).toBe("qwen3.5:9b");
  });

  it("is never one nobody has tried", () => {
    const only = (model: string): LocalModelTable => ({
      ...TRIED,
      models: TRIED.models.map((row) => (row.model === model ? row : { ...row, tried: { shared: null, card: null } })),
    });
    expect(picked(mac(64), only("qwen3.5:9b"))).toBe("qwen3.5:9b");
    expect(picked(mac(8), only("qwen3.5:9b"))).toBe("untried");
    // Tried on a Mac alone, it is not offered for a card.
    const macs = { ...TRIED, models: TRIED.models.map((row) => ({ ...row, tried: { shared: "2027-01-01", card: null } })) };
    expect(picked(mac(16), macs)).toBe("qwen3.5:9b");
    expect(picked(card(8), macs)).toBe("untried");
  });

  it("comes from a list ordered by what it asks for, that names nothing outside Ollama's library", () => {
    const { models } = LOCAL_MODEL_TABLE;
    for (const [before, after] of models.slice(1).map((row, index) => [models[index], row] as const)) {
      expect(after.sharedGb).toBeGreaterThan(before?.sharedGb ?? 0);
      expect(after.cardGb).toBeGreaterThan(before?.cardGb ?? 0);
    }
    const [row] = models;
    for (const model of ["example.com/someone/model:1b", "../model", "someone/model", ""])
      expect(LocalModelTableSchema.safeParse({ version: 1, models: [{ ...row, model }] }).success, model).toBe(false);
  });
});

describe("Tavi's own copy of a model", () => {
  it("says which model it is of, and how much context it has", () => {
    expect(sizedModelName("qwen3.5:4b", 16_384)).toBe("tavi-qwen3.5:4b-16k");
    expect(sizedModelName("llama3.2", 16_384)).toBe("tavi-llama3.2:16k");
    expect(sizedModelName("llama3.2:latest", 32_768)).toBe("tavi-llama3.2:32k");
    expect(sizedModelName("tavi-qwen3.5:4b-16k", 65_536)).toBe("tavi-qwen3.5:4b-64k");
    expect(sizedModelName("tavi-llama3.2:16k", 65_536)).toBe("tavi-llama3.2:64k");
    expect(sizedModelName("hf.co/someone/Model-GGUF:Q4_K_M", 16_384)).toBe("tavi-hf.co-someone-Model-GGUF:Q4_K_M-16k");
  });
});

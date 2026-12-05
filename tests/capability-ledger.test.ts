import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CAPABILITIES, delta, firstTurnCost, servePathCost, sumOrNull } from "../scripts/capability-ledger.mjs";

const root = join(import.meta.dirname, "..");
const LEDGER = join(root, "reports", "tier0", "ledger.json");

const bytes = z.number().int().nonnegative();
const signed = z.number().nullable();
const turn = z.strictObject({ toolSchemaBytes: signed, toolSchemaTokens: signed, promptBeyondToolsBytes: signed });

/** The ledger's shape, held here until the pack manifest's schema in contracts carries its figures. */
const LedgerSchema = z.strictObject({
  schema: z.literal(1),
  method: z.string(),
  recordedAt: z.iso.datetime(),
  platform: z.string(),
  machine: z.string(),
  node: z.string(),
  load: z.strictObject({ loadAvg1m: z.number(), cores: z.number().int().positive(), noisy: z.boolean() }),
  noisy: z.boolean(),
  memoryIterations: z.number().int().min(2),
  perWorker: z.strictObject({ file: z.string(), characters: bytes, twoByte: z.boolean(), sourceHeapBytes: bytes }).nullable(),
  capabilities: z.array(
    z.strictObject({
      id: z.string(),
      plugins: z.array(z.string()),
      packages: z.array(z.string()),
      external: z.array(z.string()),
      installed: z.strictObject({
        missing: z.array(z.string()),
        tarballBytes: bytes.nullable(),
        unpackedBytes: bytes.nullable(),
        closureOnly: z.strictObject({ packages: z.array(z.string()), bytes: bytes.nullable() }),
      }),
      servePath: z
        .strictObject({ modules: z.number().int(), bytes: z.number().int(), codeLoadsWhenOff: z.boolean().nullable() })
        .nullable(),
      firstTurn: z.strictObject({ full: turn, compact: turn, voice: turn }).nullable(),
      memory: z.strictObject({ heapAfterGcMb: signed, rssAfterGcMb: signed, coldStartWarmMs: signed }).nullable(),
      memoryReason: z.string().nullable(),
      error: z.string().nullable(),
    }),
  ),
});

describe("the capability ledger", () => {
  it("names each capability once, with something to measure", () => {
    const ids = CAPABILITIES.map((capability) => capability.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const capability of CAPABILITIES)
      expect(capability.packages.length + capability.external.length, capability.id).toBeGreaterThan(0);
  });

  it("takes a capability's cost as its plugins on less off, and its prompt cost beyond its tool schemas", () => {
    expect(delta(10.256, 4)).toBe(6.26);
    expect(delta(null, 4)).toBeNull();
    expect(sumOrNull([1, 2])).toBe(3);
    // A size that could not be read leaves the total unknown, not short.
    expect(sumOrNull([1, null])).toBeNull();
    expect(
      firstTurnCost(
        { firstTurnToolSchemaBytes: 5000, firstTurnPromptBytes: 9000 },
        { firstTurnToolSchemaBytes: 1000, firstTurnPromptBytes: 4600 },
      ),
    ).toEqual({ toolSchemaBytes: 4000, toolSchemaTokens: 1000, promptBeyondToolsBytes: 400 });
    const base = { totals: { modules: 100, bytes: 5000 }, packages: [{ package: "@tavi/plugin-x", modules: 3 }] };
    expect(servePathCost(base, { totals: { modules: 97, bytes: 4000 }, packages: [] }, ["@tavi/plugin-x"])).toEqual({
      modules: 3,
      bytes: 1000,
      codeLoadsWhenOff: false,
    });
    expect(servePathCost(base, base, ["@tavi/plugin-x"]).codeLoadsWhenOff).toBe(true);
  });

  it.skipIf(!existsSync(LEDGER))("parses as committed, with a reason wherever a memory figure is missing", () => {
    const ledger = LedgerSchema.parse(JSON.parse(readFileSync(LEDGER, "utf8")));
    for (const capability of ledger.capabilities) {
      if (capability.memory === null) expect(capability.memoryReason ?? capability.error, capability.id).not.toBeNull();
    }
  });
});

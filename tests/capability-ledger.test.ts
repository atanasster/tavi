import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CapabilityLedgerSchema } from "@tavi/contracts";

import { CAPABILITIES, delta, firstTurnCost, servePathCost, sumOrNull } from "../scripts/capability-ledger.mjs";
import { readLedgers } from "../scripts/pack-manifest.mjs";

const root = join(import.meta.dirname, "..");
const REPORTS = join(root, "reports", "tier0");
/** Every committed ledger: one per machine (`ledger-<machine>.json`) and the baseline's (`00-baseline-ledger-mac.json`). */
const LEDGERS = readdirSync(REPORTS).filter((name) => /(?:^|-)ledger(?:-[\w.-]+)?\.json$/.test(name));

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

  it("is committed for the Mac and the Linux arm64 container, and the pack manifest reads both", () => {
    expect(LEDGERS).toEqual(expect.arrayContaining(["ledger-mac.json", "ledger-docker-arm64.json"]));
    expect(readLedgers(root).map((ledger) => (ledger as { machine: string }).machine)).toEqual(
      expect.arrayContaining(["docker-arm64", "mac"]),
    );
  });

  it.each(LEDGERS)("%s parses, with a reason wherever a memory figure is missing", (name) => {
    const ledger = CapabilityLedgerSchema.parse(JSON.parse(readFileSync(join(REPORTS, name), "utf8")));
    for (const capability of ledger.capabilities) {
      if (capability.memory === null) expect(capability.memoryReason ?? capability.error, capability.id).not.toBeNull();
    }
  });
});

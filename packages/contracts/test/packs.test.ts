import { describe, expect, it } from "vitest";

import { CapabilityLedgerSchema, EmbeddedPackManifestSchema, PackManifestSchema } from "../src/index.js";

const SHA = "a".repeat(64);

/** A release's `packs.json`: core and the PDF engine, the engine measured once. */
function manifest() {
  return {
    schema: 1,
    version: "0.6.0",
    node: ">=24.15.0",
    generatedAt: "2026-12-20T10:00:00Z",
    profiles: { device: ["core"], full: ["core", "pdf"] },
    packs: [
      {
        id: "core",
        title: "Tavi core",
        kind: "core",
        plugins: ["tavi.tools"],
        packages: [{ name: "@tavi/cli", version: "0.6.0", file: "tavi-cli-0.6.0.tgz", sha256: SHA, bytes: 1000, unpackedBytes: 4000 }],
        external: [],
        needs: [],
        uses: [],
        platforms: null,
        installedBytes: 4000,
        cost: [],
      },
      {
        id: "pdf",
        title: "PDF reading and writing",
        kind: "engine",
        plugins: ["tavi.pdf"],
        packages: [
          {
            name: "@tavi/plugin-pdf",
            version: "0.6.0",
            file: "tavi-plugin-pdf-0.6.0.tgz",
            sha256: SHA,
            bytes: 3565158,
            unpackedBytes: 8703180,
          },
        ],
        external: [{ name: "playwright", range: "^1.65.1", installedBytes: 19922944 }],
        needs: ["core"],
        uses: [],
        platforms: ["darwin", "linux"],
        installedBytes: 28626124,
        cost: [
          {
            platform: "linux-arm64",
            machine: "docker-arm64",
            node: "24.23.0",
            measuredAt: "2026-12-18",
            method: "tier0-v1",
            heapMb: 0.4,
            rssMb: -1.1,
            coldStartMs: null,
            toolSchemaTokens: { full: 1840, compact: 0, voice: 0 },
          },
        ],
      },
    ],
  };
}

describe("PackManifestSchema", () => {
  it("accepts a release's manifest", () => {
    expect(PackManifestSchema.parse(manifest()).packs.map((pack) => pack.id)).toEqual(["core", "pdf"]);
  });

  it("takes an empty cost as not measured", () => {
    const value = manifest();
    value.packs[1]!.cost = [];
    expect(PackManifestSchema.parse(value).packs[1]?.cost).toEqual([]);
  });

  it("reads a kind it does not know, so an older CLI reads a newer release's manifest", () => {
    const value = manifest();
    value.packs[1]!.kind = "widget";
    expect(PackManifestSchema.parse(value).packs[1]?.kind).toBe("widget");
    value.packs[1]!.kind = "";
    expect(PackManifestSchema.safeParse(value).success).toBe(false);
  });

  it("refuses a digest that is not SHA-256 hex, and a tarball named by a path", () => {
    const badDigest = manifest();
    badDigest.packs[0]!.packages[0]!.sha256 = "abc";
    expect(PackManifestSchema.safeParse(badDigest).success).toBe(false);
    const path = manifest();
    path.packs[0]!.packages[0]!.file = "../tavi-cli-0.6.0.tgz";
    expect(PackManifestSchema.safeParse(path).success).toBe(false);
  });

  it("refuses a profile or a need naming no pack, and a pack listed twice", () => {
    const profile = manifest();
    profile.profiles.full.push("video");
    expect(PackManifestSchema.safeParse(profile).error?.issues[0]?.message).toBe("profile full names no pack video");
    const need = manifest();
    need.packs[1]!.needs = ["core", "video"];
    expect(PackManifestSchema.safeParse(need).success).toBe(false);
    const twice = manifest();
    twice.packs.push(twice.packs[1]!);
    expect(PackManifestSchema.safeParse(twice).success).toBe(false);
  });
});

describe("EmbeddedPackManifestSchema", () => {
  it("accepts the CLI's copy: no tarball or digest, the CLI's own sizes unknown", () => {
    const value = manifest() as unknown as {
      packs: { installedBytes: number | null; packages: Record<string, unknown>[] }[];
    };
    for (const pack of value.packs)
      for (const entry of pack.packages) {
        delete entry["file"];
        delete entry["sha256"];
      }
    const core = value.packs[0]!;
    core.installedBytes = null;
    core.packages[0]!["bytes"] = null;
    core.packages[0]!["unpackedBytes"] = null;
    const parsed = EmbeddedPackManifestSchema.parse(value);
    expect(parsed.packs[0]?.packages[0]).toEqual({ name: "@tavi/cli", version: "0.6.0", bytes: null, unpackedBytes: null });
    // The release's own manifest needs every figure.
    expect(PackManifestSchema.safeParse(value).success).toBe(false);
  });
});

describe("CapabilityLedgerSchema", () => {
  /** One machine's ledger: the PDF engine measured, the MCP client not measured on it. */
  function ledger() {
    const capability = (id: string) => ({
      id,
      plugins: id === "pdf" ? ["tavi.pdf"] : [],
      packages: id === "pdf" ? ["@tavi/plugin-pdf"] : [],
      external: id === "pdf" ? [] : ["@modelcontextprotocol/client"],
      installed: { missing: [], tarballBytes: null, unpackedBytes: 4000, closureOnly: { packages: [], bytes: 0 } },
      servePath: { modules: 0, bytes: 0, codeLoadsWhenOff: id === "pdf" ? false : null },
      firstTurn: null,
      memory: id === "pdf" ? { heapAfterGcMb: 0.4, rssAfterGcMb: -1.1, coldStartWarmMs: 12 } : null,
      memoryReason: id === "pdf" ? null : "not measured (--skip-memory)",
      error: null,
    });
    return {
      schema: 1,
      method: "tier0-v2",
      recordedAt: "2026-12-05T12:00:00.000Z",
      platform: "linux-arm64",
      machine: "docker-arm64",
      node: "24.15.0",
      load: { loadAvg1m: 0.4, cores: 4, noisy: false },
      noisy: false,
      memoryIterations: 6,
      perWorker: null,
      capabilities: [capability("pdf"), capability("mcp")],
    };
  }

  it("accepts a machine's ledger, a figure not measured as null", () => {
    expect(CapabilityLedgerSchema.parse(ledger()).capabilities.map((entry) => entry.memory?.heapAfterGcMb ?? null)).toEqual([0.4, null]);
  });

  it("refuses a field it does not name, and a size that is no byte count", () => {
    expect(CapabilityLedgerSchema.safeParse({ ...ledger(), extra: 1 }).success).toBe(false);
    const broken = ledger();
    broken.capabilities[0]!.installed.unpackedBytes = -1;
    expect(CapabilityLedgerSchema.safeParse(broken).success).toBe(false);
  });
});

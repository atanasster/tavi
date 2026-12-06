import { z } from "zod";

/**
 * A release's pack manifest (`packs.json`): what each capability pack is made of, what it costs to install and,
 * where the capability ledger measured it, to run. `scripts/pack-release.mjs` writes it beside the tarballs, listed
 * in `SHA256SUMS`, and an embedded copy (`EmbeddedPackManifestSchema`) into the CLI's `dist/` before the CLI is packed,
 * so an installed CLI knows the packs offline. Objects are not strict: a reader keeps working on a newer release's
 * manifest that adds a field.
 */

/** What a pack is: Tavi's core, an engine, a plugin, a messaging channel, an interface, a tool, or an engine's add-on. */
export const PACK_KINDS = ["core", "engine", "plugin", "channel", "interface", "tool", "addon"] as const;

const PackIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
const ByteCountSchema = z.number().int().nonnegative();

/** A first-party package of a pack, as the release ships it: its tarball, digest and sizes. */
const PackPackageSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  /** The tarball's file name in the release folder, never a path. */
  file: z.string().regex(/^[^/\\]+\.tgz$/),
  /** SHA-256 of the tarball, in hex, as `SHA256SUMS` has it. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** The tarball's size. */
  bytes: ByteCountSchema,
  /** The size of the files the tarball unpacks to. */
  unpackedBytes: ByteCountSchema,
});

/** A third-party package a pack alone brings, installed from the registry at the range its declaring manifest names. */
const PackExternalSchema = z.object({
  name: z.string().min(1),
  range: z.string().min(1),
  /**
   * What installing it adds: its dependency closure less what the CLI's own dependencies already install. Two of a
   * pack's third-party packages may share a dependency, so these may overlap; the pack's `installedBytes` counts it once.
   */
  installedBytes: ByteCountSchema,
});

/**
 * One measurement of what a pack costs at run time, from the committed capability ledger: the difference its plugins
 * make with them on and off. A figure is `null` when it was not measured (a reader shows "not measured", never zero);
 * a delta may be negative within the noise.
 */
export const PackCostSchema = z.object({
  /** `process.platform` and `process.arch` of the machine measured, such as `linux-arm64`. */
  platform: z.string().min(1),
  /**
   * The machine measured, as the ledger names it: `mac`, `docker-arm64` (a container, not a board), a board's model.
   * Absent from a manifest packed before it was recorded; a reader then names the platform.
   */
  machine: z.string().min(1).optional(),
  /** The machine's load exceeded half its cores while it was measured: its RSS and start-up figures are rough. */
  noisy: z.boolean().optional(),
  node: z.string().min(1),
  measuredAt: z.iso.date(),
  /** The profiler's method label; figures under different methods are not comparable. */
  method: z.string().min(1),
  heapMb: z.number().nullable(),
  rssMb: z.number().nullable(),
  coldStartMs: z.number().nullable(),
  /** The tool-schema tokens it adds to a first turn under each tool profile; `null` when it has no plugin to measure. */
  toolSchemaTokens: z
    .object({ full: z.number().int().nullable(), compact: z.number().int().nullable(), voice: z.number().int().nullable() })
    .nullable(),
});
export type PackCost = z.infer<typeof PackCostSchema>;

/** A first turn's cost under one tool profile: tool-schema bytes, their estimated tokens, and prompt bytes beyond them. */
const LedgerTurnSchema = z.strictObject({
  toolSchemaBytes: z.number().nullable(),
  toolSchemaTokens: z.number().nullable(),
  promptBeyondToolsBytes: z.number().nullable(),
});

const LedgerByteCountSchema = ByteCountSchema.nullable();

/**
 * The capability ledger (`reports/tier0/ledger-<machine>.json`, `scripts/capability-ledger.mjs`): what each optional
 * capability costs on one machine, measured with it on and off. `PackCostSchema`'s figures are read from it, summed per
 * pack. Strict, unlike the manifest: it is a committed measurement, and a field it does not name is a drift to catch.
 * A figure that could not be taken is `null`, never zero; `memoryReason` or `error` says why.
 */
export const CapabilityLedgerSchema = z.strictObject({
  schema: z.literal(1),
  method: z.string().min(1),
  recordedAt: z.iso.datetime(),
  platform: z.string().min(1),
  machine: z.string().min(1),
  node: z.string().min(1),
  load: z.strictObject({ loadAvg1m: z.number(), cores: z.number().int().positive(), noisy: z.boolean() }),
  noisy: z.boolean(),
  /** Runs per side of each heap, RSS and start-up figure; the first of them has a cold compile cache. */
  memoryIterations: z.number().int().min(2),
  /** What each plugin worker pays for its own copy of the worker bootstrap. */
  perWorker: z
    .strictObject({ file: z.string().min(1), characters: ByteCountSchema, twoByte: z.boolean(), sourceHeapBytes: ByteCountSchema })
    .nullable(),
  capabilities: z.array(
    z.strictObject({
      id: PackIdSchema,
      plugins: z.array(z.string().min(1)),
      packages: z.array(z.string().min(1)),
      external: z.array(z.string().min(1)),
      installed: z.strictObject({
        /** Its packages this machine does not have installed. */
        missing: z.array(z.string().min(1)),
        tarballBytes: LedgerByteCountSchema,
        unpackedBytes: LedgerByteCountSchema,
        closureOnly: z.strictObject({ packages: z.array(z.string().min(1)), bytes: LedgerByteCountSchema }),
      }),
      /** What it adds to `tavi serve`'s load; `codeLoadsWhenOff` is null when no plugin turns it off. */
      servePath: z
        .strictObject({ modules: z.number().int(), bytes: z.number().int(), codeLoadsWhenOff: z.boolean().nullable() })
        .nullable(),
      firstTurn: z.strictObject({ full: LedgerTurnSchema, compact: LedgerTurnSchema, voice: LedgerTurnSchema }).nullable(),
      /** Heap and RSS after two collections and the warm-cache start-up it adds; a delta may be negative within the noise. */
      memory: z
        .strictObject({ heapAfterGcMb: z.number().nullable(), rssAfterGcMb: z.number().nullable(), coldStartWarmMs: z.number().nullable() })
        .nullable(),
      memoryReason: z.string().min(1).nullable(),
      error: z.string().min(1).nullable(),
    }),
  ),
});

const PackSchema = z.object({
  id: PackIdSchema,
  title: z.string().min(1),
  /**
   * One of `PACK_KINDS` today. Any non-empty string is read, so a CLI keeps reading a newer release's manifest that
   * adds a kind; a reader treats a kind it does not know as a plain pack.
   */
  kind: z.string().min(1),
  /** The built-in plugin ids it brings. */
  plugins: z.array(z.string().min(1)),
  packages: z.array(PackPackageSchema),
  external: z.array(PackExternalSchema),
  /** Packs installed with it. */
  needs: z.array(PackIdSchema),
  /** Packs it uses when present; it degrades without them. */
  uses: z.array(PackIdSchema),
  /** `process.platform` values it runs on, or `null` for every platform. */
  platforms: z.array(z.string().min(1)).min(1).nullable(),
  /** Its packages' unpacked bytes and the installed bytes of its third-party packages' closure, each package once. */
  installedBytes: ByteCountSchema,
  /** The ledger's measurements, one per platform measured; empty when none was. */
  cost: z.array(PackCostSchema),
});

const PackManifestBaseSchema = z.object({
  schema: z.literal(1),
  /** The release's version: the CLI's. */
  version: z.string().min(1),
  /** The Node.js range every package's `engines` asks for. */
  node: z.string().min(1),
  generatedAt: z.iso.datetime(),
  /**
   * The packs of each install shape: `device` is core alone, `full` every pack a full install includes. A pack limited
   * to other platforms (`platforms`) is left out where it cannot run.
   */
  profiles: z.object({ device: z.array(PackIdSchema), full: z.array(PackIdSchema) }),
  packs: z.array(PackSchema),
});

/** Ids are unique, and every id a profile, `needs` or `uses` names is a pack's. */
function checkPackIds(
  manifest: {
    readonly profiles: Readonly<Record<string, readonly string[]>>;
    readonly packs: readonly { readonly id: string; readonly needs: readonly string[]; readonly uses: readonly string[] }[];
  },
  context: z.RefinementCtx,
): void {
  const ids = new Set<string>();
  manifest.packs.forEach((pack, index) => {
    if (ids.has(pack.id)) context.addIssue({ code: "custom", message: `pack ${pack.id} is listed twice`, path: ["packs", index, "id"] });
    ids.add(pack.id);
  });
  for (const [profile, members] of Object.entries(manifest.profiles))
    for (const id of members.filter((member) => !ids.has(member)))
      context.addIssue({ code: "custom", message: `profile ${profile} names no pack ${id}`, path: ["profiles", profile] });
  manifest.packs.forEach((pack, index) => {
    for (const field of ["needs", "uses"] as const)
      for (const id of pack[field].filter((member) => !ids.has(member)))
        context.addIssue({ code: "custom", message: `pack ${pack.id} ${field} no pack ${id}`, path: ["packs", index, field] });
  });
}

/** `packs.json` in a release folder. */
export const PackManifestSchema = PackManifestBaseSchema.superRefine(checkPackIds);
export type PackManifest = z.infer<typeof PackManifestSchema>;

/**
 * The CLI's own copy (`dist/packs.json`): written before the CLI is packed, so it names no tarball or digest, and the
 * CLI's own sizes, which that copy is part of, are `null` (and with them core's `installedBytes`).
 */
const EmbeddedPackPackageSchema = PackPackageSchema.omit({ file: true, sha256: true }).extend({
  bytes: ByteCountSchema.nullable(),
  unpackedBytes: ByteCountSchema.nullable(),
});

export const EmbeddedPackManifestSchema = PackManifestBaseSchema.extend({
  packs: z.array(PackSchema.extend({ packages: z.array(EmbeddedPackPackageSchema), installedBytes: ByteCountSchema.nullable() })),
}).superRefine(checkPackIds);
export type EmbeddedPackManifest = z.infer<typeof EmbeddedPackManifestSchema>;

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

import type { PackManifest } from "@tavi/contracts";

/**
 * Packs the built workspace into `out`: every release package, the CLI last with its own copy of the pack manifest
 * in `dist/packs.json`, then the release's `packs.json`, the installer, `tavi-schemas-<version>.tgz` and `SHA256SUMS`. Refuses an `out` that already
 * holds a tarball. Returns the release's manifest.
 */
export function packRelease(out: string): Promise<PackManifest>;
/** The folders under `docs/` the schemas archive carries. */
export const SCHEMA_FOLDERS: readonly string[];
/** `tavi-schemas-<version>.tgz` in `out`: the JSON Schemas and their vectors, and the motion and display vectors. Returns its file name. */
export function packSchemas(out: string, version: string): string;
/** `SHA256SUMS` in `directory`: one line per tarball, the pack manifest and the installer. */
export function writeChecksums(directory: string): void;
/** Rewrites the package tarball at `file` without its source maps (`*.map`), each with the extended headers it had. */
export function withoutSourceMaps(file: string): void;
/** The `## <heading>` section of the changelog, without its heading, or `undefined`. */
export function changelogSection(changelog: string, heading: string): string | undefined;

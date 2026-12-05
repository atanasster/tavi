import type { PackManifest } from "@tavi/contracts";

/**
 * Packs the built workspace into `out`: every release package, the CLI last with its own copy of the pack manifest
 * in `dist/packs.json`, then the release's `packs.json`, the installer and `SHA256SUMS`. Refuses an `out` that already
 * holds a tarball. Returns the release's manifest.
 */
export function packRelease(out: string): Promise<PackManifest>;
/** `SHA256SUMS` in `directory`: one line per tarball, the pack manifest and the installer. */
export function writeChecksums(directory: string): void;
/** The `## <heading>` section of the changelog, without its heading, or `undefined`. */
export function changelogSection(changelog: string, heading: string): string | undefined;

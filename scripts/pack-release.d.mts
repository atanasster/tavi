import type { PackManifest } from "@tavi/contracts";

/**
 * Packs the built workspace into `out`: every release package, the CLI last with its own copy of the pack manifest
 * in `dist/packs.json`, then the release's `packs.json`, the installer, `tavi-schemas-<version>.tgz`, `tavi-lock.json` (unless `lock` is
 * false) and `SHA256SUMS`. Refuses an `out` that already
 * holds a tarball. Returns the release's manifest.
 */
export function packRelease(out: string, options?: { readonly lock?: boolean }): Promise<PackManifest>;
/** The lockfile a release ships, which install.sh installs from. */
export const RELEASE_LOCK_FILE: string;
/** A full install's dependencies as install.sh writes them: each pack's packages by `file:../cache/<sha256>.tgz`, its third-party packages by range, Playwright left out. */
export function releaseDependencies(manifest: PackManifest): Record<string, string>;
/** Packages only Windows loads, marked optional and win32-only in the release lock. */
export const WINDOWS_ONLY_PACKAGES: readonly string[];
/** `lock` with every copy of a {@link WINDOWS_ONLY_PACKAGES} package marked optional and `os: ["win32"]`. */
export function windowsOnlyInLock<Lock extends { readonly packages?: Record<string, object> }>(lock: Lock): Lock;
/** `tavi-lock.json` in `out`: npm's lockfile for an install of every pack, resolved through `npm(cwd, args)`. Returns its file name. */
export function writeReleaseLock(out: string, manifest: PackManifest, npm?: (cwd: string, args: readonly string[]) => void): string;
/** The folders under `docs/` the schemas archive carries. */
export const SCHEMA_FOLDERS: readonly string[];
/** `tavi-schemas-<version>.tgz` in `out`: the JSON Schemas and their vectors, and the motion and display vectors. Returns its file name. */
export function packSchemas(out: string, version: string): string;
/** `SHA256SUMS` in `directory`: one line per tarball, the pack manifest, the lockfile and the installer. */
export function writeChecksums(directory: string): void;
/** Rewrites the package tarball at `file` without its source maps (`*.map`), each with the extended headers it had. */
export function withoutSourceMaps(file: string): void;
/** The `## <heading>` section of the changelog, without its heading, or `undefined`. */
export function changelogSection(changelog: string, heading: string): string | undefined;

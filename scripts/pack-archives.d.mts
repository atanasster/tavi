import type { PackManifest } from "@tavi/contracts";

/** A system an archive is made for, in Node's own words. */
export interface ArchiveTarget {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
}
/** The systems an archive is made for, by the name in its file name. */
export const ARCHIVE_TARGETS: Readonly<Record<string, ArchiveTarget>>;
/** `tavi-<version>-<target>.tar.gz`. */
export function archiveFile(version: string, target: string): string;
/** Which Node.js the archives carry, and the fingerprints and the file of its releasers' keys. */
export interface NodeRuntime {
  readonly version: string;
  readonly signers: readonly string[];
  readonly keys: string;
}
export function nodeRuntime(folder?: string): NodeRuntime;
/** The digests in a clear-signed `SHASUMS256.txt.asc`, by file name; throws unless one of `signers` signed it. */
export function signedChecksums(signed: string | Uint8Array, runtime: Pick<NodeRuntime, "signers" | "keys">): Map<string, string>;
/** The full profile's packs as an installer chooses them on `platform`. */
export function packsFor(manifest: Pick<PackManifest, "packs" | "profiles">, platform: NodeJS.Platform): PackManifest["packs"];
/** Takes the prebuilt addons and programs of other systems out of `modules`. */
export function pruneForeignBinaries(modules: string, target: ArchiveTarget): void;
/** `lock` with the packages kept for Windows alone as any other, for npm to install them from another system. */
export function withWindowsPackages<Lock extends { readonly packages: Record<string, object> }>(lock: Lock): Lock;
/** Adds an archive for each of `targets` (every one when left out) to the release in `release`, and to its SHA256SUMS. */
export function packArchives(release: string, targets?: readonly string[]): Promise<void>;

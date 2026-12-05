/** A packed tarball's facts, read from the tar itself. */
export interface TarballFacts {
  readonly name: string;
  readonly version: string;
  readonly bytes: number;
  readonly unpackedBytes: number;
  readonly sha256: string;
}

/** A packed tarball's package name and version, its size and SHA-256, and the size of the files it unpacks to. */
export function tarballFacts(path: string): TarballFacts;

/** The pack manifest for the packed tarballs `packed` (package name to facts and file name). */
export function packManifest(
  root: string,
  packed: ReadonlyMap<string, TarballFacts & { readonly file: string }>,
  options: { readonly generatedAt: string; readonly embedded?: boolean },
): unknown;

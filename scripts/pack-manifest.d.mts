/** A packed tarball's facts, read from the tar itself. */
export interface TarballFacts {
  readonly name: string;
  readonly version: string;
  readonly bytes: number;
  readonly unpackedBytes: number;
  readonly sha256: string;
}

/** One entry of an uncompressed tar: its path (a long name before it wins), type, data and the whole of it as stored. */
export interface TarEntry {
  readonly name: string;
  readonly type: string;
  readonly data: Buffer;
  readonly blocks: readonly Buffer[];
}

/** Each entry of an uncompressed tar, in order. */
export function tarEntries(tar: Buffer): Generator<TarEntry>;

/** A packed tarball's package name and version, its size and SHA-256, and the size of the files it unpacks to. */
export function tarballFacts(path: string): TarballFacts;

/** The pack manifest for the packed tarballs `packed` (package name to facts and file name). */
export function packManifest(
  root: string,
  packed: ReadonlyMap<string, TarballFacts & { readonly file: string }>,
  options: { readonly generatedAt: string; readonly embedded?: boolean },
): unknown;

/** Every `reports/tier0/ledger-<machine>.json` under `root`, parsed, by file name. */
export function readLedgers(root: string): unknown[];

/** What `ledger` measured of `pack` (its plugins, packages and third-party packages), or undefined. */
export function packCost(
  pack: {
    readonly plugins: readonly string[];
    readonly packages: readonly string[];
    readonly external: readonly string[];
    readonly platforms: readonly string[] | null;
  },
  ledger: unknown,
): PackCostEntry | undefined;

/** `costs` with each profile's tool schema tokens the largest any machine counted, on every machine. */
export function sameSchemaTokens<Cost extends { readonly toolSchemaTokens: PackCostEntry["toolSchemaTokens"] }>(
  costs: readonly Cost[],
): Cost[];

/** One machine's measurement of a pack, as `packs.json` carries it (`PackCostSchema` in @tavi/contracts). */
export interface PackCostEntry {
  readonly platform: string;
  readonly machine: string;
  readonly noisy: boolean;
  readonly node: string;
  readonly measuredAt: string;
  readonly method: string;
  readonly heapMb: number | null;
  readonly rssMb: number | null;
  readonly coldStartMs: number | null;
  readonly toolSchemaTokens: { readonly full: number | null; readonly compact: number | null; readonly voice: number | null } | null;
}

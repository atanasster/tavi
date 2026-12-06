/** A capability the ledger measures: the plugins that turn it on, its first-party packages, its third-party ones. */
export interface LedgerCapability {
  readonly id: string;
  readonly plugins: readonly string[];
  readonly packages: readonly string[];
  readonly external: readonly string[];
  readonly offByDefault?: boolean;
  readonly offWith?: readonly string[];
}

export const CAPABILITIES: readonly LedgerCapability[];

/** `on` less `off`, rounded; null when either side is missing. */
export function delta(on: unknown, off: unknown, digits?: number): number | null;

/** The first turn's tool-schema and prompt figures a capability adds under one tool profile. */
export function firstTurnCost(
  on: { readonly firstTurnToolSchemaBytes: number | null; readonly firstTurnPromptBytes: number | null },
  off: { readonly firstTurnToolSchemaBytes: number | null; readonly firstTurnPromptBytes: number | null },
): { toolSchemaBytes: number | null; toolSchemaTokens: number | null; promptBeyondToolsBytes: number | null };

interface Listing {
  readonly totals: { readonly modules: number; readonly bytes: number };
  readonly packages: readonly { readonly package: string; readonly modules: number }[];
}

/** The serve-path figures a capability adds: the listing with everything on against the one with its plugins off. */
export function servePathCost(
  base: Listing,
  off: Listing,
  packages: readonly string[],
): { modules: number; bytes: number; codeLoadsWhenOff: boolean };

/** `value` rounded to `digits` decimals (default 2). */
export function round(value: number, digits?: number): number;

/** The installed folder of the third-party package `name` as the first of `directories` (then the root) resolves it. */
export function installedFolder(root: string, name: string, directories?: readonly string[]): string | undefined;

/** The installed packages only `start` brings beside `others`, and their bytes (null when one is unknown). */
export function closureOnly(
  root: string,
  start: readonly string[],
  others: readonly string[],
  installedClosure: (
    root: string,
    directories: readonly string[],
    options?: { readonly bundled: "walk" | "skip" },
  ) => readonly { readonly directory: string; readonly manifest: { readonly name?: string } }[],
  folders?: ReadonlyMap<string, string>,
  packedOf?: (folder: string) => { readonly unpackedBytes: number | null },
): { packages: string[]; bytes: number | null };

/** The bytes of the files under `directory`, not counting nested `node_modules`. */
export function folderBytes(directory: string): number;

/** The sum, or null when any value is null. */
export function sumOrNull(values: readonly (number | null | undefined)[]): number | null;

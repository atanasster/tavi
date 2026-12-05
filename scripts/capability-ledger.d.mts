/** A capability the ledger measures: the plugins that turn it on, its first-party packages, its third-party ones. */
export interface LedgerCapability {
  readonly id: string;
  readonly plugins: readonly string[];
  readonly packages: readonly string[];
  readonly external: readonly string[];
  readonly offByDefault?: boolean;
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

/** The sum, or null when any value is null. */
export function sumOrNull(values: readonly (number | null | undefined)[]): number | null;

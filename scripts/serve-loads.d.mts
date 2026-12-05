/** One module as the load hook recorded it: `at` in epoch milliseconds. */
export interface LoadRecord {
  readonly url: string;
  readonly format: string | null;
  readonly bytes: number;
  readonly at: number;
}

export interface LoadSide {
  readonly modules: number;
  readonly bytes: number;
}

export interface PackageLoads {
  readonly package: string;
  readonly modules: number;
  readonly bytes: number;
  readonly formats: Readonly<Record<string, number>>;
  readonly firstLoadMs: number;
  readonly beforeReady: number;
  readonly afterReady: number;
}

export interface LoadSummary {
  readonly totals: LoadSide & { readonly beforeReady: LoadSide; readonly afterReady: LoadSide };
  readonly packages: readonly PackageLoads[];
  readonly files: readonly {
    readonly path: string;
    readonly package: string;
    readonly format: string;
    readonly bytes: number;
    readonly ms: number;
    readonly beforeReady: boolean;
  }[];
}

/** The hook's records as a listing: totals before and after ready, and each package's modules, largest first. */
export function summarizeLoads(
  records: readonly LoadRecord[],
  options: { readonly startedAt: number; readonly readyAt?: number; readonly packageOf?: (url: string) => string },
): LoadSummary;

/** The npm packages in a listing: neither a workspace package (`@tavi/*`) nor Node's own. */
export function thirdPartyPackages(summary: LoadSummary): string[];

/** Starts the owner under the load hook and returns what it loaded, with when it started and was ready. */
export function recordServeLoads(options: {
  readonly executable: string;
  readonly client: string;
  readonly serveArgs?: readonly string[];
  readonly pluginsOn?: readonly string[];
  readonly pluginsOff?: readonly string[];
  readonly settleMs?: number;
  readonly env?: Readonly<Record<string, string>>;
}): Promise<{ records: LoadRecord[]; startedAt: number; readyAt: number }>;

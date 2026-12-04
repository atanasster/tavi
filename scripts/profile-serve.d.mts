/** What a low-memory service unit sets for the owner; `--unit-flags` runs the profiled owner under the same. */
export const UNIT_FLAGS: { readonly nodeOptions: readonly string[]; readonly env: Readonly<Record<string, string>> };

/** The method a report's figures were taken by. */
export const PROFILE_METHOD: string;

/** `/proc/<pid>/smaps_rollup`'s `Name: <n> kB` lines as `{ Name: kB }`. */
export function parseSmapsRollup(text: string): Record<string, number>;

export interface SmapsRollupSummary {
  readonly rssMb: number | null;
  readonly pssMb: number | null;
  readonly pssAnonMb: number | null;
  readonly pssFileMb: number | null;
  readonly anonymousMb: number | null;
  readonly privateDirtyMb: number | null;
  readonly swapMb: number | null;
}

/** RSS, PSS split anonymous and file-backed, private dirty and swap, in MB; null without an `Rss` line. */
export function smapsRollupSummary(fields: Record<string, number>): SmapsRollupSummary | null;

/** The 1-minute load average and core count; `noisy` when the load exceeds half the cores. */
export function loadState(oneMinute?: number, cores?: number): { loadAvg1m: number; cores: number; noisy: boolean };

export interface ProfileOptions {
  readonly unitFlags: boolean;
  readonly compileCache: "on" | "off";
}

/** The owner's environment for one iteration. */
export function ownerEnvironment(
  options: ProfileOptions,
  base: Readonly<Record<string, string | undefined>>,
  iteration: { readonly cacheDirectory: string; readonly control: string; readonly preload: boolean },
): Record<string, string | undefined>;

/** A profile's medians; a figure no run could measure is null. */
export interface ProfileMedian {
  readonly coldStartMs: number | null;
  /** The median start-up over the runs with a warm compile cache: the figure a target is compared with. */
  readonly coldStartWarmMs: number | null;
  readonly coldStartColdMs: number | null;
  readonly collectedRssMb: number | null;
  readonly collectedHeapUsedMb: number | null;
  readonly collectedPssMb: number | null;
  readonly [figure: string]: number | null;
}

/** The medians over a profile's runs, with the warm- and cold-cache start-ups. */
export function summarize(runs: readonly Record<string, unknown>[]): ProfileMedian;

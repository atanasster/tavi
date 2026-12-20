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

export interface StringAttribution {
  readonly allMb: number;
  readonly source: {
    readonly scripts: number;
    readonly mb: number;
    readonly twoByteScripts: number;
    readonly twoByteExcessMb: number;
    readonly byPackage: readonly {
      readonly package: string;
      readonly scripts: number;
      readonly heapMb: number;
      readonly diskCharactersMb: number;
      readonly unreadScripts: number;
      readonly twoByteScripts: number;
      readonly twoByteExcessMb: number;
    }[];
  };
  readonly other: {
    readonly count: number;
    readonly mb: number;
    readonly bySize: readonly { readonly size: string; readonly count: number; readonly mb: number }[];
    readonly largest: readonly { readonly type: string; readonly kb: number; readonly preview: string }[];
  };
}

/** Where a heap snapshot's strings are: module source by package with its two-byte excess, and the rest by size. */
export function stringAttribution(
  snapshot: unknown,
  options?: {
    readonly charactersOf?: (name: string) => number | undefined;
    readonly packageOf?: (name: string) => string;
  },
): StringAttribution;

/** A `file:` URL's path, read as Windows or POSIX by the URL itself (a drive letter or UNC host), not by this machine. */
export function pathOfFileUrl(url: string): string;

/** The package a module belongs to, from its V8 script name (a URL or a path, POSIX or Windows). */
export function packageOfScript(url: string): string;

/** The owner process as `waitForOwner` and `stopOwner` see it: a spawned child. */
interface OwnerProcess {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  kill(signal: NodeJS.Signals): boolean;
  once(event: "exit", listener: () => void): unknown;
}

/** Waits for a starting owner's `ipc.json` and a connected client; throws if it exits first or times out. */
export function waitForOwner<Client>(
  owner: OwnerProcess,
  dataDir: string,
  connectToOwner: (dataDir: string) => Promise<Client>,
  options?: { readonly startTime?: number; readonly timeoutMs?: number; readonly stderr?: () => string },
): Promise<{ client: Client; ipcJsonMs: number }>;

/** Stops an owner with SIGTERM, and SIGKILL after `graceMs`; true when it had to be killed. */
export function stopOwner(owner: OwnerProcess, graceMs?: number): Promise<boolean>;

/** One mapping of `/proc/<pid>/smaps`. */
export interface SmapsMapping {
  readonly start: bigint;
  readonly end: bigint;
  readonly perms: string;
  readonly path: string;
  readonly sizeKb: number;
  readonly rssKb: number;
  readonly pssKb: number;
}

/** `/proc/<pid>/smaps` as one entry per mapping. */
export function parseSmaps(text: string): SmapsMapping[];

/** What a mapping is: by name for a named one, by shape (a heuristic) for an anonymous one. */
export function mappingKind(
  mapping: SmapsMapping,
  previous: SmapsMapping | undefined,
  next: SmapsMapping | undefined,
  executable: string,
): string;

/** smaps grouped by kind, largest RSS first, in MB. */
export function rssByMapping(
  mappings: readonly SmapsMapping[],
  executable?: string,
): { kind: string; mappings: number; rssMb: number; pssMb: number }[];

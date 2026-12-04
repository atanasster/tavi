/** The target: what four screens may add to the owner's resident memory. */
export const SCREENS_RSS_TARGET_MB: number;
/** CPU the owner may spend over a quiet window with screens beyond what it spends with none. */
export const SCREENS_CPU_SLACK_MS: number;

export interface ProfileScreensOptions {
  readonly screens: number;
  readonly local: number;
  readonly iterations: number;
  readonly windowMs: number;
  readonly settleMs: number;
  readonly out: string | undefined;
  readonly executable: string;
  readonly client: string;
}

export interface QuietWindow {
  readonly rssMb: number;
  readonly heapMb: number;
  readonly cpuMs: number;
}

export function parseArgs(argv: readonly string[]): ProfileScreensOptions;
/** `ps`'s cumulative CPU time (`[[dd-]hh:]mm:ss.cc`) in milliseconds. */
export function cpuTimeMs(text: string): number;
/** The CPU a process has spent (ms) from its `/proc/<pid>/stat` line, in clock ticks of `ticksPerSecond`. */
export function procStatCpuMs(text: string, ticksPerSecond: number): number;
/** `footprint`'s total (`Footprint: 5328 KB`) in MB. */
export function footprintMb(text: string): number;
export function median(values: readonly number[]): number;
export function verdict(rounds: readonly { readonly none: QuietWindow; readonly screens: QuietWindow }[]): {
  readonly addedRssMb: number;
  readonly addedHeapMb: number;
  readonly addedCpuMs: number;
  readonly withinRss: boolean;
  readonly withinCpu: boolean;
};

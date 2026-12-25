import { fstatSync, ftruncateSync, writeSync } from "node:fs";

import { errorMessage } from "@tavi/contracts/util";

/**
 * The files a service unit sends the owner's output, or the web UI's, to (`--log-dir`: systemd's `StandardOutput=append:`, launchd's
 * `StandardOutPath`) grow until the disk is full: neither rotates them, and on a board that runs for months the card
 * fills. Under a service (`TAVI_SERVICE=1`) each empties its own output file once it passes
 * `SERVICE_OUTPUT_MAX_BYTES`, at start and every `SERVICE_OUTPUT_CHECK_MS`, leaving one line that says so. Both
 * service managers open the file to append, so what is written next lands at its new end. What it held is the
 * console output; the owner's own log (`<data-dir>/logs/tavi.log`) is rotated apart and keeps the record.
 */
export const SERVICE_OUTPUT_MAX_BYTES = 16 * 1024 * 1024;
export const SERVICE_OUTPUT_CHECK_MS = 3_600_000;

/** The output descriptors looked at: standard output and standard error. */
const OUTPUTS = [1, 2] as const;

export interface ServiceOutputDependencies {
  readonly size: (fd: number) => number | undefined;
  readonly empty: (fd: number, note: string) => void;
  readonly now: () => Date;
}

/** A descriptor's size when it is a regular file (a terminal, a pipe or the journal has none to trim). */
const regularFileSize = (fd: number): number | undefined => {
  const info = fstatSync(fd);
  return info.isFile() ? info.size : undefined;
};

const emptyWithNote = (fd: number, note: string): void => {
  ftruncateSync(fd, 0);
  writeSync(fd, note);
};

export const REAL_SERVICE_OUTPUT: ServiceOutputDependencies = { size: regularFileSize, empty: emptyWithNote, now: () => new Date() };

/** Empties each output file past `max`, leaving a line that says when and why. Returns the descriptors emptied. */
export function trimServiceOutput(
  deps: ServiceOutputDependencies = REAL_SERVICE_OUTPUT,
  max = SERVICE_OUTPUT_MAX_BYTES,
  onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void,
): number[] {
  const emptied: number[] = [];
  for (const fd of OUTPUTS) {
    try {
      const size = deps.size(fd);
      if (size === undefined || size <= max) continue;
      deps.empty(
        fd,
        `[tavi] ${deps.now().toISOString()}: this file had passed ${String(Math.round(max / 1024 / 1024))} MiB and was emptied; the owner's own log is <data-dir>/logs/tavi.log\n`,
      );
      emptied.push(fd);
    } catch (error) {
      onDiagnostic?.("the service's output file could not be trimmed", { fd, error: errorMessage(error) });
    }
  }
  return emptied;
}

/** Calls `tick` every `ms`, without keeping the process running for it, until the answer is called. */
export function every(tick: () => void, ms: number): () => void {
  const timer = setInterval(tick, ms);
  timer.unref();
  return () => clearInterval(timer);
}

/** Under a service, trims the output files now and every `SERVICE_OUTPUT_CHECK_MS` until `signal` ends. */
export function startServiceOutputTrim(
  options: {
    readonly env: NodeJS.ProcessEnv;
    readonly every: (tick: () => void, ms: number) => () => void;
    readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
    readonly deps?: ServiceOutputDependencies;
  },
  signal: AbortSignal,
): void {
  if (options.env["TAVI_SERVICE"] !== "1" || signal.aborted) return;
  const trim = (): void => {
    const emptied = trimServiceOutput(options.deps, SERVICE_OUTPUT_MAX_BYTES, options.onDiagnostic);
    if (emptied.length > 0) options.onDiagnostic?.("the service's output file passed its limit and was emptied", { fds: emptied });
  };
  trim();
  const stop = options.every(trim, SERVICE_OUTPUT_CHECK_MS);
  signal.addEventListener("abort", stop, { once: true });
}

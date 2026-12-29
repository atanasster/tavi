import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** One refusal of Seatbelt's, and the command (srt's encoding of its id) it was made to. */
export interface LoggedRefusal {
  readonly line: string;
  readonly encodedCommand: string;
}

/** Refused to nearly every process as it starts, and stops nothing (srt leaves out the same). */
const NOISE = /mDNSResponder|mach-lookup com\.apple\.(?:diagnosticd|analyticsd)/;

/** Reads `log stream`'s lines, one after another: a refusal, then the tag its profile gave it. */
export function refusalReader(onRefusal: (refusal: LoggedRefusal) => void): (line: string) => void {
  let refusal: string | undefined;
  return (line) => {
    const refused = /Sandbox:\s+(.*\bdeny\b.*)$/.exec(line)?.[1];
    if (refused !== undefined) {
      refusal = refused;
      return;
    }
    const encodedCommand = /^CMD64_(.+?)_END/.exec(line)?.[1];
    if (encodedCommand === undefined || refusal === undefined) return;
    if (!NOISE.test(refusal)) onRefusal({ line: refusal, encodedCommand });
    refusal = undefined;
  };
}

/** What ends the tag of every profile this process's srt writes, read from a wrapped command. */
export function refusalSuffix(argv: readonly string[]): string | undefined {
  return /CMD64_[A-Za-z0-9+/=_-]+?_END_(\w+_SBX)/.exec(argv.join("\n"))?.[1];
}

/**
 * macOS: every refusal the system logs under `suffix`, until this process ends. srt's own monitor keeps one refusal of
 * each chunk the log hands it, and a busy Mac's chunks hold several.
 */
export function readRefusals(suffix: string, onRefusal: (refusal: LoggedRefusal) => void): void {
  const child = spawn("/usr/bin/log", ["stream", "--predicate", `(eventMessage ENDSWITH "${suffix}")`, "--style", "compact"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  child.on("error", () => undefined);
  createInterface({ input: child.stdout }).on("line", refusalReader(onRefusal));
  process.once("exit", () => child.kill());
}

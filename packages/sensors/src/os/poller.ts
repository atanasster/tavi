import { errorMessage } from "@tavi/contracts/util";
import { OS_PROBE_KINDS, OsProbeUnsupported, readOsProbe, type OsProbeData, type OsProbeHost, type OsProbeName } from "./probes.js";

/** How often the probes that are on are read: each read spawns a system tool. */
export const OS_POLL_MS = 45_000;

/** How a probe stands: read, not read yet, or unavailable here (and why), as `tavi doctor` says it. */
export interface OsProbeStatus {
  readonly probe: OsProbeName;
  readonly state: "on" | "waiting" | "unavailable";
  readonly reason?: string;
}

export interface OsProbes {
  /** Reads the probes in `enabled` now and every `intervalMs`; a probe unavailable before is tried once again. */
  start(enabled: readonly OsProbeName[]): void;
  stop(): void;
  /** Reads each probe that is on and available once, now. */
  poll(): Promise<void>;
  status(): readonly OsProbeStatus[];
}

/**
 * The OS probes the person turned on (`sensor.os`), read on a timer and reported through `emit` as the kind's data. A
 * probe whose tool is missing or fails, or that this OS cannot answer cheaply, is marked unavailable once, with why,
 * and not read again until the probes are started again.
 */
export function createOsProbes(options: {
  readonly host: OsProbeHost;
  readonly emit: (kind: string, data: OsProbeData) => void;
  readonly intervalMs?: number;
}): OsProbes {
  let enabled: readonly OsProbeName[] = [];
  const read = new Set<OsProbeName>();
  const unavailable = new Map<OsProbeName, string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Bumped by each `start`: a poll begun for an earlier set says nothing once it is replaced. */
  let generation = 0;
  let polling: { readonly generation: number; readonly done: Promise<void> } | undefined;
  const pollOnce = async (mine: number): Promise<void> => {
    for (const probe of enabled) {
      if (mine !== generation) return;
      if (unavailable.has(probe)) continue;
      try {
        const data = await readOsProbe(probe, options.host);
        if (mine !== generation) return;
        options.emit(OS_PROBE_KINDS[probe], data);
        read.add(probe);
      } catch (error) {
        if (mine !== generation) return;
        unavailable.set(probe, error instanceof OsProbeUnsupported ? error.message : `its tool failed: ${errorText(error)}`);
      }
    }
  };
  const poll = async (): Promise<void> => {
    // One poll at a time: a slow tool never stacks reads. A poll for an earlier set is let finish (it stops at its
    // next read), then the current set is read.
    if (polling?.generation === generation) return await polling.done;
    const mine = generation;
    const done: Promise<void> = (polling?.done ?? Promise.resolve())
      .then(() => pollOnce(mine))
      .finally(() => {
        if (polling?.done === done) polling = undefined;
      });
    polling = { generation: mine, done };
    await done;
  };
  const stop = (): void => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  return {
    start(next) {
      stop();
      generation += 1;
      enabled = [...new Set(next)];
      read.clear();
      unavailable.clear();
      if (enabled.length === 0) return;
      void poll();
      timer = setInterval(() => void poll(), options.intervalMs ?? OS_POLL_MS);
      timer.unref?.();
    },
    stop,
    poll,
    status: () =>
      enabled.map((probe): OsProbeStatus => {
        const reason = unavailable.get(probe);
        if (reason !== undefined) return { probe, state: "unavailable", reason };
        return { probe, state: read.has(probe) ? "on" : "waiting" };
      }),
  };
}

const errorText = (error: unknown): string => errorMessage(error).split("\n")[0]?.slice(0, 160) ?? "";

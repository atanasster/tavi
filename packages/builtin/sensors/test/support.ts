import type { SensorSource, SensorSourceEmission } from "@tavi/contracts";
import { afterEach } from "vitest";

/** The fake servers a test started, closed after it. */
export const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** Starts `source`, keeping what it emits and each set of sensors it said went stale; abort `controller` to stop it. */
export function collect(source: SensorSource): {
  readonly emitted: SensorSourceEmission[];
  readonly down: string[][];
  readonly controller: AbortController;
  readonly running: Promise<void>;
} {
  const emitted: SensorSourceEmission[] = [];
  const down: string[][] = [];
  const controller = new AbortController();
  const running = source.start(
    { emit: (emission) => emitted.push(emission), down: (sensors) => down.push([...sensors]) },
    controller.signal,
  );
  return { emitted, down, controller, running };
}

/** A source's sleep that keeps each wait and stops the source at the first: its first connection's ending alone. */
export function stopAtFirstWait(): {
  readonly controller: AbortController;
  readonly waits: number[];
  readonly sleep: (ms: number) => Promise<void>;
} {
  const controller = new AbortController();
  const waits: number[] = [];
  return {
    controller,
    waits,
    sleep: async (ms) => {
      waits.push(ms);
      controller.abort();
    },
  };
}

/** Handlers that keep nothing. */
export const ignoring = { emit: () => {}, down: () => {} };

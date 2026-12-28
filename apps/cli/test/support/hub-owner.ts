import type { ModelPort } from "@tavi/contracts";
import { nodeScheduler, openConnection, openSocket, type Connection } from "@tavi/client/node";
import { readDiscovery, readToken } from "@tavi/runtime";
import { capture } from "@tavi/test-support";

import type { PriceReader } from "../../src/features/prices/finnhub.js";
import type { WeatherReader } from "../../src/features/weather/open-meteo.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "./serve-fixture.js";

/** A password the owner takes, for a person of a test. */
export const PASSWORD = "three small green boats";

export interface HubOwner {
  readonly sessionId: string;
  readonly runtime: ServeHandle["runtime"];
  /** The connection of a terminal on the owner's computer: the main admin's. */
  readonly terminal: Connection;
  /** Turn the hub on from the terminal, with this for the main admin's password. */
  readonly setPassword: (next: string) => Promise<void>;
  readonly stop: () => Promise<unknown>;
}

/** An owner of `directory`, whose turns `model` answers, and a terminal's connection to it; `running` stops both, in the reverse order. */
export async function hubOwner(
  directory: string,
  running: (() => unknown)[],
  model?: ModelPort,
  options?: Parameters<typeof fixtureRuntimeOptions>[1],
  prices?: PriceReader,
  weather?: WeatherReader,
): Promise<HubOwner> {
  const handle = await serve(
    fixtureRuntimeOptions(directory, options),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    capture().io,
    {
      ...(model === undefined ? {} : { modelOverride: model }),
      ...(prices === undefined ? {} : { pricesOverride: prices }),
      ...(weather === undefined ? {} : { weatherOverride: weather }),
    },
  );
  const stop = async (): Promise<unknown> => await handle.shutdown("test");
  running.push(stop);
  const found = readDiscovery(directory);
  const token = readToken(directory);
  if (found === undefined || token === undefined) throw new Error("serve did not publish discovery");
  const terminal = await openConnection(
    await openSocket(found.endpoint),
    { sessionId: found.sessionId, token },
    { scheduler: nodeScheduler },
  );
  running.push(() => terminal.close());
  const setPassword = async (next: string): Promise<void> => {
    const answer = await terminal.request("hub", { action: "on", password: next }, `set-${next}`);
    if (!answer.ok) throw new Error(answer.error?.message ?? "the password was not set");
  };
  return { sessionId: found.sessionId, runtime: handle.runtime, terminal, setPassword, stop };
}

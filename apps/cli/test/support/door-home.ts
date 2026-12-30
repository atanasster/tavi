import type { ModelPort } from "@tavi/contracts";
import { capture, freePort, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach } from "vitest";

import { createDoorSecretStore, HOUSEHOLD_ROOT_REF } from "../../src/features/credentials/store.js";
import type { HouseholdRoot } from "../../src/features/door/certificates.js";
import { runDoor, type DoorHooks } from "../../src/features/door/serve.js";
import type { PriceReader } from "../../src/features/prices/finnhub.js";
import type { WeatherReader } from "../../src/features/weather/open-meteo.js";
import { main } from "../../src/main.js";
import { hubOwner } from "./hub-owner.js";
import { dialDoor, listens, type LinkClient } from "./link-client.js";
import { addDevices } from "./named-devices.js";

export const directories = temporaryDirectories({ prefix: "tavi-door-" });
export const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** `tavi door <args>`. */
export async function door(directory: string, ...args: string[]) {
  const io = capture();
  const code = await main(["door", ...args, "--data-dir", directory], { io: io.io });
  return { code, out: io.out(), err: io.err() };
}

/** `tavi door serve`, until the test ends or calls `stop`. */
export function serving(directory: string, hooks: DoorHooks = {}) {
  let stop = (): void => undefined;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  let said = "";
  const exit = runDoor(directory, { stderr: (text) => (said += text) }, { stopped, retryMs: 50, ...hooks });
  running.push(async () => {
    stop();
    await exit;
  });
  return { exit, stop, said: () => said };
}

/** `tavi device <args>`. */
export const deviceCommand =
  (directory: string) =>
  async (...args: string[]) => {
    const io = capture();
    const code = await main(["device", ...args, "--data-dir", directory], { io: io.io });
    return { code, out: io.out(), err: io.err() };
  };

/** An owner with the device `greenhouse`, and its door open. */
export async function greenhouse(
  model?: ModelPort,
  options?: Parameters<typeof hubOwner>[3],
  hooks?: (directory: string) => DoorHooks,
  prices?: PriceReader,
  weather?: WeatherReader,
) {
  const directory = directories.create();
  await addDevices(directory, ["greenhouse"]);
  const { runtime, terminal } = await hubOwner(directory, running, model, options, prices, weather);
  const port = await freePort();
  await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
  serving(directory, hooks?.(directory));
  await waitFor(async () => await listens(port));
  return { directory, runtime, terminal, port, root: (await door(directory, "root")).out, device: deviceCommand(directory) };
}

export const rootOf = async (directory: string): Promise<string> =>
  (JSON.parse((await createDoorSecretStore(directory).getSecret(HOUSEHOLD_ROOT_REF)) ?? "{}") as HouseholdRoot).certificate;

/** A board of the greenhouse that was let in with a code, having declared `caps`. */
export async function joined(
  { port, root, device }: Awaited<ReturnType<typeof greenhouse>>,
  client: string,
  caps: readonly object[] = [],
): Promise<LinkClient> {
  const pair = /the code (\d{6})/.exec((await device("pair", "greenhouse")).out)?.[1];
  const board = await dialDoor(port, root);
  board.send({ type: "hello", link: 1, client, class: "W", board: "test", caps: caps.length, pair });
  for (const capability of caps) board.send({ type: "cap", ...capability });
  await waitFor(() => board.messages.some(({ type }) => type === "welcome"));
  return board;
}

/** Gives the door the manifest it asks `board` for. */
export async function declares(board: LinkClient, text: string): Promise<void> {
  await waitFor(() => board.messages.some(({ type }) => type === "want"));
  board.send({ type: "manifest", n: 0, text, last: true });
}

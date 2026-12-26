/**
 * What the device guides' walks share: the reader's spoken files, which the
 * simulated device hears by the words beside each WAV.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { wavOf } from "../../../apps/cli/src/features/device/audio.js";
import { createIpcClient } from "../../../packages/runtime/src/ipc/transport.js";
import { canonicalJson, DEVICE_DISCOVERY_FILE, DEVICE_TOKEN_FILE, DeviceDiscoverySchema } from "../../../packages/contracts/src/index.js";
import { MODEL } from "../../../scripts/docs/session.mjs";

/**
 * The walks' model connection marked `--local-only`: the device profile sends
 * nothing to a connection that is not local, and the walks' hosted model
 * stands in for the board's own, as a reader's server on their own network is
 * marked. Run before the owner starts with `--profile device`.
 */
export const LOCAL_STAND_IN = [
  "models",
  "add",
  MODEL.connection,
  "--base-url",
  MODEL.baseUrl,
  "--model",
  MODEL.main,
  "--credential",
  MODEL.connection,
  "--local-only",
] as const;

/** `<folder>/<name>.wav`, a second's silence, with `words` in `<name>.txt` beside it: the simulated device hears the words. */
export function said(folder: string, name: string, words: string): string {
  const wav = join(folder, `${name}.wav`);
  writeFileSync(wav, wavOf(new Int16Array(16_000)));
  writeFileSync(join(folder, `${name}.txt`), `${words}\n`);
  return wav;
}

/** A stand-in for the board of the device `id`: it says it is `manifest`, takes each setting it is sent, and measures what it is told to. */
export async function boardAt(dataDir: string, id: string, manifest: object) {
  const folder = join(dataDir, "devices", id);
  const { endpoint, sessionId, protocolVersion } = DeviceDiscoverySchema.parse(
    JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")),
  );
  const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
  const client = await createIpcClient({ endpoint, sessionId, token, speaks: protocolVersion, protocolVersion, maxAttempts: 1 });
  let sent = 0;
  const tells = async (payload: object) => {
    const answer = await client.request("device", payload as never, `board-${String((sent += 1))}`);
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  };
  client.onEvent(({ event }) => {
    const set = event as { readonly kind: string; readonly id: string; readonly value: unknown; readonly n: number };
    if (set.kind === "device.set") void tells({ action: "applied", id: set.id, value: set.value, status: "applied", n: set.n });
  });
  await tells({ action: "manifest", text: canonicalJson(manifest) });
  await tells({ action: "watch" });
  return {
    measures: async (temperatureC: number) => {
      const data = { quantity: "temperatureC", value: temperatureC };
      await tells({ action: "sensor", kind: "env.reading", eventId: `warm-${String(sent)}`, data });
    },
    leave: () => client.close(),
  };
}

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEVICE_DISCOVERY_FILE,
  DEVICE_DISPLAY_ROLE_SINCE,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  TaviError,
} from "@tavi/contracts";
import type { IpcClient } from "@tavi/runtime";

const versionsText = (oldest: number, newest: number): string =>
  oldest === newest ? String(newest) : `${String(oldest)} to ${String(newest)}`;

/**
 * Connects to the device endpoint in `directory` as a sidecar does, refusing an owner whose versions leave this tavi's
 * out. As a screen (`display`), it says so in its hello where the owner takes it (device protocol 10 and later), and
 * may then send only a screen's actions.
 */
export async function connectToDevice(directory: string, client?: "display"): Promise<IpcClient> {
  const { createIpcClient } = await import("@tavi/runtime");
  const discovery = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(directory, DEVICE_DISCOVERY_FILE), "utf8")));
  // The owner takes any version in its range: this says hello in the newest both speak, if they share one.
  const oldest = discovery.minProtocolVersion ?? discovery.protocolVersion;
  const speaks = Math.min(discovery.protocolVersion, DEVICE_PROTOCOL_VERSION);
  if (speaks < Math.max(oldest, DEVICE_PROTOCOL_MIN_VERSION))
    throw new TaviError(
      "UNAVAILABLE",
      `the owner's device endpoint takes protocol ${versionsText(oldest, discovery.protocolVersion)}; this tavi speaks ${versionsText(DEVICE_PROTOCOL_MIN_VERSION, DEVICE_PROTOCOL_VERSION)}`,
    );
  return await createIpcClient({
    endpoint: discovery.endpoint,
    sessionId: discovery.sessionId,
    token: readFileSync(join(directory, DEVICE_TOKEN_FILE), "utf8"),
    speaks,
    ...(client !== undefined && speaks >= DEVICE_DISPLAY_ROLE_SINCE ? { client } : {}),
    maxAttempts: 1,
  });
}

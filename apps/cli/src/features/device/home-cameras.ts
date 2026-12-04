import { DEVICE_MAX_FRAME_BYTES, type ListedCamera, type SensorSources, TaviError, type ToolResultLabel } from "@tavi/contracts";

import { homeAssistantSnapshotReader } from "../sensor/sources.js";
import type { CameraFrame } from "./camera.js";

/**
 * A snapshot of one of the home's own cameras the person listed (`camera.listed`), through the Home Assistant
 * connection `sensor.sources` holds and its token. `@tavi/plugin-sensors` is loaded, through the sensor sources' module, only when a look asks for one.
 * The picture is an outside system's: its result is labelled untrusted, as Home Assistant's readings are.
 */
export async function homeCameraSnapshot(
  sources: SensorSources,
  readSecret: (reference: string) => Promise<string | null>,
  camera: ListedCamera,
  width: number,
  fetch?: typeof globalThis.fetch,
): Promise<{ readonly frame: CameraFrame; readonly label: ToolResultLabel }> {
  const connection = sources["home-assistant"];
  if (connection === undefined)
    throw new TaviError("UNAVAILABLE", "Home Assistant is not connected: add it with tavi sensor source add home-assistant");
  const token = await readSecret(connection.tokenRef);
  if (token === null || token === "")
    throw new TaviError(
      "UNAVAILABLE",
      `Home Assistant's access token is not stored: tavi credentials set ${connection.tokenRef} --file <path>`,
    );
  const { fetchHomeAssistantSnapshot, SnapshotRefused } = await homeAssistantSnapshotReader();
  try {
    const frame = await fetchHomeAssistantSnapshot({
      url: connection.url,
      entity: camera.entity,
      width,
      token,
      maxBytes: DEVICE_MAX_FRAME_BYTES,
      ...(fetch === undefined ? {} : { fetch }),
    });
    return { frame, label: { untrusted: true, source: "plugin", host: new URL(connection.url).hostname } };
  } catch (error) {
    if (error instanceof SnapshotRefused) throw new TaviError("UNAVAILABLE", `the ${camera.name} camera gave no picture: ${error.message}`);
    throw error;
  }
}

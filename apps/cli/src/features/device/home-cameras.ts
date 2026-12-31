import { DEVICE_MAX_FRAME_BYTES, type ListedCamera, keyedError, TaviError, type ToolResultLabel } from "@tavi/contracts";

import { loadSystemsAddOn } from "../things/systems.js";
import type { CameraFrame } from "./camera.js";

/**
 * A snapshot of one of the home's own cameras the person listed (`camera.listed`), through the Home Assistant
 * that the home's things come by, at `url`. `@tavi/plugin-sensors` is loaded only when a look asks for one.
 * The picture is an outside system's: its result is labelled untrusted, as Home Assistant's readings are.
 */
export async function homeCameraSnapshot(
  url: string | undefined,
  tokenOf: (url: string) => Promise<string | undefined>,
  camera: ListedCamera,
  width: number,
  fetch?: typeof globalThis.fetch,
): Promise<{ readonly frame: CameraFrame; readonly label: ToolResultLabel }> {
  if (url === undefined) throw keyedError("UNAVAILABLE", "error.home.notConnected");
  const token = await tokenOf(url);
  if (token === undefined) throw keyedError("UNAVAILABLE", "error.home.signedOut");
  const { fetchHomeAssistantSnapshot, SnapshotRefused } = await loadSystemsAddOn();
  try {
    const frame = await fetchHomeAssistantSnapshot({
      url,
      entity: camera.entity,
      width,
      token,
      maxBytes: DEVICE_MAX_FRAME_BYTES,
      ...(fetch === undefined ? {} : { fetch }),
    });
    return { frame, label: { untrusted: true, source: "plugin", host: new URL(url).hostname } };
  } catch (error) {
    if (error instanceof SnapshotRefused) throw new TaviError("UNAVAILABLE", `the ${camera.name} camera gave no picture: ${error.message}`);
    throw error;
  }
}

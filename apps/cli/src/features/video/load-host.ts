import { keyedError } from "@tavi/contracts";

import { VIDEO_ENGINE_PLUGIN_ID } from "../plugins/catalog.js";
import { optionalImport } from "../../shared/optional-import.js";

/**
 * The video host (`host.ts`), loaded only when it is asked for: `@tavi/plugin-video`, which it imports, is the
 * `video` pack's, and an install may leave it out.
 */

/** The video host's module; undefined when `@tavi/plugin-video` is not installed. */
export async function loadVideoHost(): Promise<typeof import("./host.js") | undefined> {
  return await optionalImport<typeof import("./host.js")>("./host.js", "@tavi/plugin-video", () => import("./host.js"));
}

/** The video host's module, or the error that says `tavi.video` is not installed and how to install it. */
export async function requireVideoHost(): Promise<typeof import("./host.js")> {
  const host = await loadVideoHost();
  if (host === undefined) throw keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: VIDEO_ENGINE_PLUGIN_ID });
  return host;
}

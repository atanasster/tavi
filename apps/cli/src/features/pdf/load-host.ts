import { keyedError, type TaviError } from "@tavi/contracts";

import { PDF_ENGINE_PLUGIN_ID } from "../plugins/catalog.js";
import { optionalImport } from "../../shared/optional-import.js";

/**
 * The PDF host (`host.ts`), loaded only when it is asked for: `@tavi/plugin-pdf`, which it imports, is the `pdf`
 * pack's, and an install may leave it out.
 */

/** The PDF host's module; undefined when `@tavi/plugin-pdf` is not installed. */
export async function loadPdfHost(): Promise<typeof import("./host.js") | undefined> {
  return await optionalImport<typeof import("./host.js")>("./host.js", "@tavi/plugin-pdf", () => import("./host.js"));
}

/** The error that says `tavi.pdf` is not installed and how to install it. */
export function pdfNotInstalled(): TaviError {
  return keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: PDF_ENGINE_PLUGIN_ID });
}

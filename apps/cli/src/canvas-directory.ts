import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMissingPackage, type Resolver } from "./shared/optional-import.js";

/** The canvas's package, the `web-ui` pack's: its build is the `dist/` beside its manifest. */
const CANVAS_PACKAGE = "@tavi/canvas";
const CANVAS_MANIFEST = `${CANVAS_PACKAGE}/package.json`;

const nativeResolve: Resolver = (specifier) => import.meta.resolve(specifier);

/** The CLI's own copy, beside its `dist/` (from `src/` and from `dist/` alike): read for one release more. */
const BUNDLED_COPY = fileURLToPath(new URL("../ui-dist", import.meta.url));

/**
 * Where the built canvas is: `@tavi/canvas`'s `dist/`, the package resolved from here (installed beside the CLI, or
 * the workspace's in a checkout); else the copy `apps/cli/ui-dist` the CLI still ships; else `undefined`, the
 * `web-ui` pack not installed. Read by `tavi ui`, which serves it, and by the owner, which hashes the UI built-ins it
 * carries (`plugins/<id>/`). A failure to resolve other than the package's absence is thrown. A test passes its own
 * resolver and copy.
 */
export function builtCanvasDirectory(resolve: Resolver = nativeResolve, bundledCopy: string = BUNDLED_COPY): string | undefined {
  let packaged: string | undefined;
  try {
    packaged = join(dirname(fileURLToPath(resolve(CANVAS_MANIFEST))), "dist");
  } catch (error) {
    // Not installed: the copy is looked for instead. Anything else (a broken install) is the owner's to see.
    if (!isMissingPackage(error, CANVAS_PACKAGE)) throw error;
    packaged = undefined;
  }
  if (packaged !== undefined && existsSync(packaged)) return packaged;
  return existsSync(bundledCopy) ? bundledCopy : undefined;
}

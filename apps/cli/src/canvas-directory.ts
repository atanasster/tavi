import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMissingPackage, type Resolver } from "./shared/optional-import.js";

/** The canvas's package, the `web-ui` pack's: its build is the `dist/` beside its manifest. */
const CANVAS_PACKAGE = "@tavi/canvas";
const CANVAS_MANIFEST = `${CANVAS_PACKAGE}/package.json`;

const nativeResolve: Resolver = (specifier) => import.meta.resolve(specifier);

/**
 * Where the built canvas is: `@tavi/canvas`'s `dist/`, the package resolved from here (installed beside the CLI, or
 * the workspace's in a checkout); `undefined` when it is not installed or not built, the `web-ui` pack absent. Read by
 * `tavi ui`, which serves it, and by the owner, which hashes the UI built-ins it carries (`plugins/<id>/`). A failure
 * to resolve other than the package's absence is thrown. A test passes its own resolver.
 */
export function builtCanvasDirectory(resolve: Resolver = nativeResolve): string | undefined {
  let packaged: string;
  try {
    packaged = join(dirname(fileURLToPath(resolve(CANVAS_MANIFEST))), "dist");
  } catch (error) {
    // Not installed is the ordinary case on a core-only install. Anything else (a broken install) is the owner's to see.
    if (isMissingPackage(error, CANVAS_PACKAGE)) return undefined;
    throw error;
  }
  return existsSync(packaged) ? packaged : undefined;
}

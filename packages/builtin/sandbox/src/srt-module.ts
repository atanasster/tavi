import { createRequire } from "node:module";

import type * as SandboxRuntime from "@anthropic-ai/sandbox-runtime";

let loaded: typeof SandboxRuntime | undefined;

/**
 * `@anthropic-ai/sandbox-runtime`, loaded at its first use rather than when
 * this package is imported: it brings its own zod 3 and costs the owner about
 * 9 MB of heap and a tenth of a second, which an owner that never runs a
 * sandboxed command (a small device's) should not pay at start.
 */
export function sandboxRuntime(): typeof SandboxRuntime {
  loaded ??= createRequire(import.meta.url)("@anthropic-ai/sandbox-runtime") as typeof SandboxRuntime;
  return loaded;
}

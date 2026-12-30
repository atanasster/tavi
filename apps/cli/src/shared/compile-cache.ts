import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { localAppData } from "./data-directory.js";

/**
 * Where Node keeps the CLI's compile cache (`module.enableCompileCache`): the bundle and the packages it loads are
 * compiled once and read back at the next start, which a small board's cold start feels most. A per-user cache
 * folder that survives a reboot (`/tmp`, Node's own default, often does not): `$XDG_CACHE_HOME/tavi/compile` when
 * that is absolute, else `~/Library/Caches/tavi/compile` on macOS, `%LOCALAPPDATA%\tavi-cache\compile` on Windows (beside the
 * data directory `%LOCALAPPDATA%\tavi`, not in it: Node makes the cache's missing parents)
 * and `~/.cache/tavi/compile` elsewhere. Never the data directory: a command that only prints its help must not
 * make one. `NODE_COMPILE_CACHE` names another folder, and `NODE_DISABLE_COMPILE_CACHE=1` turns it off, as Node
 * reads them.
 */
export function compileCacheDirectory(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const named = env["NODE_COMPILE_CACHE"];
  if (named !== undefined && named !== "") return named;
  const xdg = env["XDG_CACHE_HOME"];
  if (xdg !== undefined && isAbsolute(xdg)) return join(xdg, "tavi", "compile");
  if (platform === "darwin") return join(home, "Library", "Caches", "tavi", "compile");
  if (platform === "win32") return join(localAppData(env, home), "tavi-cache", "compile");
  return join(home, ".cache", "tavi", "compile");
}

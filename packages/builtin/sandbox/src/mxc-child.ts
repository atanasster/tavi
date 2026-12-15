import { readFileSync } from "node:fs";

import { SandboxManager, type SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { errorMessage } from "@tavi/contracts/util";

import { filterMxcCallerEnv, findFreeProxyPortRange, joinWindowsArgv, loadTaviMxcSdk, relayMxcProcess, wrapMxcSdk } from "./mxc.js";

/**
 * Unconfined per-child MXC BaseContainer runner for Windows `ConfinementPort`.
 *
 * Each confined long-lived child (MCP stdio server, PDF parser, video child,
 * plugin worker) runs its own `mxc-child` process so `SandboxManager` (a
 * process-wide singleton in `@anthropic-ai/sandbox-runtime`) never contends
 * across concurrent children. It initializes `SandboxManager` with
 * `windows.backend = "mxc"`, spawns the child inside BaseContainer with
 * `SandboxManager.spawnSandboxed()`, relays stdin/stdout/stderr, and resets
 * the manager on exit.
 */

export interface MxcChildSpec {
  readonly config: SandboxRuntimeConfig;
  readonly readonlyFiles: readonly string[];
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

async function main(): Promise<void> {
  const specPath = process.argv[2];
  if (specPath === undefined) {
    process.stderr.write("mxc-child: missing spec path\n");
    process.exit(2);
  }
  const spec = JSON.parse(readFileSync(specPath, "utf8")) as MxcChildSpec;
  const sdk = wrapMxcSdk(await loadTaviMxcSdk(), spec.readonlyFiles, { filterMissing: true });
  const proxyPortRange = await findFreeProxyPortRange();
  const config: SandboxRuntimeConfig = {
    ...spec.config,
    windows: { ...(spec.config.windows ?? {}), backend: "mxc", proxyPortRange },
  };
  await SandboxManager.initialize(config, undefined, false, { windowsMxcSdk: sdk });
  const command = joinWindowsArgv(spec.argv);
  if (SandboxManager.spawnSandboxed === undefined) throw new Error("SandboxManager.spawnSandboxed is unavailable");
  const child = await SandboxManager.spawnSandboxed(command, {
    cwd: spec.cwd ?? process.cwd(),
    env: filterMxcCallerEnv(spec.env),
    commandId: `mxc-child-${String(process.pid)}`,
  });

  const stop = (): void => {
    try {
      child.kill();
    } catch {
      // Already exited.
    }
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);

  const exitCode = await relayMxcProcess(child);
  SandboxManager.cleanupAfterCommand();
  await SandboxManager.reset();
  process.exit(exitCode);
}

main().catch(async (error: unknown) => {
  process.stderr.write(`mxc-child failed: ${errorMessage(error)}\n`);
  try {
    await SandboxManager.reset();
  } catch {
    // Ignore reset failure on startup error.
  }
  process.exit(1);
});

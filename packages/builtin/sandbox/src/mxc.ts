import { existsSync, mkdirSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { finished } from "node:stream/promises";

import type { MxcProbeOutput, MxcProcessHandle, MxcRequest, MxcSdk } from "@anthropic-ai/sandbox-runtime";
import { currentSessionId } from "@tavi/node-kit";

export type { MxcProbeOutput, MxcProcessHandle, MxcRequest, MxcSdk };

export interface MxcTelemetryStatus {
  readonly state?: string;
  readonly effectiveState?: string;
}

export interface ExtendedMxcSdk extends MxcSdk {
  readonly getTelemetryConsentStatus?: () => Promise<MxcTelemetryStatus> | MxcTelemetryStatus;
}

/**
 * Environment variable names managed by `@anthropic-ai/sandbox-runtime` and
 * MXC BaseContainer itself. Keeping them out of caller overrides avoids
 * clobbering the container's proxy variables, per-command scratch folders, or
 * `GIT_CONFIG_COUNT` safe.directory entries.
 */
const MXC_MANAGED_ENV = new Set([
  "PATH",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "GIT_CONFIG_COUNT",
]);

function isMxcManagedEnv(name: string): boolean {
  const upper = name.toUpperCase();
  return MXC_MANAGED_ENV.has(upper) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(upper);
}

/**
 * Filter caller-supplied environment variables for an MXC child and always
 * append `'core.hookspath=NUL'` to `GIT_CONFIG_PARAMETERS` (matched
 * case-insensitively) so Git's last-wins parsing disables hooks alongside
 * `.git/hooks` being denied.
 */
export function filterMxcCallerEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  let gitConfigParams = "";
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === "GIT_CONFIG_PARAMETERS") {
      gitConfigParams = value;
      continue;
    }
    if (!isMxcManagedEnv(key)) out[key] = value;
  }
  const hookSetting = "'core.hookspath=NUL'";
  out["GIT_CONFIG_PARAMETERS"] = gitConfigParams.trim() === "" ? hookSetting : `${gitConfigParams} ${hookSetting}`;
  return out;
}

/**
 * MSVCRT / CreateProcess command-line quoting for passing an `argv` array to
 * MXC's verbatim `command` string.
 */
export function joinWindowsArgv(argv: readonly string[]): string {
  return argv
    .map((arg) => {
      if (arg.length > 0 && !/[\s"]/u.test(arg)) return arg;
      let out = '"';
      let backslashes = 0;
      for (const ch of arg) {
        if (ch === "\\") {
          backslashes += 1;
        } else if (ch === '"') {
          out += "\\".repeat(backslashes * 2 + 1) + '"';
          backslashes = 0;
        } else {
          if (backslashes > 0) {
            out += "\\".repeat(backslashes);
            backslashes = 0;
          }
          out += ch;
        }
      }
      if (backslashes > 0) out += "\\".repeat(backslashes * 2);
      out += '"';
      return out;
    })
    .join(" ");
}

/**
 * Collect existing read-only protected files inside writable roots (such as
 * `.git/config`) that must stay readable for Git to work while remaining
 * unwritable inside a BaseContainer.
 */
export function collectWindowsReadonlyFiles(writableRoots: readonly string[]): string[] {
  const out = new Set<string>();
  for (const root of writableRoots) {
    const gitConfig = join(root, ".git", "config");
    if (existsSync(gitConfig)) out.add(gitConfig);
  }
  return [...out];
}

/**
 * Collect `.git/hooks` directories inside writable roots to deny-write (which
 * MXC maps to `deniedPaths`).
 */
export function collectWindowsGitHooks(writableRoots: readonly string[]): string[] {
  const out = new Set<string>();
  for (const root of writableRoots) {
    const gitDir = join(root, ".git");
    if (existsSync(gitDir)) out.add(join(gitDir, "hooks"));
  }
  return [...out];
}

function isUnderRoot(candidate: string, roots: readonly string[]): boolean {
  const norm = (value: string): string => value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const target = norm(candidate);
  return roots.some((root) => {
    const base = norm(root);
    return target === base || target.startsWith(`${base}/`);
  });
}

/**
 * Add `readonlyFiles` into an MXC request's `filesystem.readonlyPaths` and
 * ensure `LOCALAPPDATA` is present (required by `@microsoft/mxc-sdk` 1.2.0
 * when `inheritDefaultEnvironment` is false) without mutating `request`.
 *
 * When `filterMissing` is true, nonexistent `readonlyPaths`/`readwritePaths`
 * and nonexistent `deniedPaths` outside writable roots are dropped because
 * Windows `CreateProcessSecurityEnvironment` rejects absent paths with
 * `0x80070003`. Nonexistent `deniedPaths` *inside* a `readwritePaths` root
 * (such as a repo's missing `.git/hooks`) are materialized before spawning
 * rather than silently dropped, so the child cannot create them.
 */
export function augmentMxcRequest(
  request: MxcRequest,
  readonlyFiles: readonly string[],
  options: { readonly filterMissing?: boolean } = {},
): MxcRequest {
  const needsLocalAppData = request.environment["LOCALAPPDATA"] === undefined && request.environment["LocalAppData"] === undefined;
  const keep = (paths: readonly string[]): string[] =>
    options.filterMissing === true ? paths.filter((entry) => existsSync(entry)) : [...paths];
  const mergedReadonly = keep(
    readonlyFiles.length === 0 ? request.filesystem.readonlyPaths : [...new Set([...request.filesystem.readonlyPaths, ...readonlyFiles])],
  );
  const readwritePaths = keep(request.filesystem.readwritePaths);
  const deniedPaths =
    options.filterMissing === true
      ? request.filesystem.deniedPaths.filter((entry) => {
          if (existsSync(entry)) return true;
          if (!isUnderRoot(entry, readwritePaths)) return false;
          // Materialize missing deny target inside a writable root (e.g. `.git/hooks`) so BaseContainer enforces the deny.
          if (existsSync(dirname(entry))) {
            mkdirSync(entry, { recursive: true });
            return true;
          }
          return false;
        })
      : [...request.filesystem.deniedPaths];
  return {
    ...request,
    ...(needsLocalAppData
      ? {
          environment: {
            ...request.environment,
            LOCALAPPDATA: request.environment["TEMP"] ?? request.workingDirectory,
          },
        }
      : {}),
    filesystem: {
      readwritePaths,
      readonlyPaths: mergedReadonly,
      deniedPaths,
    },
  };
}

export interface MxcRelayProcess {
  readonly stdin: NodeJS.WritableStream | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  wait(): Promise<{ readonly exitCode: number; readonly timedOut: boolean }>;
  kill(): void;
  dispose(): void;
}

/**
 * Relay `process.stdin`/`stdout`/`stderr` to an MXC BaseContainer child safely:
 * absorbs `EPIPE` on `stdin`, drains `stdout`/`stderr` before returning, and
 * always disposes the native handle in `finally`.
 */
export async function relayMxcProcess(child: MxcRelayProcess, options: { readonly hasStdin?: boolean } = {}): Promise<number> {
  const drainTasks: Promise<unknown>[] = [];
  const pipeStdin = options.hasStdin !== false && !process.stdin.readableEnded;
  const endChildStdin = (): void => {
    try {
      child.stdin?.end();
    } catch {
      // Ignore already-closed pipe.
    }
  };
  if (child.stdin !== null) {
    child.stdin.on("error", () => {});
    if (pipeStdin) {
      process.stdin.pipe(child.stdin);
      process.stdin.once("end", endChildStdin);
    } else {
      endChildStdin();
    }
  }
  if (child.stdout !== null) {
    child.stdout.pipe(process.stdout, { end: false });
    drainTasks.push(finished(child.stdout).catch(() => {}));
  }
  if (child.stderr !== null) {
    child.stderr.pipe(process.stderr, { end: false });
    drainTasks.push(finished(child.stderr).catch(() => {}));
  }
  try {
    const { exitCode } = await child.wait();
    if (drainTasks.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all(drainTasks),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 500);
            timer.unref();
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
    return exitCode;
  } finally {
    if (child.stdin !== null && pipeStdin) {
      process.stdin.off("end", endChildStdin);
      process.stdin.unpipe(child.stdin);
      process.stdin.pause();
    }
    child.dispose();
  }
}

/**
 * Wrap an MXC SDK so both `probe()` and `spawn()` add `readonlyFiles` (for
 * example `.git/config`) to `request.filesystem.readonlyPaths`. Both entry
 * points apply the same transformation so `probe()` always judges the exact
 * request that `spawn()` executes.
 */
export function wrapMxcSdk(
  sdk: ExtendedMxcSdk,
  readonlyFiles: readonly string[],
  options: { readonly filterMissing?: boolean } = {},
): ExtendedMxcSdk {
  const files = [...new Set(readonlyFiles)];
  return {
    probe(request: MxcRequest): MxcProbeOutput {
      return sdk.probe(augmentMxcRequest(request, files, options));
    },
    spawn(request: MxcRequest): Promise<MxcProcessHandle> {
      return sdk.spawn(augmentMxcRequest(request, files, options));
    },
    ...(sdk.getTelemetryConsentStatus === undefined ? {} : { getTelemetryConsentStatus: () => sdk.getTelemetryConsentStatus?.() ?? {} }),
  };
}

/**
 * Dynamically load `@microsoft/mxc-sdk/v1` via Tavi's Windows-only wrapper
 * package (`@tavi/sandbox-windows`), falling back to a direct import if
 * present. Never called off `win32`.
 */
export async function loadTaviMxcSdk(): Promise<ExtendedMxcSdk> {
  if (process.platform !== "win32") {
    throw new Error("MXC BaseContainer is only available on Windows");
  }
  let mod: unknown;
  try {
    const wrapperName = "@tavi/sandbox-windows";
    const wrapper = (await import(wrapperName)) as { loadWindowsMxcSdk?: () => Promise<unknown> };
    if (typeof wrapper.loadWindowsMxcSdk === "function") {
      mod = await wrapper.loadWindowsMxcSdk();
    }
  } catch {
    // Fall through to direct import if @tavi/sandbox-windows is not installed.
  }
  if (mod === undefined) {
    const directName = "@microsoft/mxc-sdk/v1";
    mod = await import(directName);
  }
  const sdk = mod as Partial<ExtendedMxcSdk> | undefined;
  if (typeof sdk?.probe !== "function" || typeof sdk?.spawn !== "function") {
    throw new Error("@microsoft/mxc-sdk/v1 did not export probe() and spawn()");
  }
  return sdk as ExtendedMxcSdk;
}

/**
 * Find a free `[port, port]` or `[low, high]` loopback port pair on `127.0.0.1`
 * for `@anthropic-ai/sandbox-runtime`'s proxy listeners under MXC BaseContainer.
 * Unlike `srt-win` (which locks to a machine-wide WFP range), MXC authorizes
 * the exact proxy port per container, so picking free ephemeral ports avoids
 * Windows Hyper-V/WSL excluded ranges that often overlap `60080-60089`.
 */
export async function findFreeProxyPortRange(): Promise<[number, number]> {
  const probePort = async (): Promise<number> =>
    await new Promise<number>((resolvePort, rejectPort) => {
      const srv = net.createServer();
      srv.once("error", rejectPort);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const port = typeof addr === "object" && addr !== null ? addr.port : 0;
        srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
      });
    });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const first = await probePort();
    const second = await probePort();
    const lo = Math.min(first, second);
    const hi = Math.max(first, second);
    if (lo >= 1024 && hi - lo <= 64) return [lo, Math.min(65535, Math.max(hi, lo + 4))];
  }
  const base = await probePort();
  return [base, Math.min(65535, base + 8)];
}

export interface WindowsMxcHostProbe {
  readonly available: boolean;
  readonly tier?: string;
  readonly sessionId?: number;
  readonly telemetryState?: string;
  readonly cause?: string;
  readonly fix?: string;
}

export const SESSION_ZERO_CAUSE = "Windows session 0 (Windows service or OpenSSH session) cannot start BaseContainer processes";
export const SESSION_ZERO_FIX =
  "run Tavi from an interactive desktop terminal or the per-user logon task (`tavi service unit --kind task`), or use WSL2 on headless SSH servers";

/**
 * Probe whether this Windows host can run MXC BaseContainer right now.
 * Checks Session 0 first, then asks `@microsoft/mxc-sdk` for the BaseContainer
 * tier and required capabilities (never trusting build numbers alone).
 */
export async function probeWindowsMxcHost(
  options: { readonly sdk?: ExtendedMxcSdk; readonly sessionId?: number; readonly cwd?: string } = {},
): Promise<WindowsMxcHostProbe> {
  const sessionId = options.sessionId ?? currentSessionId();
  if (sessionId === 0) {
    return {
      available: false,
      sessionId,
      cause: SESSION_ZERO_CAUSE,
      fix: SESSION_ZERO_FIX,
    };
  }
  let sdk: ExtendedMxcSdk;
  try {
    sdk = options.sdk ?? (await loadTaviMxcSdk());
  } catch (error) {
    return {
      available: false,
      ...(sessionId === undefined ? {} : { sessionId }),
      cause: `@microsoft/mxc-sdk is not installed (${error instanceof Error ? error.message : String(error)})`,
      fix: "reinstall Tavi with the sandbox-windows pack, or run Tavi inside WSL2",
    };
  }
  const cwd = options.cwd ?? process.cwd();
  const probeRequest: MxcRequest = {
    command: `"${process.execPath}" -v`,
    workingDirectory: cwd,
    environment: { PATH: process.env["PATH"] ?? "", SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows" },
    inheritDefaultEnvironment: false,
    filesystem: { readwritePaths: [cwd], readonlyPaths: ["C:\\"], deniedPaths: [] },
    network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "allow" } },
    ui: { disable: false, clipboard: "none", allowInputInjection: false },
  };
  let result: MxcProbeOutput;
  try {
    result = sdk.probe(probeRequest);
  } catch (error) {
    return {
      available: false,
      ...(sessionId === undefined ? {} : { sessionId }),
      cause: `MXC probe failed: ${error instanceof Error ? error.message : String(error)}`,
      fix: "update to Windows 11 24H2 (build 26100.9278+) / 25H2 (26200.9278+) / 26H2 (26300.9550+), or run Tavi inside WSL2",
    };
  }
  let telemetryState: string | undefined;
  try {
    const status = await sdk.getTelemetryConsentStatus?.();
    telemetryState = status?.effectiveState ?? status?.state;
  } catch {
    // Telemetry query is informational; never fails the probe.
  }
  const caps = result.probes;
  const supported =
    result.tier === "base-container" &&
    caps.baseContainerSupportsDenyPaths &&
    caps.baseContainerSupportsIngressHostLoopbackAllow &&
    caps.baseContainerSupportsIdentitylessLoopbackProxy &&
    caps.uiCapabilities.canBlockClipboardRead &&
    caps.uiCapabilities.canBlockClipboardWrite &&
    caps.uiCapabilities.canBlockInputInjection;
  if (!supported) {
    return {
      available: false,
      ...(result.tier === undefined ? {} : { tier: result.tier }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(telemetryState === undefined ? {} : { telemetryState }),
      cause: result.error ?? `this Windows build does not support the MXC BaseContainer tier (reported tier: ${result.tier ?? "none"})`,
      fix: "update to Windows 11 24H2 (build 26100.9278+) / 25H2 (26200.9278+) / 26H2 (26300.9550+), or run Tavi inside WSL2 (Windows Server has no BaseContainer tier)",
    };
  }
  return {
    available: true,
    tier: "base-container",
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(telemetryState === undefined ? {} : { telemetryState }),
  };
}

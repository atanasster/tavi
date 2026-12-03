import { execFile } from "node:child_process";

import { errorMessage } from "@tavi/contracts/util";

/**
 * A device owner's unit (`Type=notify`, `NotifyAccess=all`, `WatchdogSec=30`) learns from the owner itself that it
 * is ready, and that it still runs: `READY=1` once it serves, then `WATCHDOG=1` at half the unit's watchdog interval,
 * so an owner whose event loop is stuck is restarted. Node has no datagram socket of the Unix family, so each message
 * goes through `systemd-notify`, which waits until systemd has read it. Outside such a unit (`NOTIFY_SOCKET` unset)
 * nothing is sent.
 */
export interface SystemdNotifyDependencies {
  readonly env: NodeJS.ProcessEnv;
  /** Sends one message (`systemd-notify <args>` on `socket`); its failure is reported, never thrown. */
  readonly notify?: (args: readonly string[], socket: string) => Promise<void>;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
}

/** The longest a watchdog interval is taken as: an hour, so a mistyped one never stops the pings. */
const MAX_WATCHDOG_MS = 60 * 60 * 1000;

/** Half the watchdog interval systemd gave the owner (`WATCHDOG_USEC`), in milliseconds; undefined without one. */
export function watchdogPingMs(env: NodeJS.ProcessEnv): number | undefined {
  const usec = Number(env["WATCHDOG_USEC"]);
  if (!Number.isSafeInteger(usec) || usec <= 0) return undefined;
  const pid = env["WATCHDOG_PID"];
  // The interval is the main process's: a child that inherited it pings for no one.
  if (pid !== undefined && pid !== String(process.pid)) return undefined;
  return Math.max(1_000, Math.min(MAX_WATCHDOG_MS, Math.floor(usec / 2_000)));
}

const systemdNotify = (args: readonly string[], socket: string): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile("systemd-notify", [...args], { timeout: 5_000, env: { ...process.env, NOTIFY_SOCKET: socket } }, (error) =>
      error === null ? resolve() : reject(error),
    );
  });

/**
 * Tells systemd the owner is ready and, under a watchdog, pings it until `signal` ends. No-op outside a notify unit.
 * The unit's variables are taken out of `env`: under `NotifyAccess=all` a child the owner starts (a sandbox, an MCP
 * server) that inherited them could speak for the owner's unit.
 */
export function startSystemdNotify(deps: SystemdNotifyDependencies, signal: AbortSignal): void {
  const socket = deps.env["NOTIFY_SOCKET"];
  if (socket === undefined || socket === "") return;
  const pingMs = watchdogPingMs(deps.env);
  for (const name of ["NOTIFY_SOCKET", "WATCHDOG_USEC", "WATCHDOG_PID"]) delete deps.env[name];
  const notify = deps.notify ?? systemdNotify;
  const send = (args: readonly string[]): void => {
    notify(args, socket).catch((error: unknown) => {
      deps.onDiagnostic?.("systemd-notify failed", { args: args.join(" "), error: errorMessage(error) });
    });
  };
  send(["--ready", `MAINPID=${String(process.pid)}`]);
  const timer = pingMs === undefined ? undefined : setInterval(() => send(["WATCHDOG=1"]), pingMs);
  timer?.unref();
  signal.addEventListener(
    "abort",
    () => {
      clearInterval(timer);
      send(["--stopping"]);
    },
    { once: true },
  );
}

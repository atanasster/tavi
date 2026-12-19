import { currentSessionId } from "@tavi/node-kit";

/**
 * Whether this process runs under a Windows network logon, which the owner's
 * named pipe refuses: its access list denies `NT AUTHORITY\NETWORK`
 * (`(D;;GA;;;NU)`), a SID every OpenSSH logon carries. A `tavi serve` started
 * over SSH binds and publishes its pipe, then no client in that session can
 * open it (`EPERM`), and the owner dies with the SSH session (its job object).
 */

/** What the answer is read from; tests give their own. */
export interface WindowsLogonFacts {
  readonly platform: NodeJS.Platform;
  /** The Windows session id: `0` for services and OpenSSH sessions. */
  readonly sessionId?: number | undefined;
  /** OpenSSH for Windows sets `SSH_CONNECTION` and `SSH_CLIENT` in the session it starts. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

export function windowsLogonFacts(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): WindowsLogonFacts {
  let sessionId: number | undefined;
  try {
    sessionId = currentSessionId(platform);
  } catch {
    // Windows would not say: the environment alone decides.
  }
  return { platform, sessionId, env };
}

/** `ssh` for an OpenSSH logon, `session0` for a service or another Session 0 logon, else undefined (or off Windows). */
export function networkLogonOf(facts: WindowsLogonFacts): "ssh" | "session0" | undefined {
  if (facts.platform !== "win32") return undefined;
  const set = (name: string): boolean => (facts.env[name] ?? "").trim() !== "";
  if (set("SSH_CONNECTION") || set("SSH_CLIENT")) return "ssh";
  return facts.sessionId === 0 ? "session0" : undefined;
}

const WHERE_INSTEAD =
  "Start tavi serve from an interactive desktop terminal or at logon (`tavi service unit --kind task`), or run Tavi in WSL2 on a headless SSH server.";

function logonName(kind: "ssh" | "session0"): string {
  return kind === "ssh" ? "an OpenSSH logon" : "Windows session 0 (a service or OpenSSH logon)";
}

/** What `tavi serve` says at start under a network logon, or undefined when its pipe is reachable from here. */
export function servePipeWarning(facts: WindowsLogonFacts): string | undefined {
  const kind = networkLogonOf(facts);
  if (kind === undefined) return undefined;
  return (
    `This is ${logonName(kind)}: the owner's pipe denies network logons (NT AUTHORITY\\NETWORK), so tavi commands started in this session cannot connect to it (EPERM), ` +
    `and the owner stops when the session ends. ${WHERE_INSTEAD}`
  );
}

/** Whether `error` is Windows refusing the pipe: a connect's `EPERM`/`EACCES`, or its access check's `ERROR_ACCESS_DENIED` (5). */
export function pipeAccessDenied(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current !== undefined && current !== null && depth < 4; depth += 1) {
    const { code, winCode, cause } = current as { code?: unknown; winCode?: unknown; cause?: unknown };
    if (code === "EPERM" || code === "EACCES" || winCode === 5) return true;
    current = cause;
  }
  return false;
}

/**
 * Whether `error` is the pipe's ownership check failing in Windows itself (a `winCode` under it), not for a pipe that
 * is gone or busy (those carry `ENOENT`/`EBUSY`). Under a network logon, which the pipe denies, that check fails with
 * whatever code the denial takes there, so `tavi doctor` over SSH is told why, as `tavi run` is (SER8 INST-3).
 */
export function pipeCheckFailed(error: unknown): boolean {
  if ((error as { code?: unknown } | null)?.code !== undefined) return false;
  for (let current: unknown = error, depth = 0; current !== undefined && current !== null && depth < 4; depth += 1) {
    const { winCode, cause } = current as { winCode?: unknown; cause?: unknown };
    if (typeof winCode === "number") return true;
    current = cause;
  }
  return false;
}

/**
 * The likely cause when a client is refused the owner's pipe, for the
 * refusal's message: a network logon by name when this is one, else the
 * pipe's rule (only this account's local logons).
 */
export function pipeRefusalCause(facts: WindowsLogonFacts): string {
  const kind = networkLogonOf(facts);
  if (kind !== undefined)
    return `Windows refused the owner's pipe: this command runs under ${logonName(kind)}, and the pipe denies network logons (NT AUTHORITY\\NETWORK). Run it from an interactive desktop terminal, or run Tavi in WSL2 on a headless SSH server.`;
  return "Windows refused the owner's pipe: it admits only this account's local logons, so a command run over SSH, as another account or as a service cannot connect. Run it from this account's desktop session.";
}

import { join } from "node:path";

import { TaviError } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { ownerUnansweredMessage } from "../../src/cli/owner-connection.js";
import { networkLogonOf, pipeAccessDenied, pipeRefusalCause, servePipeWarning } from "../../src/cli/windows-logon.js";
import { sandboxRefusal, scratchFilesHint } from "../../src/features/sandbox/sandbox-run.js";
import { socketPathsTooLong } from "../../src/server/serve.js";

/**
 * Windows over SSH (INST-3): the owner's pipe denies network logons, so a
 * `tavi serve` started over OpenSSH serves nobody in that session. Serve says
 * so at start, and a refused client names the likely cause rather than an
 * unhealthy owner. Read from injected facts: CI has no Session 0 to log on to.
 */

const PIPE = "\\\\.\\pipe\\tavi-4a7b";
const ssh = { platform: "win32" as const, sessionId: 0, env: { SSH_CONNECTION: "10.0.0.2 51022 10.0.0.5 22" } };
const service = { platform: "win32" as const, sessionId: 0, env: {} };
const desktop = { platform: "win32" as const, sessionId: 1, env: {} };
const eperm = Object.assign(new Error(`connect EPERM ${PIPE}`), { code: "EPERM" });

describe("a Windows network logon and the owner's pipe", () => {
  it("is told by OpenSSH's variables, else by session 0; never off Windows or on a desktop", () => {
    expect(networkLogonOf(ssh)).toBe("ssh");
    expect(networkLogonOf({ ...desktop, env: { SSH_CLIENT: "10.0.0.2 51022 22" } })).toBe("ssh");
    expect(networkLogonOf(service)).toBe("session0");
    expect(networkLogonOf(desktop)).toBeUndefined();
    expect(networkLogonOf({ platform: "linux", sessionId: 0, env: { SSH_CONNECTION: "x" } })).toBeUndefined();
  });

  it("has serve say at start that no client of this session can connect, and where to start it instead", () => {
    const warning = servePipeWarning(ssh);
    expect(warning).toContain("This is an OpenSSH logon");
    expect(warning).toContain("NT AUTHORITY\\NETWORK");
    expect(warning).toContain("cannot connect to it (EPERM)");
    expect(warning).toContain("tavi service unit --kind task");
    expect(servePipeWarning(service)).toContain("Windows session 0");
    expect(servePipeWarning(desktop)).toBeUndefined();
    expect(servePipeWarning({ platform: "linux", env: { SSH_CONNECTION: "x" } })).toBeUndefined();
  });

  it("reads a refusal from a connect's EPERM, or from the access check's ERROR_ACCESS_DENIED under its cause", () => {
    expect(pipeAccessDenied(eperm)).toBe(true);
    expect(
      pipeAccessDenied(new Error("the owner's pipe could not be checked", { cause: Object.assign(new Error("denied"), { winCode: 5 }) })),
    ).toBe(true);
    expect(pipeAccessDenied(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(false);
  });

  it("names the network logon when a client is refused the pipe, instead of sending the operator to a healthy owner", () => {
    const message = ownerUnansweredMessage("C:\\data-full", PIPE, eperm, ssh);
    expect(message).toContain(`did not answer at ${PIPE} (connect EPERM`);
    expect(message).toContain(pipeRefusalCause(ssh));
    expect(message).toContain("this command runs under an OpenSSH logon");
    expect(message).not.toContain("Check whether the owner is healthy");
    // Refused on a desktop logon: the pipe's rule, by name.
    expect(ownerUnansweredMessage("C:\\data-full", PIPE, eperm, desktop)).toContain("it admits only this account's local logons");
    // `tavi doctor` over SSH: the ownership check failed in Windows with another code than "denied" (SER8 INST-3).
    const unchecked = new Error(`the owner's pipe ${PIPE} could not be checked`, {
      cause: Object.assign(new Error("GetNamedSecurityInfoW failed with Windows error 1326"), { winCode: 1326 }),
    });
    expect(ownerUnansweredMessage("C:\\data-full", PIPE, unchecked, ssh)).toContain(pipeRefusalCause(ssh));
    expect(ownerUnansweredMessage("C:\\data-full", PIPE, unchecked, desktop)).toContain("Check whether the owner is healthy");
    const busy = Object.assign(new Error("busy", { cause: Object.assign(new Error("x"), { winCode: 231 }) }), { code: "EBUSY" });
    expect(ownerUnansweredMessage("C:\\data-full", PIPE, busy, ssh)).toContain("Check whether the owner is healthy");
    // Anything else is the owner's health, as before.
    const timeout = Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
    expect(ownerUnansweredMessage("C:\\data-full", PIPE, timeout, ssh)).toContain("Check whether the owner is healthy");
    expect(ownerUnansweredMessage("/data", "/data/runtime/ipc.sock", eperm, { platform: "linux", env: {} })).toContain(
      "Check whether the owner is healthy",
    );
  });
});

describe("the Windows sandbox's refusal (INST-24)", () => {
  it("says nothing ran, names the fix, and marks the call refused rather than one that may have run", () => {
    const refused = sandboxRefusal(
      new TaviError(
        "UNAVAILABLE",
        "sandbox runtime is unavailable: Windows session 0 (Windows service or OpenSSH session) cannot start BaseContainer processes",
        { details: { tier: "unavailable", fix: "run Tavi from an interactive desktop terminal" } },
      ),
    );
    expect(refused?.code).toBe("UNAVAILABLE");
    expect(refused?.details?.["refused"]).toBe(true);
    expect(refused?.details?.["retryable"]).toBe(false);
    expect(refused?.message).toMatch(
      /cannot start BaseContainer processes\. Nothing ran; to fix it, run Tavi from an interactive desktop terminal\.$/,
    );
    // Any other failure is left as it is: it may have run.
    expect(sandboxRefusal(new TaviError("UNAVAILABLE", "the sandbox stopped mid-run"))).toBeUndefined();
    expect(sandboxRefusal(new Error("boom"))).toBeUndefined();
  });

  it("tells a PowerShell shell where scratch files go, without POSIX mktemp", () => {
    expect(scratchFilesHint("win32")).not.toContain("mktemp");
    expect(scratchFilesHint("win32")).toContain("$env:TMPDIR");
    expect(scratchFilesHint("linux")).toContain('mktemp -p "$TMPDIR"');
  });
});

describe("a unix socket path too long to bind (INST-27)", () => {
  it("is refused before the owner starts, naming the socket path whose length it gives", () => {
    const data = join("/tmp", "d".repeat(120));
    const error = socketPathsTooLong({ dataDirectory: data }, false, "linux");
    expect(error?.message).toMatch(
      /^The data directory's socket \S+ipc\.sock would be \d+ bytes, longer than a unix socket path may be \(100\): choose a shorter --data-dir$/,
    );
    expect(error?.message).toContain(join(data, "runtime"));
    // A device's folder, only under the device profile.
    const device = join("/tmp", "v".repeat(120));
    expect(socketPathsTooLong({ dataDirectory: "/tmp/t", deviceDirectory: device }, true, "linux")?.message).toMatch(
      /^The device folder's socket \S+device\.sock would be \d+ bytes.*choose a shorter TAVI_DEVICE_DIR$/,
    );
    expect(socketPathsTooLong({ dataDirectory: "/tmp/t", deviceDirectory: device }, false, "linux")).toBeUndefined();
    // A socket folder of its own takes the data directory's length out of it, and is held to the limit itself.
    const at = (folder: string) => ({ TAVI_SOCKET_DIR: folder });
    expect(socketPathsTooLong({ dataDirectory: data }, false, "linux", at("/run/user/1/t"))).toBeUndefined();
    expect(socketPathsTooLong({ dataDirectory: "/tmp/t" }, false, "linux", at(device))?.message).toMatch(
      /^The socket folder's socket \S+ipc-[0-9a-f]{12}\.sock would be \d+ bytes.*choose a shorter TAVI_SOCKET_DIR$/,
    );
    expect(socketPathsTooLong({ dataDirectory: data }, false, "linux", at(" "))).toBeDefined();
    // Windows binds a named pipe.
    expect(socketPathsTooLong({ dataDirectory: data }, true, "win32")).toBeUndefined();
  });
});

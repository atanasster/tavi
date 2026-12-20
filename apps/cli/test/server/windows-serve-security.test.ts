import { execFileSync, spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { endJob, placeInJob } from "@tavi/child-kit";
import { assertPipeOwnedHere, makePrivateDirectory, newPipeEndpoint } from "@tavi/node-kit";
import { createIpcClient, ipcPaths, readDiscovery, readToken } from "@tavi/runtime";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const isWindows = process.platform === "win32";
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const executable = join(repositoryRoot, "apps", "cli", "dist", "executable.mjs");

type PipedChild = ChildProcessByStdio<null, Readable, Readable>;

interface RunningServe {
  readonly child: PipedChild;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: string | null }>;
  stdout(): string;
  stderr(): string;
}

function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * powershell.exe (Windows PowerShell 5.1) arguments and environment to run `node script config` as
 * another local account and exit with its exit code. The environment leaves out PSModulePath: run from
 * PowerShell 7 (as a CI step is), 5.1 inherits 7's module path, cannot load Microsoft.PowerShell.Security,
 * and ConvertTo-SecureString fails; without the variable 5.1 builds its own. The command stops at its
 * first error, so a failure exits instead of Start-Process prompting for a credential.
 */
function runAsAccount(
  user: string,
  password: string,
  script: string,
  config: string,
  workingDirectory: string,
): { readonly args: string[]; readonly env: NodeJS.ProcessEnv } {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$sec = ConvertTo-SecureString ${psQuote(password)} -AsPlainText -Force`,
    `$cred = New-Object System.Management.Automation.PSCredential(${psQuote(`.\\${user}`)}, $sec)`,
    `$p = Start-Process -FilePath ${psQuote(process.execPath)} -ArgumentList @(${psQuote(script)}, ${psQuote(config)}) -Credential $cred -WorkingDirectory ${psQuote(workingDirectory)} -NoNewWindow -Wait -PassThru`,
    "exit $p.ExitCode",
  ].join("; ");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
  return { args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], env };
}

function trackServe(args: readonly string[]): RunningServe {
  const child = spawn(process.execPath, [executable, ...args], { stdio: ["ignore", "pipe", "pipe"], cwd: repositoryRoot });
  const chunks = { out: "", err: "" };
  child.stdout.on("data", (c: Buffer) => (chunks.out += c.toString("utf8")));
  child.stderr.on("data", (c: Buffer) => (chunks.err += c.toString("utf8")));
  const exited = new Promise<{ code: number | null; signal: string | null }>((done) =>
    child.once("exit", (code, signal) => done({ code, signal })),
  );
  return { child, exited, stdout: () => chunks.out, stderr: () => chunks.err };
}

async function waitForServing(launcher: RunningServe, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (launcher.stdout().includes('"serving"')) return;
    if (launcher.child.exitCode !== null || launcher.child.signalCode !== null) {
      throw new Error(`serve exited early (${launcher.child.exitCode}): ${launcher.stderr()}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`serve did not start within ${timeoutMs}ms: ${launcher.stderr()}`);
    }
    await delay(50);
  }
}

async function stopOwner(directory: string, launcher: RunningServe): Promise<void> {
  const discovery = readDiscovery(directory);
  const token = readToken(directory);
  if (discovery !== undefined && token !== undefined) {
    try {
      const client = await createIpcClient({ endpoint: discovery.endpoint, sessionId: discovery.sessionId, token });
      try {
        await client.request("shutdown", { reason: "test shutdown" }, "win-sec-shutdown");
      } finally {
        client.close();
      }
      await launcher.exited;
      return;
    } catch {
      // Fall through to hard kill if the owner already exited.
    }
  }
  if (launcher.child.exitCode === null) {
    launcher.child.kill();
    await launcher.exited;
  }
}

describe.runIf(isWindows)("Windows native owner two-user security proof", () => {
  const directories = temporaryDirectories({ prefix: "tavi-win-sec-" });
  const testUser = `tavitst_${randomBytes(4).toString("hex")}`;
  const testPass = `Tv!${randomBytes(9).toString("base64url")}9aA`;
  const probeRoot = join(process.env["SystemRoot"] ?? "C:\\Windows", "Temp", `tavi-probe-${randomBytes(4).toString("hex")}`);
  let createdUser = false;

  beforeAll(() => {
    if (!existsSync(executable)) {
      execFileSync(process.execPath, [join(repositoryRoot, "scripts", "pnpmw.mjs"), "run", "build"], {
        cwd: repositoryRoot,
        stdio: "pipe",
      });
    }
    execFileSync("net", ["user", testUser, testPass, "/add", "/y"], { stdio: "pipe" });
    createdUser = true;
    mkdirSync(probeRoot, { recursive: true });
    execFileSync("icacls", [probeRoot, "/grant", `${testUser}:(OI)(CI)(M)`], { stdio: "pipe" });
  }, 120_000);

  afterAll(() => {
    directories.cleanup();
    rmSync(probeRoot, { recursive: true, force: true });
    if (createdUser) {
      try {
        execFileSync("net", ["user", testUser, "/delete"], { stdio: "pipe" });
      } catch {
        // Best-effort cleanup of the temporary local account.
      }
    }
  });

  it("blocks a second unprivileged Windows account from opening or squatting the pipe and reading private files", async () => {
    const directory = directories.create();
    makePrivateDirectory(directory);
    const credKeyPath = join(directory, "credentials.key");
    writeFileSync(credKeyPath, "secret-key-material", { mode: 0o600 });

    const launcher = trackServe(["serve", "--data-dir", directory]);
    try {
      await waitForServing(launcher);
      const discovery = readDiscovery(directory);
      expect(discovery).toBeDefined();
      const pipe = discovery?.endpoint ?? "";
      expect(pipe.startsWith("\\\\.\\pipe\\")).toBe(true);
      expect(() => assertPipeOwnedHere(pipe)).not.toThrow();

      const paths = ipcPaths(directory);
      const dbPath = join(directory, "tavi.sqlite");
      expect(existsSync(paths.tokenPath)).toBe(true);
      expect(existsSync(dbPath)).toBe(true);

      const probeScript = join(probeRoot, "probe.mjs");
      const configPath = join(probeRoot, "config.json");
      const resultFile = join(probeRoot, "result.json");
      writeFileSync(configPath, JSON.stringify({ pipe, tokenPath: paths.tokenPath, keyPath: credKeyPath, dbPath, outPath: resultFile }));
      writeFileSync(
        probeScript,
        `
import fs from "node:fs";
import net from "node:net";

const { pipe, tokenPath, keyPath, dbPath, outPath } = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const results = {};

function tryRead(filePath) {
  try {
    fs.readFileSync(filePath);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: e.code ?? String(e) };
  }
}

results.readToken = tryRead(tokenPath);
results.readKey = tryRead(keyPath);
results.readDb = tryRead(dbPath);
results.openPipeRead = tryRead(pipe);

results.connectPipe = await new Promise((resolve) => {
  const s = net.connect(pipe);
  s.once("connect", () => { s.destroy(); resolve({ ok: true }); });
  s.once("error", (e) => resolve({ ok: false, code: e.code ?? String(e) }));
});

results.squatPipe = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.once("listening", () => { srv.close(); resolve({ ok: true }); });
  srv.once("error", (e) => resolve({ ok: false, code: e.code ?? String(e) }));
  srv.listen(pipe);
});

fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
`,
      );

      const probe = runAsAccount(testUser, testPass, probeScript, configPath, probeRoot);
      // The account's first logon builds its profile, which alone can take most of 30 s on a CI runner.
      try {
        execFileSync("powershell.exe", probe.args, { env: probe.env, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
      } catch (error) {
        const stderr = (error as { stderr?: Buffer }).stderr?.toString("utf8") ?? "";
        throw new Error(`running the probe as ${testUser} failed: ${stderr}`, { cause: error });
      }

      const parsed = JSON.parse(readFileSync(resultFile, "utf8")) as Record<string, { ok: boolean; code?: string }>;
      for (const key of ["readToken", "readKey", "readDb", "openPipeRead", "connectPipe"] as const) {
        expect(parsed[key]?.ok, key).toBe(false);
        expect(parsed[key]?.code, `${key} code=${String(parsed[key]?.code)}`).toMatch(/^(EACCES|EPERM)$/);
      }
      expect(parsed["squatPipe"]?.ok, "squatPipe").toBe(false);
      expect(parsed["squatPipe"]?.code, `squatPipe code=${String(parsed["squatPipe"]?.code)}`).toMatch(/^(EACCES|EPERM|EADDRINUSE)$/);
    } finally {
      await stopOwner(directory, launcher);
    }
  }, 120_000);

  it("refuses a data directory other accounts can read", async () => {
    const directory = directories.create();
    execFileSync("icacls", [directory, "/grant", "*S-1-1-0:(OI)(CI)(RX)"], { stdio: "pipe" });
    const launcher = trackServe(["serve", "--data-dir", directory]);
    const outcome = await launcher.exited;
    expect(outcome.code).not.toBe(0);
    expect(launcher.stderr()).toMatch(/access list|private|icacls/i);
  }, 30_000);

  it("refuses a named pipe squatted by another account", async () => {
    const endpoint = newPipeEndpoint();
    const squatterScript = join(probeRoot, "squat.mjs");
    const squatterConfig = join(probeRoot, "squat-config.json");
    const readyFile = join(probeRoot, "squat.ready");
    const stopFile = join(probeRoot, "squat.stop");
    rmSync(readyFile, { force: true });
    rmSync(stopFile, { force: true });
    writeFileSync(squatterConfig, JSON.stringify({ endpoint, readyFile, stopFile }));
    writeFileSync(
      squatterScript,
      `
import fs from "node:fs";
import net from "node:net";

const { endpoint, readyFile, stopFile } = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const srv = net.createServer();
srv.listen(endpoint, () => {
  fs.writeFileSync(readyFile, "ready");
  const timer = setInterval(() => {
    if (fs.existsSync(stopFile)) {
      clearInterval(timer);
      srv.close(() => process.exit(0));
    }
  }, 50);
});
`,
    );

    const squatter = runAsAccount(testUser, testPass, squatterScript, squatterConfig, probeRoot);
    const squatterHost = spawn("powershell.exe", squatter.args, { env: squatter.env, stdio: ["ignore", "ignore", "pipe"] });
    let squatterErrors = "";
    squatterHost.stderr.on("data", (chunk: Buffer) => (squatterErrors += chunk.toString("utf8")));
    const hostExited = new Promise<void>((resolveExit) => {
      squatterHost.once("exit", () => resolveExit());
    });
    try {
      const deadline = Date.now() + 15_000;
      while (!existsSync(readyFile)) {
        if (Date.now() > deadline || squatterHost.exitCode !== null) {
          throw new Error(`second-account squatter did not bind pipe in time: ${squatterErrors}`);
        }
        await delay(50);
      }
      expect(() => assertPipeOwnedHere(endpoint)).toThrow(/belongs to another account|could not be checked|owned by|access list/i);
    } finally {
      writeFileSync(stopFile, "stop");
      await Promise.race([hostExited, delay(5_000)]);
      if (squatterHost.exitCode === null) squatterHost.kill();
    }
  }, 30_000);

  it("ends child processes when the owner's Job Object closes", async () => {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
    try {
      const pid = sleeper.pid;
      expect(pid).toBeDefined();
      if (pid === undefined) return;
      expect(placeInJob(sleeper)).toBe(true);
      const exited = new Promise<void>((resolveExit) => {
        sleeper.once("exit", () => resolveExit());
      });
      expect(endJob(pid)).toBe(true);
      await Promise.race([
        exited,
        delay(5_000).then(() => {
          throw new Error("child survived Job Object close");
        }),
      ]);
    } finally {
      if (sleeper.exitCode === null) sleeper.kill();
    }
  }, 20_000);

  it("does not let a recycled PID in owner.process.json block a fresh start", async () => {
    const directory = directories.create();
    makePrivateDirectory(directory);
    // Start once to obtain a valid owner.process.json for this machine, then rewrite it with our live PID and a bogus start time.
    const first = trackServe(["serve", "--data-dir", directory]);
    let recordText = "";
    try {
      await waitForServing(first);
      recordText = readFileSync(join(directory, "owner.process.json"), "utf8");
    } finally {
      await stopOwner(directory, first);
    }
    const record = JSON.parse(recordText) as Record<string, unknown>;
    writeFileSync(
      join(directory, "owner.process.json"),
      JSON.stringify({ ...record, version: 3, pid: process.pid, started: "1", sessionId: "stale-session" }),
      { mode: 0o600 },
    );
    const launcher = trackServe(["serve", "--data-dir", directory]);
    try {
      await waitForServing(launcher);
      const discovery = readDiscovery(directory);
      expect(discovery?.pid).toBe(launcher.child.pid);
    } finally {
      await stopOwner(directory, launcher);
    }
  }, 45_000);

  it("allows tavi reset --yes against a live owner", async () => {
    const directory = directories.create();
    makePrivateDirectory(directory);
    const launcher = trackServe(["serve", "--data-dir", directory]);
    try {
      await waitForServing(launcher);
      const reset = trackServe(["reset", "--yes", "--data-dir", directory]);
      const resetOutcome = await reset.exited;
      expect(resetOutcome.code, reset.stderr()).toBe(0);
      expect(reset.stdout()).toMatch(/reset/i);
      await waitFor(() => launcher.stderr().includes("deleted tavi.sqlite"), 15_000);
      // The owner names its data directory by its real path; the temp directory may be the 8.3 short form (RUNNER~1).
      expect(launcher.stderr()).toContain(`reset ${realpathSync.native(directory)}: deleted tavi.sqlite`);
    } finally {
      await stopOwner(directory, launcher);
    }
  }, 45_000);
});

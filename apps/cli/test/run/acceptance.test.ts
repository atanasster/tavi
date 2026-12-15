import { execFileSync, spawn, type ChildProcessByStdio } from "node:child_process";
import { createRequire } from "node:module";
import { chmodSync, existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createIpcClient, readDiscovery, readToken } from "@tavi/runtime";
import { delay, needsPosix, temporaryDirectories } from "@tavi/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EXIT } from "../../src/main.js";

/** Windows skips this file's POSIX cases (`POSIX_ONLY` says why). */
const posixOnly = needsPosix(import.meta.url);

/**
 * Acceptance fixtures for a single owner and crash restart.
 *
 * These run the **built** binary in real processes, because the properties under
 * test are properties of a process, not of a function: two launchers racing for
 * one data directory, a `SIGKILL` that leaves an endpoint behind, a cookie that
 * must not survive into a successor owner, and the modes that stop another
 * account from substituting the endpoint. An in-process test cannot fail the way
 * a killed process fails.
 *
 * Skipped on Windows, where `tavi serve` is designed to refuse, so the
 * platform gap is reported explicitly instead of by five failures.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const executable = join(repositoryRoot, "apps", "cli", "dist", "executable.mjs");

/** A child with piped stdout/stderr and no stdin, which is all these fixtures need. */
type PipedChild = ChildProcessByStdio<null, Readable, Readable>;

const directories = temporaryDirectories({ prefix: "tavi-accept-" });
const children: PipedChild[] = [];

beforeAll(() => {
  execFileSync(process.execPath, [join(repositoryRoot, "scripts", "pnpmw.mjs"), "run", "build"], {
    cwd: repositoryRoot,
    stdio: "pipe",
  });
}, 600_000);

afterAll(async () => {
  while (children.length > 0) {
    const child = children.pop();
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
  directories.cleanup();
});

interface Launcher {
  readonly child: PipedChild;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: string | null }>;
  stdout(): string;
  stderr(): string;
}

function track(child: PipedChild): Launcher {
  children.push(child);
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    err += chunk.toString();
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((settle) => {
    child.once("exit", (code, signal) => settle({ code, signal }));
  });
  return { child, exited, stdout: () => out, stderr: () => err };
}

function launchServe(directory: string): Launcher {
  return track(
    spawn(process.execPath, [executable, "serve", "--data-dir", directory], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repositoryRoot,
    }),
  );
}

/** Launch any CLI command as a tracked child, so `afterAll` can never leak one. */
function launchCli(args: readonly string[]): Launcher {
  return track(
    spawn(process.execPath, [executable, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repositoryRoot,
    }),
  );
}

type LauncherOutcome =
  | { readonly kind: "serving" }
  | { readonly kind: "exited"; readonly code: number | null; readonly signal: string | null };

/**
 * Wait for a launcher's real terminal state.
 *
 * Polling for "serving or exited" replaces a fixed "has it exited yet?" sleep, so
 * a slow machine cannot misclassify a loser as a second owner.
 */
async function outcomeOf(launcher: Launcher, timeoutMs = 30_000): Promise<LauncherOutcome> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (launcher.stdout().includes('"serving"')) return { kind: "serving" };
    if (launcher.child.exitCode !== null || launcher.child.signalCode !== null) {
      return { kind: "exited", code: launcher.child.exitCode, signal: launcher.child.signalCode };
    }
    if (Date.now() > deadline) {
      throw new Error(`launcher did not settle within ${timeoutMs}ms: ${launcher.stderr()}`);
    }
    await delay(25);
  }
}

/** Wait until a launcher has published discovery, or fail with its own output. */
async function waitForServing(launcher: Launcher, timeoutMs = 15_000): Promise<void> {
  const outcome = await outcomeOf(launcher, timeoutMs);
  if (outcome.kind !== "serving") {
    throw new Error(`owner exited before serving (code ${outcome.code}, signal ${outcome.signal}): ${launcher.stderr()}`);
  }
}

function describeLaunchers(
  pairs: readonly { readonly launcher: Launcher; readonly outcome: LauncherOutcome }[],
  directory: string,
): string {
  const recorded = readRecordedOwner(directory);
  return `${pairs
    .map(
      ({ launcher, outcome }, index) =>
        `#${index} ${outcome.kind} code=${outcome.kind === "exited" ? String(outcome.code) : "-"} ` +
        `stderr=${JSON.stringify(launcher.stderr().slice(0, 200))}`,
    )
    .join("; ")}; recorded owner=${recorded}`;
}

/**
 * The owner recorded in `owner.lock`, for failure diagnostics.
 *
 * A run where no launcher reports "serving" must say who actually held the
 * directory — otherwise the only evidence is three refusals and a guess.
 */
function readRecordedOwner(directory: string): string {
  const path = join(directory, "owner.lock");
  if (!existsSync(path)) return "no lock file (nobody ever acquired)";
  const bytes = statSync(path).size;
  try {
    // Read-only, so this cannot be mistaken for taking the lock. A live owner
    // holds its transaction open, so its `tavi_owner` row is uncommitted and
    // invisible here — that is the expected state while an owner runs.
    const Database = createRequire(import.meta.url)("better-sqlite3") as typeof import("better-sqlite3");
    const db = new Database(path, { readonly: true });
    try {
      const row = db.prepare("SELECT session_id, pid, acquired_at FROM tavi_owner").get() as
        | { session_id?: string; pid?: number }
        | undefined;
      return row === undefined ? `lock file ${bytes}B with no committed owner` : `${row.session_id} pid=${String(row.pid)}`;
    } finally {
      db.close();
    }
  } catch (error) {
    return `lock file ${bytes}B, owner unreadable (${String(error)})`;
  }
}

async function stopOwnerGracefully(
  directory: string,
  launcher: Launcher,
): Promise<{ readonly code: number | null; readonly signal: string | null }> {
  if (process.platform === "win32") {
    const discovery = readDiscovery(directory);
    const token = readToken(directory);
    if (discovery !== undefined && token !== undefined) {
      const client = await createIpcClient({ endpoint: discovery.endpoint, sessionId: discovery.sessionId, token });
      try {
        await client.request("shutdown", { reason: "acceptance test shutdown" }, "accept-shutdown");
      } finally {
        client.close();
      }
      return await launcher.exited;
    }
  }
  launcher.child.kill("SIGTERM");
  return await launcher.exited;
}

describe("acceptance: single owner and crash restart", () => {
  it("admits exactly one of four simultaneous launchers", async () => {
    const directory = directories.create();
    const launchers = [launchServe(directory), launchServe(directory), launchServe(directory), launchServe(directory)];
    const pairs = await Promise.all(launchers.map(async (launcher) => ({ launcher, outcome: await outcomeOf(launcher) })));
    const owners = pairs.filter(({ outcome }) => outcome.kind === "serving");
    const losers = pairs.filter(({ outcome }) => outcome.kind === "exited");

    // A data directory has one owner; the other three are refused, not queued.
    expect(owners, describeLaunchers(pairs, directory)).toHaveLength(1);
    expect(losers, describeLaunchers(pairs, directory)).toHaveLength(3);
    for (const { launcher, outcome } of losers) {
      if (outcome.kind !== "exited") throw new Error("unreachable");
      // A signal death is not a design refusal, so it must not count as a loser.
      expect(outcome.signal).toBeNull();
      expect(outcome.code).toBe(EXIT.alreadyOwned);
      // Refused by the lock itself, or in the CLI's own wording, naming the holder once its record is up.
      expect(launcher.stderr()).toMatch(
        /already owned by another process|(`tavi serve` \(pid \d+\)|Another (tavi command \(pid \d+\)|process)) already owns/,
      );
    }

    const owner = owners[0];
    if (owner === undefined) throw new Error("no owner");
    const exit = await stopOwnerGracefully(directory, owner.launcher);
    expect(exit.code).toBe(0);
    // A clean stop removes the endpoint, the cookie and the discovery record.
    expect(existsSync(join(directory, "runtime", "ipc.sock"))).toBe(false);
    expect(existsSync(join(directory, "runtime", "ipc.token"))).toBe(false);
    expect(existsSync(join(directory, "runtime", "ipc.json"))).toBe(false);
    expect(readDiscovery(directory)).toBeUndefined();
  }, 90_000);

  it("resolves a repeated launcher race to exactly one owner each time", async () => {
    // The single-owner gate must hold every time, not usually: a race that leaves
    // the directory owned by nobody is the failure mode this pins (the ownership
    // lock is taken before its schema is created, with a bounded wait).
    for (let round = 1; round <= 3; round += 1) {
      const directory = directories.create();
      const launchers = [launchServe(directory), launchServe(directory), launchServe(directory), launchServe(directory)];
      const pairs = await Promise.all(launchers.map(async (launcher) => ({ launcher, outcome: await outcomeOf(launcher) })));
      const owners = pairs.filter(({ outcome }) => outcome.kind === "serving");
      const losers = pairs.filter(({ outcome }) => outcome.kind === "exited");
      expect(owners, `round ${round}: ${describeLaunchers(pairs, directory)}`).toHaveLength(1);
      expect(losers, `round ${round}: ${describeLaunchers(pairs, directory)}`).toHaveLength(3);
      for (const { launcher, outcome } of losers) {
        if (outcome.kind !== "exited") throw new Error("unreachable");
        expect(outcome.code).toBe(EXIT.alreadyOwned);
        // Refused by the lock itself, or in the CLI's own wording, naming the holder once its record is up.
        expect(launcher.stderr()).toMatch(
          /already owned by another process|(`tavi serve` \(pid \d+\)|Another (tavi command \(pid \d+\)|process)) already owns/,
        );
      }
      const owner = owners[0];
      if (owner === undefined) throw new Error("no owner");
      expect((await stopOwnerGracefully(directory, owner.launcher)).code).toBe(0);
    }
  }, 120_000);

  it.skipIf(posixOnly)(
    "restarts after SIGKILL over the stale socket and rotates the cookie",
    async () => {
      const directory = directories.create();
      const first = launchServe(directory);
      await waitForServing(first);
      const staleToken = readToken(directory);
      if (staleToken === undefined) throw new Error("owner minted no cookie");
      const endpoint = join(directory, "runtime", "ipc.sock");
      expect(lstatSync(endpoint).isSocket()).toBe(true);

      // A hard kill runs none of the shutdown path, so the socket file remains.
      first.child.kill("SIGKILL");
      await first.exited;
      expect(existsSync(endpoint)).toBe(true);

      const second = launchServe(directory);
      // The service manager's restart must not need a human to delete the artifact.
      await waitForServing(second);
      const rotated = readToken(directory);
      expect(rotated).toBeDefined();
      expect(rotated).not.toBe(staleToken);

      // The predecessor's cookie is not a key to the successor.
      const discovery = readDiscovery(directory);
      if (discovery === undefined) throw new Error("successor published no discovery");
      await expect(
        createIpcClient({
          endpoint: discovery.endpoint,
          sessionId: discovery.sessionId,
          token: staleToken,
        }),
      ).rejects.toThrowError();

      second.child.kill("SIGTERM");
      expect((await second.exited).code).toBe(0);
    },
    60_000,
  );

  it.skipIf(posixOnly)(
    "refuses a data directory other accounts can read",
    async () => {
      const directory = directories.create("tavi-accept-open-");
      chmodSync(directory, 0o755);
      const launcher = launchServe(directory);
      const exit = await launcher.exited;
      // The endpoint, cookie and database live under this directory, so a
      // group/world-accessible directory is refused before anything is minted.
      expect(exit.code).not.toBe(0);
      expect(launcher.stderr()).toContain("accessible to other users");
      expect(existsSync(join(directory, "runtime", "ipc.token"))).toBe(false);
    },
    60_000,
  );

  it.skipIf(posixOnly)(
    "creates the endpoint and credentials with private modes",
    async () => {
      const directory = directories.create();
      const launcher = launchServe(directory);
      await waitForServing(launcher);
      // Only the owning account may rebind the endpoint path, which is what makes
      // a same-account trust boundary meaningful. The data
      // directory's own mode is set by this fixture; the modes asserted of
      // `runtime/` and its files are the product's.
      const runtimeDirectory = join(directory, "runtime");
      expect(lstatSync(runtimeDirectory).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(runtimeDirectory, "ipc.sock")).mode & 0o777).toBe(0o600);
      expect(lstatSync(join(runtimeDirectory, "ipc.token")).mode & 0o777).toBe(0o600);
      expect(lstatSync(join(runtimeDirectory, "ipc.json")).mode & 0o777).toBe(0o600);
      launcher.child.kill("SIGTERM");
      await launcher.exited;
    },
    60_000,
  );

  it.skipIf(posixOnly)(
    "drains on SIGHUP (its terminal closing) as on SIGTERM, leaving nothing behind",
    async () => {
      const directory = directories.create();
      const launcher = launchServe(directory);
      await waitForServing(launcher);
      launcher.child.kill("SIGHUP");
      const exit = await launcher.exited;
      expect(exit.code, launcher.stderr()).toBe(0);
      expect(launcher.stderr()).toMatch(/shutting down: received SIGHUP/);
      expect(existsSync(join(directory, "runtime", "ipc.json"))).toBe(false);
      expect(readDiscovery(directory)).toBeUndefined();
    },
    60_000,
  );

  it("treats a killed owner's discovery record as stale and serves the command", async () => {
    const directory = directories.create();
    const launcher = launchServe(directory);
    await waitForServing(launcher);
    // Stop the owner without letting it clean up, then leave its discovery in
    // place: a client must not treat "discovery exists" as "an owner is there".
    launcher.child.kill("SIGKILL");
    await launcher.exited;
    // The stale record and the stale socket file are both still on disk.
    expect(readDiscovery(directory)).toBeDefined();

    const probe = launchCli(["tasks", "--data-dir", directory]);
    const exit = await probe.exited;
    // The contract changed here, deliberately. The
    // SIGKILL left the discovery files behind but the OS released `owner.lock`,
    // so no owner exists — and refusing then made `tavi tasks` and `tavi doctor`
    // exit 4 with a false "An owner is running … did not answer" until someone
    // deleted three undocumented files by hand, which is the opposite of what
    // the two commands an operator reaches for after a crash should do. The
    // lock is now probed: free means the leftovers are cleared and the command
    // proceeds (it still takes the lock before opening the database itself).
    expect(exit.code, probe.stderr()).toBe(EXIT.ok);
    expect(probe.stderr()).not.toContain("An owner is running");
    expect(probe.stderr()).not.toContain("Refusing to open its database directly");
    // The stale record is gone, so the next command starts from a clean state
    // rather than repeating the probe.
    expect(readDiscovery(directory)).toBeUndefined();
  }, 60_000);
});

describe("the built executable", () => {
  it("exits quietly when its reader closes the pipe early (`tavi --help | head`)", async () => {
    const child = spawn(process.execPath, [executable, "--help"], { stdio: ["ignore", "pipe", "pipe"], cwd: repositoryRoot });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    // Close the read end before anything is printed, so the first write meets a closed pipe
    // whatever the help's length.
    child.stdout.destroy();
    const code = await new Promise<number | null>((settle) => child.on("close", (exitCode) => settle(exitCode)));
    expect(stderr).not.toContain("EPIPE");
    expect(code).toBe(0);
  }, 30_000);
});

/**
 * A plugin the owner loads only while it is on is reached only by an `await import()` once its plugin starts. The
 * owner is started with each such plugin disabled, under a load hook that records every module it loads, and their
 * code is held out of what it loaded: only a channel's descriptor or a plugin's manifest, which the catalog lists them
 * by, may load. A plugin marked `loaded` still loads its code while disabled; the step that makes it lazy flips it,
 * and this test then holds it to that.
 */
const LAZY_PLUGINS: readonly { id: string; folder: string; light: readonly string[]; expected: "lazy" | "loaded" }[] = [
  { id: "tavi.telegram", folder: "telegram", light: ["descriptor"], expected: "lazy" },
  { id: "tavi.mailgun", folder: "mailgun", light: ["descriptor"], expected: "lazy" },
  { id: "tavi.gmail", folder: "gmail", light: ["descriptor"], expected: "lazy" },
  { id: "tavi.router", folder: "router", light: ["manifest"], expected: "lazy" },
  { id: "tavi.guard", folder: "guard", light: ["manifest"], expected: "lazy" },
  { id: "tavi.flights", folder: "flights", light: [], expected: "lazy" },
  { id: "tavi.desktop", folder: "desktop", light: [], expected: "lazy" },
  // The browser's Chromium check (the renderer's capabilities) and its identity (web_fetch's signer) are light.
  { id: "tavi.browser", folder: "browser", light: ["chromium", "identity"], expected: "lazy" },
  // The brief's tools and the built-in site skills are loaded by `import()` while their plugins are enabled.
  { id: "tavi.collectors", folder: "collectors", light: [], expected: "lazy" },
  { id: "tavi.siteskills", folder: "site-skills", light: [], expected: "lazy" },
  // The PDF engine's host is loaded by `import()` while `tavi.pdf` or `tavi.video` is on, or for a picture's text.
  { id: "tavi.pdf", folder: "pdf", light: [], expected: "lazy" },
  // The video engine's host is loaded by `import()` while `tavi.video` is on.
  { id: "tavi.video", folder: "video", light: [], expected: "lazy" },
];

/** Plugins off until enabled: the test does not disable them first. */
const OFF_BY_DEFAULT = new Set(["tavi.guard", "tavi.desktop"]);

/**
 * Records each module's URL as it loads, and writes them to `TAVI_TEST_LOADS` when the process exits. Loads, not
 * resolutions: the owner resolves a built-in's package to tell whether it is installed, which loads none of its code.
 */
const RECORD_LOADS = `data:text/javascript,${encodeURIComponent(`
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
const loaded = new Set();
registerHooks({ load(url, context, next) { loaded.add(url); return next(url, context); } });
process.on("exit", () => writeFileSync(process.env.TAVI_TEST_LOADS, [...loaded].join("\\n")));
`)}`;

/** The modules `tavi <args>` loaded, by URL: once it exits, or once it serves and is stopped. */
async function loadsOf(args: readonly string[], serves = false): Promise<readonly string[]> {
  const loads = join(directories.create(), "loads.txt");
  const launcher = track(
    spawn(process.execPath, ["--import", RECORD_LOADS, executable, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repositoryRoot,
      env: { ...process.env, TAVI_TEST_LOADS: loads },
    }),
  );
  if (serves) {
    await waitForServing(launcher, 60_000);
    launcher.child.kill("SIGTERM");
  }
  const { code } = await launcher.exited;
  if (code !== 0) throw new Error(`tavi ${args.join(" ")} exited ${String(code)}: ${launcher.stderr()}`);
  return readFileSync(loads, "utf8").split("\n");
}

/** The modules of the built-in package in `folder` among `loads`, by name (`descriptor`, `connector`, a chunk's). */
const modulesOf = (loads: readonly string[], folder: string): string[] =>
  loads
    .filter((url) => url.includes(`/packages/builtin/${folder}/`))
    .map((url) => (url.split("/").at(-1) ?? "").replace(/\.[cm]?[jt]s$/u, ""));

describe.skipIf(posixOnly)("acceptance: the owner's lazy plugins", () => {
  it("load no code of their own at start-up while disabled: only what the catalog lists them by", async () => {
    const directory = directories.create();
    for (const plugin of LAZY_PLUGINS.filter((candidate) => !OFF_BY_DEFAULT.has(candidate.id)))
      await loadsOf(["plugins", "disable", plugin.id, "--data-dir", directory]);
    const loads = await loadsOf(["serve", "--data-dir", directory], true);
    // The hook saw the owner: the test is not passing by recording nothing.
    expect(loads.some((url) => url.endsWith("/apps/cli/dist/executable.mjs"))).toBe(true);
    for (const plugin of LAZY_PLUGINS) {
      const code = modulesOf(loads, plugin.folder).filter((name) => !plugin.light.includes(name));
      if (plugin.expected === "lazy") expect(code, plugin.id).toEqual([]);
      else expect(code, `${plugin.id} loads its code while disabled; once it no longer does, mark it lazy`).not.toEqual([]);
    }
    // Channel descriptors are inlined into the CLI build (`deps.alwaysBundle`), so none loads from its package.
    expect(modulesOf(loads, "gmail")).not.toContain("descriptor");
  }, 120_000);

  it("load a channel's code, and the router's, once their plugins are on", async () => {
    const loads = await loadsOf(["serve", "--data-dir", directories.create()], true);
    expect(modulesOf(loads, "gmail")).toContain("channel");
    expect(modulesOf(loads, "router")).toContain("index");
    // The hook sees the brief's tools and the site skills once on: their lazy check above is not vacuous.
    expect(modulesOf(loads, "collectors")).toContain("index");
    expect(modulesOf(loads, "site-skills")).toContain("index");
  }, 120_000);
});

/** What `scripts/serve-loads.mjs` exports, as this test uses it. */
interface ServeLoads {
  recordServeLoads(options: {
    executable: string;
    client: string;
    serveArgs: readonly string[];
    pluginsOff?: readonly string[];
  }): Promise<{ records: unknown[]; startedAt: number; readyAt: number }>;
  summarizeLoads(
    records: unknown[],
    options: { startedAt: number; readyAt: number },
  ): { totals: { modules: number; bytes: number }; files: readonly { path: string }[] };
  thirdPartyPackages(summary: unknown): string[];
}

/** The committed serve path: the npm packages the device owner may load, and its ceilings per platform. */
interface ServePath {
  readonly packages: readonly string[];
  readonly ceilings: Readonly<Record<string, { readonly modules: number; readonly bytes: number }>>;
}

describe.skipIf(posixOnly)("acceptance: the device owner's serve path", () => {
  it("loads only allowed npm packages, and no more modules or bytes than its platform's ceiling", async () => {
    const loads = (await import(pathToFileURL(join(repositoryRoot, "scripts", "serve-loads.mjs")).href)) as ServeLoads;
    const servePath = JSON.parse(readFileSync(join(import.meta.dirname, "serve-path.json"), "utf8")) as ServePath;
    const recorded = await loads.recordServeLoads({
      executable,
      client: join(repositoryRoot, "packages", "client", "dist", "node.mjs"),
      serveArgs: ["--profile", "device"],
    });
    const summary = loads.summarizeLoads(recorded.records, recorded);
    const allowed = new Set(servePath.packages);
    expect(
      loads.thirdPartyPackages(summary).filter((name) => !allowed.has(name)),
      "packages the device owner loads that apps/cli/test/run/serve-path.json does not allow",
    ).toEqual([]);
    const platform = `${process.platform}-${process.arch}`;
    const ceiling = servePath.ceilings[platform];
    expect(ceiling, `serve-path.json has no ceiling for ${platform}`).toBeDefined();
    expect(summary.totals.modules, "modules the device owner loads").toBeLessThanOrEqual(ceiling?.modules ?? 0);
    expect(summary.totals.bytes, "bytes of modules the device owner loads").toBeLessThanOrEqual(ceiling?.bytes ?? 0);
    // An English workspace with no device connected loads no other language's catalogue.
    expect(summary.files.map((file) => file.path).filter((path) => /core-(canvas-)?bg\b/.test(path))).toEqual([]);
    // The browser's engine, live view and renderer load at their first use, not at start: its Chromium check and
    // identity may load, nothing else of it.
    expect(
      summary.files
        .map((file) => file.path)
        .filter((path) => path.includes("packages/builtin/browser/dist/") && !/\/(chromium|identity)\.mjs$/.test(path)),
      "browser modules the device owner loads at start",
    ).toEqual([]);
  }, 120_000);

  // The MCP client, its SDK, AJV and undici are loaded when the first MCP server starts (or flights, which uses
  // the client): an owner with neither loads none of them. eventsource-parser stays: the AI SDK loads it.
  it("loads no MCP client, AJV or undici with flights off and no MCP server", async () => {
    const loads = (await import(pathToFileURL(join(repositoryRoot, "scripts", "serve-loads.mjs")).href)) as ServeLoads;
    const recorded = await loads.recordServeLoads({
      executable,
      client: join(repositoryRoot, "packages", "client", "dist", "node.mjs"),
      serveArgs: ["--profile", "device"],
      pluginsOff: ["tavi.flights"],
    });
    const mcpOnly = new Set([
      "@modelcontextprotocol/client",
      "@modelcontextprotocol/core",
      "ajv",
      "undici",
      "fast-uri",
      "eventsource",
      "pkce-challenge",
      "json-schema-traverse",
      "fast-deep-equal",
    ]);
    const summary = loads.summarizeLoads(recorded.records, recorded);
    const loaded = loads.thirdPartyPackages(summary);
    // The recording saw the owner start: its database is among what it loaded.
    expect(loaded).toContain("better-sqlite3");
    expect(loaded.filter((name) => mcpOnly.has(name))).toEqual([]);
  }, 120_000);
});

/**
 * What the walks of the home's lights and plugs share: things that speak Matter on this computer's own network, with nothing
 * behind them, and the server that lets such in.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { onTestFinished } from "vitest";

import { root } from "../../../scripts/docs/browser.mjs";

const FIXTURES = join(root, "packages/matter/test/fixtures");

/** The card that the home's network is on. On all of them a server first waits half a minute for an answer over a VPN, whose card has no address of its own. */
function homeNetwork(): string | undefined {
  const all = networkInterfaces();
  return Object.keys(all).find((name) =>
    all[name]?.some(({ family, internal, mac }) => family === "IPv4" && !internal && mac !== "00:00:00:00:00:00"),
  );
}

function run(args: readonly string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  onTestFinished(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    const force = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await ended;
    clearTimeout(force);
  }, 15_000);
  return child;
}

/** Runs the home's Matter server for the walk's Tavi, as `tavi matter serve` does; this one takes things that no maker stands behind. */
export async function serveThings(dataDir: string): Promise<void> {
  const folder = join(dataDir, "matter");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  run([join(FIXTURES, "serve.mjs"), folder]);
  await waitFor(() => existsSync(join(folder, "matter.sock")), 30_000);
}

/**
 * One thing of `parts` (`fixtures/pretend.mjs`) that waits to be added, called `name` by its maker: its code. `nth` is of 1 to
 * 15 and of one thing in all the walks, as they may run together: a code says no more of which thing it is of than that.
 */
export async function pretendThing(nth: number, name: string, parts: string): Promise<string> {
  const folders = temporaryDirectories({ prefix: "tavi-guide-thing-", leftovers: "warn" });
  const folder = realpathSync(folders.create());
  // Said before the thing is run: what is said last is done first, and a thing writes there until it ended.
  onTestFinished(() => folders.cleanup());
  const network = homeNetwork();
  const child = run([join(FIXTURES, "pretend.mjs"), folder, String(5_660 + nth), String(20_202_040 + nth), String(nth * 256 + 7), parts], {
    PRETEND_NAME: name,
    PRETEND_MAKER: "Example",
    ...(network === undefined ? {} : { PRETEND_NETWORK: network }),
  });
  if (child.stdout === null) throw new Error("no output");
  for await (const line of createInterface({ input: child.stdout }))
    if (line.startsWith("{")) return (JSON.parse(line) as { readonly code: string }).code;
  throw new Error(`${name} did not start`);
}

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import {
  DEVICE_DISCOVERY_FILE,
  DEVICE_SOCKET_FILE,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  type DeviceUtteranceResult,
} from "@tavi/contracts";
import { makePrivateDirectory } from "@tavi/node-kit";
import { createIpcClient, type IpcClient, readDiscovery } from "@tavi/runtime";
import { capture, needsPosix, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";
import { ended, requestWithSubscription } from "../support/ipc-run.js";

/**
 * More than one owner on a computer: each with a data directory and a device folder of its own serves its own device;
 * one started on a device folder another owner is using is refused, and the first keeps its sidecar.
 */

const directories = temporaryDirectories({ prefix: "tavi-2o-" });
/** What each test leaves running, undone last first. */
const running: (() => unknown)[] = [];

afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

/** An owner with the device profile on `dataDirectory`, its device endpoint in `deviceDirectory`, saying `reply`. */
async function startOwner(dataDirectory: string, deviceDirectory: string, reply = "Hello."): Promise<ServeHandle> {
  const handle = await serve(
    fixtureRuntimeOptions(dataDirectory, { deviceProfile: true }),
    { dataDirectory, deviceDirectory, drainDeadlineMs: 2_000 },
    { stdout: () => {}, stderr: () => {}, isTty: false },
    { modelOverride: createFixtureModel({ turns: [{ text: reply }] }) },
  );
  running.push(async () => {
    await handle.shutdown("test cleanup");
    await handle.stopped;
  });
  return handle;
}

/** The sidecar's connection to the endpoint in `folder`, from the files there now. */
async function attach(folder: string): Promise<IpcClient> {
  const discovery = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
  const client = await createIpcClient({
    endpoint: discovery.endpoint,
    sessionId: discovery.sessionId,
    token: readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8"),
    maxAttempts: 1,
  });
  running.push(() => client.close());
  return client;
}

/** What the owner said back to `text`, chunk by chunk. */
async function spoken(client: IpcClient, text: string, id: string): Promise<string[]> {
  const { response, events, off } = await requestWithSubscription(client, "device", { action: "utterance", text, utteranceId: id }, id);
  expect(response.ok, JSON.stringify(response.error)).toBe(true);
  expect((response.result as DeviceUtteranceResult).kind).toBe("turn");
  await waitFor(() => ended(events));
  off();
  return events.flatMap((event) => (event.kind === "speech.chunk" ? [event.text] : []));
}

/** A folder for a device endpoint, as the owner would make it. */
function deviceFolder(): string {
  const folder = join(directories.create(), "device");
  makePrivateDirectory(folder);
  return folder;
}

/** A socket at `path` as a crashed owner leaves it: its process killed, so it never unlinked it. */
async function leftBehind(path: string): Promise<void> {
  const child = spawn(
    process.execPath,
    ["-e", `require("node:net").createServer().listen(${JSON.stringify(path)}, () => process.stdout.write("up"))`],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  expect(existsSync(path)).toBe(true);
}

describe("two owners on one computer", () => {
  it("each serve a spoken turn to their own device, from their own data and device folders", async () => {
    const [first, second] = [deviceFolder(), deviceFolder()];
    await startOwner(directories.create(), first, "First here.");
    await startOwner(directories.create(), second, "Second here.");
    const [one, two] = [await attach(first), await attach(second)];
    expect(await spoken(one, "Who is this?", "u1")).toEqual(["First here."]);
    expect(await spoken(two, "Who is this?", "u1")).toEqual(["Second here."]);
  }, 30_000);

  it("refuses a second owner on a device folder another is using, and the first keeps its sidecar", async () => {
    const folder = deviceFolder();
    await startOwner(directories.create(), folder);
    const sidecar = await attach(folder);
    const cookie = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
    const discovery = readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8");
    await expect(startOwner(directories.create(), folder)).rejects.toThrow(/another owner is serving a device there/);
    // Nothing of the first's was touched: its cookie, its discovery record, its socket and its connection.
    expect(readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8")).toBe(cookie);
    expect(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")).toBe(discovery);
    if (process.platform !== "win32") expect(statSync(join(folder, DEVICE_SOCKET_FILE)).isSocket()).toBe(true);
    expect(await spoken(sidecar, "Still there?", "u2")).toEqual(["Hello."]);
  }, 30_000);

  it.skipIf(needsPosix(import.meta.url))(
    "may share a TAVI_SOCKET_DIR, each with a socket of its own that clients find by the record, one left by a crash cleared",
    async () => {
      const [first, second, sockets] = [directories.create(), directories.create(), join(directories.create(), "sockets")];
      // As a person may write it: what is published is absolute all the same.
      vi.stubEnv("TAVI_SOCKET_DIR", relative(process.cwd(), sockets));
      running.push(() => vi.unstubAllEnvs());
      const crashed = await startOwner(first, deviceFolder());
      const socket = readDiscovery(first)?.endpoint ?? "";
      expect(dirname(socket)).toBe(sockets);
      expect(existsSync(join(first, "runtime", "ipc.sock"))).toBe(false);
      expect([statSync(sockets).mode & 0o777, statSync(socket).mode & 0o777]).toEqual([0o700, 0o600]);
      await crashed.shutdown("test");
      await crashed.stopped;
      await leftBehind(socket);

      await startOwner(first, deviceFolder());
      await startOwner(second, deviceFolder());
      expect(readDiscovery(first)?.endpoint).toBe(socket);
      expect(readDiscovery(second)?.endpoint).not.toBe(socket);
      for (const data of [first, second]) {
        const { io, out } = capture();
        expect(await main(["tasks", "--data-dir", data], { io })).toBe(EXIT.ok);
        expect(out()).toContain('"cancellations"');
      }
    },
    30_000,
  );

  it.skipIf(needsPosix(import.meta.url))(
    "refuse a TAVI_SOCKET_DIR others can open, or that is a link, without telling anyone to close it to them",
    async () => {
      const parent = directories.create();
      const [open, link] = [join(parent, "open"), join(parent, "link")];
      mkdirSync(open);
      chmodSync(open, 0o755);
      symlinkSync(directories.create(), link);
      running.push(() => vi.unstubAllEnvs());
      vi.stubEnv("TAVI_SOCKET_DIR", open);
      await expect(startOwner(directories.create(), deviceFolder())).rejects.toThrow(
        /socket folder \S+open is open to other users \(mode 755\); set TAVI_SOCKET_DIR to a private folder, such as \S+open\/tavi$/,
      );
      vi.stubEnv("TAVI_SOCKET_DIR", link);
      await expect(startOwner(directories.create(), deviceFolder())).rejects.toThrow(/link is a link, not a folder/);
    },
    30_000,
  );

  it.skipIf(needsPosix(import.meta.url))(
    "still clears a socket a killed owner left behind",
    async () => {
      const folder = deviceFolder();
      const socket = join(folder, DEVICE_SOCKET_FILE);
      await leftBehind(socket);
      await startOwner(directories.create(), folder);
      expect(await spoken(await attach(folder), "Are you there?", "u3")).toEqual(["Hello."]);
    },
    30_000,
  );

  it.skipIf(needsPosix(import.meta.url))(
    "refuses a device folder whose socket path is too long to bind, naming the folder",
    async () => {
      const folder = join(directories.create(), "d".repeat(120));
      mkdirSync(folder, { mode: 0o750 });
      await expect(startOwner(directories.create(), folder)).rejects.toThrow(
        /The device folder's socket \S+device\.sock would be \d+ bytes, longer than a unix socket path may be \(100\): choose a shorter TAVI_DEVICE_DIR/,
      );
      expect(existsSync(join(folder, DEVICE_TOKEN_FILE))).toBe(false);
    },
    30_000,
  );

  it.skipIf(needsPosix(import.meta.url))(
    "refuses a data folder whose socket path is too long as a usage error, before writing anything into it (SER8 INST-18/27)",
    async () => {
      const directory = join(directories.create(), "d".repeat(120));
      const refused = capture();
      expect(await main(["serve", "--data-dir", directory], { io: refused.io })).toBe(EXIT.usage);
      expect(refused.stderr()).toMatch(/The data directory's socket \S+ipc\.sock would be \d+ bytes, .*choose a shorter --data-dir/);
      expect(existsSync(directory) ? readdirSync(directory) : []).toEqual([]);
    },
  );
});

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Connection } from "@tavi/client/node";
import type { DoorStatus } from "@tavi/contracts";
import { REMOTE_MIRROR_FILE } from "@tavi/node-kit";
import { ipcPaths } from "@tavi/runtime";
import { capture, freePort, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { parseArgs } from "../../src/cli/parse.js";
import { runDoor, type DoorHooks } from "../../src/features/door/serve.js";
import {
  createDoorSecretStore,
  createLocalCredentialStore,
  HOUSEHOLD_ROOT_REF,
  listCredentialRefs,
  plainCredentialStoreWarning,
} from "../../src/features/credentials/store.js";
import type { HouseholdRoot } from "../../src/features/door/certificates.js";
import { discoveryDialer } from "../../src/server/owner-dialer.js";
import { hubOwner } from "../support/hub-owner.js";
import { dialDoor, listens } from "../support/link-client.js";

const directories = temporaryDirectories({ prefix: "tavi-door-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

async function door(directory: string, ...args: string[]) {
  const io = capture();
  const code = await main(["door", ...args, "--data-dir", directory], { io: io.io });
  return { code, out: io.out(), err: io.err() };
}

/** `tavi door serve`, until the test ends or calls `stop`. */
function serving(directory: string, hooks: DoorHooks = {}) {
  let stop = (): void => undefined;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  let said = "";
  const exit = runDoor(directory, { stderr: (text) => (said += text) }, { stopped, retryMs: 50, ...hooks });
  running.push(async () => {
    stop();
    await exit;
  });
  return { exit, stop, said: () => said };
}

const rootOf = async (directory: string): Promise<string> =>
  (JSON.parse((await createDoorSecretStore(directory).getSecret(HOUSEHOLD_ROOT_REF)) ?? "{}") as HouseholdRoot).certificate;

describe("tavi door", () => {
  it("takes each action's own flags", () => {
    expect(parseArgs(["door", "on", "--listen", "192.168.1.5, 10.0.0.2", "--port", "9500"])).toMatchObject({
      command: "door",
      door: { action: "on", listen: ["192.168.1.5", "10.0.0.2"], port: 9500 },
    });
    expect(parseArgs(["door", "serve", "--windowless"])).toMatchObject({ door: { action: "serve", windowless: true } });
    expect(() => parseArgs(["door"])).toThrow("door needs an action");
    expect(() => parseArgs(["door", "open"])).toThrow("Unknown door action");
    expect(() => parseArgs(["door", "off", "--port", "9500"])).toThrow("door off does not accept --port");
    expect(() => parseArgs(["door", "on", "--port", "80"])).toThrow("--port must be a port number from 1024");
    expect(() => parseArgs(["door", "on", "--listen", "study.local"])).toThrow("--listen must be auto, or addresses");
  });

  it("is turned on and off with no owner running, for the next one", async () => {
    const directory = directories.create();
    expect((await door(directory, "status")).out).toContain("The door is off");
    const on = await door(directory, "on", "--listen", "10.255.255.254");
    expect(on.code).toBe(EXIT.ok);
    expect(on.out).toContain("  10.255.255.254:9443\n");
    expect(on.out).toContain("run `tavi serve` and `tavi door serve`");
    expect((await door(directory, "on", "--listen", "0.0.0.0")).code).not.toBe(EXIT.ok);
    expect(JSON.parse((await door(directory, "status", "--format", "json")).out)).toMatchObject({ on: true, listen: ["10.255.255.254"] });
    expect((await door(directory, "off")).out).toContain("The door is off");
  });

  it("listens while it is on, for whoever trusts the household's root, and not a moment after it is off", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    const listener = serving(directory);
    expect((await door(directory, "status")).out).toContain("The door is off");
    expect(await listens(port)).toBe(false);

    // Told by the owner, which waits until it is open.
    const on = await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port), "--format", "json");
    await waitFor(async () => await listens(port));
    expect(JSON.parse(on.out) as DoorStatus).toMatchObject({ on: true, port, addresses: ["127.0.0.1"] });
    expect((await door(directory, "status")).out).toBe(
      `The door is on: your home's boards and sensors reach Tavi at\n  127.0.0.1:${String(port)}\n`,
    );

    // Nobody has joined: each is told so, and let go.
    const hello = { type: "hello", link: 1, client: "ear", class: "W", board: "test", caps: 0 };
    for (const [proof, error] of [
      [{ token: "0".repeat(64) }, "token"],
      [{ pair: "123456" }, "pair"],
    ] as const) {
      const client = await dialDoor(port, await rootOf(directory));
      client.send({ ...hello, ...proof });
      await client.closed;
      expect(client.messages).toContainEqual({ type: "error", error, fatal: true });
    }
    const early = await dialDoor(port, await rootOf(directory));
    early.send({ type: "say", id: 1, text: "hello" });
    await early.closed;
    expect(early.messages).toContainEqual({ type: "error", error: "order", fatal: true });

    const waiting = await dialDoor(port, await rootOf(directory));
    expect((await door(directory, "off")).code).toBe(EXIT.ok);
    await waiting.closed;
    expect(await listens(port)).toBe(false);
    listener.stop();
    expect(await listener.exit).toBe(EXIT.ok);
  });

  it("lets go of a client that says nothing", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory, { helloMs: 50 });
    await waitFor(async () => await listens(port));
    const client = await dialDoor(port, await rootOf(directory));
    await client.closed;
    expect(client.messages.every((message) => message.type === "ping")).toBe(true);
  });

  it("waits for the hello of a client that answers its pings first", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory, { times: { pingMs: 20, silentMs: 5_000 } });
    await waitFor(async () => await listens(port));
    const client = await dialDoor(port, await rootOf(directory));
    await waitFor(() => client.messages.length > 2);
    client.send({ type: "hello", link: 1, client: "ear", class: "W", board: "test", caps: 0, token: "0".repeat(64) });
    await client.closed;
    expect(client.messages.at(-1)).toEqual({ type: "error", error: "token", fatal: true });
  });

  it("closes the connection to an owner it was still dialling when it stopped", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    let answer = (_connection: Connection | undefined): void => undefined;
    let dialled = false;
    const listener = serving(directory, {
      dial: async () => {
        dialled = true;
        return await new Promise((resolve) => (answer = resolve));
      },
    });
    await waitFor(() => dialled);
    listener.stop();
    expect(await listener.exit).toBe(EXIT.ok);
    const late = await discoveryDialer(directory, { as: "door" })();
    expect(late?.closed).toBe(false);
    answer(late);
    await waitFor(() => late?.closed === true);
  });

  it("stops for its service manager to start it again when the owner is another version", async () => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    const { discoveryPath } = ipcPaths(directory);
    const discovery = JSON.parse(readFileSync(discoveryPath, "utf8")) as object;
    writeFileSync(discoveryPath, JSON.stringify({ ...discovery, protocolVersion: 1 }), { mode: 0o600 });
    const listener = serving(directory);
    expect(await listener.exit).toBe(EXIT.unavailable);
    expect(listener.said()).toContain("`tavi serve` is another version now");
    await owner.stop();
  });

  it("does not run beside a mirror of an owner elsewhere, nor windowless where that means nothing", async () => {
    const directory = directories.create();
    writeFileSync(
      join(directory, REMOTE_MIRROR_FILE),
      JSON.stringify({ version: 1, target: "study", remoteDataDirectory: "/home/tavi/.tavi", remoteHome: "/home/tavi" }),
    );
    const listener = serving(directory);
    expect(await listener.exit).toBe(EXIT.unavailable);
    expect(listener.said()).toContain("runs on study; run `tavi door serve` there");
    if (process.platform === "win32") return;
    const windowless = await door(directories.create(), "serve", "--windowless");
    expect([windowless.code, windowless.err]).toEqual([EXIT.usage, expect.stringContaining("--windowless is for a Windows logon task")]);
  });

  it("waits for an owner, stays open while one restarts, and closes when it stays away", async () => {
    const directory = directories.create();
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    const listener = serving(directory, { retryMs: 50, ownerAwayMs: 300 });
    await waitFor(() => listener.said().includes("waiting for `tavi serve`"));
    const owner = await hubOwner(directory, running);
    await waitFor(async () => await listens(port));
    const root = await rootOf(directory);
    await owner.stop();
    expect(await listens(port)).toBe(true);
    await waitFor(async () => !(await listens(port)));
    await hubOwner(directory, running);
    await waitFor(async () => await listens(port));
    // The same household, though both processes began again.
    expect(await rootOf(directory)).toBe(root);
    (await dialDoor(port, root)).socket.terminate();
  });

  it("keeps the household's root where no credential's name leads", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory);
    await waitFor(async () => await listens(port));
    const kept = join(directory, "credentials", ".door");
    expect(readdirSync(kept)).toEqual([HOUSEHOLD_ROOT_REF]);
    expect(await listCredentialRefs(directory)).toEqual({ valid: [], invalid: [] });
    expect(await createLocalCredentialStore(directory).getSecret(HOUSEHOLD_ROOT_REF)).toBeNull();
    for (const name of [".door", `.door/${HOUSEHOLD_ROOT_REF}`])
      await expect(createLocalCredentialStore(directory).getSecret(name)).rejects.toThrow();
  });

  it("encrypts the household's root with the credentials", async () => {
    const directory = directories.create();
    await createDoorSecretStore(directory).setSecret(HOUSEHOLD_ROOT_REF, "a root");
    const file = join(directory, "credentials", ".door", HOUSEHOLD_ROOT_REF);
    expect(readFileSync(file, "utf8")).toBe("a root");
    expect(await plainCredentialStoreWarning(directory)).toContain("1 credential is kept as plain 0600 files");
    // What a write that was interrupted leaves holds the root as it is.
    const left = join(directory, "credentials", ".door", `${HOUSEHOLD_ROOT_REF}.0123456789ab.tmp`);
    writeFileSync(left, "a root", { mode: 0o600 });
    const io = capture();
    expect(await main(["credentials", "encrypt", "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
    expect(existsSync(left)).toBe(false);
    expect(readFileSync(file, "utf8")).not.toContain("a root");
    expect(io.out() + io.err()).not.toContain(".door");
    expect(await createDoorSecretStore(directory).getSecret(HOUSEHOLD_ROOT_REF)).toBe("a root");

    // Anything else there is said, since a copy of the folder carries it.
    writeFileSync(join(directory, "credentials", ".door", "notes"), "mine", { mode: 0o600 });
    const again = capture();
    await main(["credentials", "encrypt", "--format", "json", "--data-dir", directory], { io: again.io });
    expect(JSON.parse(again.out())).toMatchObject({ unencrypted: [".door/notes"], removedTemporaries: 0 });
  });
});

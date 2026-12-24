import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEVICE_TOKEN_FILE } from "@tavi/contracts";
import { nodeScheduler, openConnection, openSocket, type Connection } from "@tavi/client/node";
import { readDiscovery, readToken } from "@tavi/runtime";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, expect, it } from "vitest";

import { openDeviceEndpoint } from "../../src/server/device-endpoint.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

const directories = temporaryDirectories({ prefix: "tavi-people-ipc-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

const caller = { personId: "operator", signInId: "sign-in-1" };

async function connect(address: { endpoint: string; sessionId: string; token: string }, client?: "bridge"): Promise<Connection> {
  const connection = await openConnection(await openSocket(address.endpoint), address, {
    scheduler: nodeScheduler,
    ...(client === undefined ? {} : { client }),
  });
  running.push(() => connection.close());
  return connection;
}

async function owner(): Promise<{ endpoint: string; sessionId: string; token: string }> {
  const directory = directories.create();
  const handle: ServeHandle = await serve(
    fixtureRuntimeOptions(directory),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    capture().io,
  );
  running.push(() => handle.shutdown("test"));
  const found = readDiscovery(directory);
  const token = readToken(directory);
  if (found === undefined || token === undefined) throw new Error("serve did not publish discovery");
  return { endpoint: found.endpoint, sessionId: found.sessionId, token };
}

it("runs nothing for a page that says it is signed in where nobody can be", async () => {
  const bridge = await connect(await owner(), "bridge");
  const asked = await bridge.request("tasks", {}, "r1", { caller });
  expect(asked).toMatchObject({ ok: false, error: { code: "SESSION_ENDED", i18n: { key: "error.people.signInEnded" } } });
  // The same page with no caller is a terminal link's, as before.
  expect(await bridge.request("tasks", {}, "r2")).toMatchObject({ ok: true });
});

it("answers the bridge's sign-in command, and refuses it to a terminal", async () => {
  const address = await owner();
  const bridge = await connect(address, "bridge");
  expect(await bridge.request("sign-in", { action: "state" }, "r3")).toMatchObject({ ok: true, result: { mode: "solo" } });
  const watch = await bridge.request("sign-in", { action: "watch" }, "r4");
  const { subscriptionId } = watch.result as { subscriptionId: string };
  expect((await bridge.request("unsubscribe", { subscriptionId }, "unwatch")).result).toEqual({ unsubscribed: true });
  expect((await bridge.request("sign-in", { action: "resolve", token: "a".repeat(43) }, "r5")).result).toEqual({});
  const entering = { action: "enter", name: "Sam", password: "a password", keep: true, device: { label: "Safari", via: "lan" } };
  expect(await bridge.request("sign-in", entering, "r6")).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

  expect((await bridge.request("sign-in", { action: "end", signInId: "sign-in-1" }, "end")).result).toEqual({});
  expect(await bridge.request("people", { action: "me" }, "me")).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

  const terminal = await connect(address);
  expect(await terminal.request("sign-in", { action: "state" }, "r7")).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
});

it("takes no caller on a device's endpoint, whatever its hello said", async () => {
  const directory = directories.create();
  const folder = join(directory, "device");
  const ran: string[] = [];
  const endpoint = await openDeviceEndpoint({
    directory: folder,
    dataDirectory: directory,
    ownership: { dataDirectory: directory, sessionId: "owner-session", released: false },
    sessionId: "owner-session",
    startedAt: "2026-12-02T00:00:00.000Z",
    onRequest: async ({ command }) => {
      ran.push(command);
      return { ok: true };
    },
  });
  running.push(() => endpoint.server.close());
  const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
  const device = await connect({ endpoint: endpoint.endpoint, sessionId: "owner-session", token }, "bridge");
  const status = { action: "status" };
  expect(await device.request("device", status, "r8", { caller })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
  expect(ran).toEqual([]);
  expect(await device.request("device", status, "r9")).toMatchObject({ ok: true });
});

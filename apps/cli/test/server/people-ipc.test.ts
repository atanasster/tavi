import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEVICE_TOKEN_FILE, type IpcCaller, type PeopleRepositoryPort, type SignInEnterResult } from "@tavi/contracts";
import { nodeScheduler, openConnection, openSocket, type Connection } from "@tavi/client/node";
import { readDiscovery, readToken } from "@tavi/runtime";
import { capture, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { openDeviceEndpoint } from "../../src/server/device-endpoint.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { SqliteStore } from "../support/database-fixture.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

const directories = temporaryDirectories({ prefix: "tavi-people-ipc-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

const PASSWORD = "three small green boats";
let requests = 0;

interface Address {
  readonly endpoint: string;
  readonly sessionId: string;
  readonly token: string;
}

async function connect(address: Address, client?: "bridge") {
  const connection: Connection = await openConnection(await openSocket(address.endpoint), address, {
    scheduler: nodeScheduler,
    ...(client === undefined ? {} : { client }),
  });
  running.push(() => connection.close());
  return {
    connection,
    ask: async (command: string, payload: unknown, caller?: IpcCaller) =>
      await connection.request(command, payload, `r${String((requests += 1))}`, caller === undefined ? {} : { caller }),
  };
}

async function owner(prepare?: (people: PeopleRepositoryPort) => Promise<unknown>): Promise<Address> {
  const directory = directories.create();
  if (prepare !== undefined) {
    const store = await SqliteStore.open({ databasePath: join(directory, "tavi.sqlite") });
    await prepare(store.repositories.people);
    await store.close();
  }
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

/** An owner whose main admin has a password, a terminal and the bridge attached to it, and a way to sign in. */
async function hub(prepare?: Parameters<typeof owner>[0]) {
  const address = await owner(prepare);
  const terminal = await connect(address);
  const bridge = await connect(address, "bridge");
  expect(await terminal.ask("people", { action: "set-password", name: "admin", next: PASSWORD })).toMatchObject({ ok: true });
  const signIn = async (label: string, name = "Admin") => {
    const entered = await bridge.ask("sign-in", {
      action: "enter",
      name,
      password: PASSWORD,
      keep: true,
      device: { label, via: "lan" },
    });
    expect(entered).toMatchObject({ ok: true });
    const { token, signIn: made } = entered.result as SignInEnterResult;
    return { token, caller: { personId: made.personId, signInId: made.signInId } };
  };
  return { terminal, bridge, signIn };
}

const refusedWith = (key: string, code: string) => ({ ok: false, error: { code, i18n: { key: `error.people.${key}` } } });

describe("before anyone has a password", () => {
  it("runs nothing for a page that says it is signed in, and says there is nothing to sign in to", async () => {
    const { ask } = await connect(await owner(), "bridge");
    const caller = { personId: "operator", signInId: "sign-in-1" };
    expect(await ask("tasks", {}, caller)).toMatchObject(refusedWith("signInEnded", "SESSION_ENDED"));
    // The same page with no caller is a terminal link's.
    expect(await ask("tasks", {})).toMatchObject({ ok: true });
    expect(await ask("sign-in", { action: "state" })).toMatchObject({ result: { mode: "solo" } });
    expect((await ask("sign-in", { action: "resolve", token: "a".repeat(43) })).result).toEqual({});
    expect((await ask("sign-in", { action: "end", signInId: "sign-in-1" })).result).toEqual({});
    expect(await ask("people", { action: "me" })).toMatchObject({ result: { person: { name: "Admin", role: "admin", primary: true } } });
  });

  it("takes a sign-in command from the bridge only, and a password for somebody else from a terminal only", async () => {
    const address = await owner();
    const [terminal, bridge] = [await connect(address), await connect(address, "bridge")];
    expect(await terminal.ask("sign-in", { action: "state" })).toMatchObject(refusedWith("bridgeOnly", "NOT_AUTHORIZED"));
    const set = { action: "set-password", name: "Admin", next: PASSWORD };
    expect(await bridge.ask("people", set)).toMatchObject(refusedWith("terminalOnly", "NOT_AUTHORIZED"));
    expect(await terminal.ask("people", { ...set, name: "Nobody" })).toMatchObject(refusedWith("personNotFound", "NOT_FOUND"));
    expect(await terminal.ask("people", { ...set, next: "short" })).toMatchObject(refusedWith("passwordTooShort", "INVALID_INPUT"));
    expect(await terminal.ask("people", { ...set, next: "Admin2026" })).toMatchObject(refusedWith("passwordTooCommon", "INVALID_INPUT"));
    expect(await terminal.ask("people", { ...set, next: "a b ".repeat(40) })).toMatchObject(
      refusedWith("passwordTooLong", "INVALID_INPUT"),
    );
  });
});

describe("signed in", () => {
  it("runs a page's requests as its person until the sign-in ends, and tells the bridge then", async () => {
    const { bridge, signIn } = await hub();
    expect(await bridge.ask("sign-in", { action: "state" })).toMatchObject({ result: { mode: "hub" } });
    const told: string[] = [];
    bridge.connection.onSignInEnded((ended) => told.push(ended.signInId));
    const watch = (await bridge.ask("sign-in", { action: "watch" })).result as { subscriptionId: string };
    const [phone, laptop] = [await signIn("Safari on iPhone"), await signIn("Firefox on Linux")];

    expect(await bridge.ask("sign-in", { action: "resolve", token: phone.token })).toMatchObject({
      result: { signIn: { signInId: phone.caller.signInId, personId: "operator", name: "Admin" } },
    });
    expect(await bridge.ask("tasks", {}, phone.caller)).toMatchObject({ ok: true });
    expect(await bridge.ask("tasks", {}, { ...phone.caller, personId: "somebody" })).toMatchObject({ error: { code: "SESSION_ENDED" } });

    const listed = await bridge.ask("people", { action: "sign-ins" }, laptop.caller);
    expect(listed).toMatchObject({ result: { current: laptop.caller.signInId } });
    const { signIns } = listed.result as { signIns: { label: string }[] };
    expect(signIns.map((one) => one.label).sort()).toEqual(["Firefox on Linux", "Safari on iPhone"]);

    // Signed out from the other device.
    const end = { action: "end-sign-in", signInId: phone.caller.signInId };
    expect(await bridge.ask("people", end, laptop.caller)).toMatchObject({ ok: true });
    await waitFor(() => told.length === 1);
    expect(told).toEqual([phone.caller.signInId]);
    expect(await bridge.ask("tasks", {}, phone.caller)).toMatchObject({ error: { code: "SESSION_ENDED" } });
    expect(await bridge.ask("people", end, laptop.caller)).toMatchObject(refusedWith("deviceNotFound", "NOT_FOUND"));

    // A watch given up hears nothing more.
    expect((await bridge.ask("unsubscribe", watch)).result).toEqual({ unsubscribed: true });
    await bridge.ask("sign-in", { action: "end", signInId: laptop.caller.signInId });
    expect(await bridge.ask("tasks", {}, laptop.caller)).toMatchObject({ error: { code: "SESSION_ENDED" } });
    expect(told).toHaveLength(1);
  });

  it("lets a person see and end only their own devices, and gives no password to somebody without an account", async () => {
    const { terminal, bridge, signIn } = await hub(async (people) => {
      const add = { workspaceId: "default", role: "member", now: "2026-03-01T00:00:00.000Z" } as const;
      await people.add({ ...add, principalId: "p-sam", name: "Sam", state: "active" });
      await people.add({ ...add, principalId: "p-leo", name: "Leo", state: "no-sign-in" });
    });
    const set = { action: "set-password", name: "Sam", next: PASSWORD };
    expect(await terminal.ask("people", { ...set, name: "Leo" })).toMatchObject(refusedWith("noAccountYet", "CONFLICT"));
    expect(await terminal.ask("people", set)).toMatchObject({ ok: true });
    const [admin, sam] = [await signIn("Laptop"), await signIn("Phone", "Sam")];
    expect(await bridge.ask("people", { action: "me" }, sam.caller)).toMatchObject({ result: { person: { name: "Sam", role: "member" } } });
    expect(await bridge.ask("people", { action: "sign-ins" }, sam.caller)).toMatchObject({ result: { signIns: [{ label: "Phone" }] } });
    const end = { action: "end-sign-in", signInId: admin.caller.signInId };
    expect(await bridge.ask("people", end, sam.caller)).toMatchObject(refusedWith("deviceNotFound", "NOT_FOUND"));
    expect(await bridge.ask("tasks", {}, admin.caller)).toMatchObject({ ok: true });
    // Nor is one person's sign-in another's.
    expect(await bridge.ask("tasks", {}, { ...admin.caller, personId: "p-sam" })).toMatchObject({ error: { code: "SESSION_ENDED" } });
  });

  it("changes the password of whoever knows the present one, and signs the other devices out", async () => {
    const { bridge, signIn } = await hub();
    const [phone, laptop] = [await signIn("Phone"), await signIn("Laptop")];
    const change = { action: "password", current: PASSWORD, next: "four wooden garden chairs" };
    expect(await bridge.ask("people", { ...change, next: "password1" }, laptop.caller)).toMatchObject(
      refusedWith("passwordTooCommon", "INVALID_INPUT"),
    );
    expect(await bridge.ask("people", change, laptop.caller)).toMatchObject({ ok: true });
    expect(await bridge.ask("tasks", {}, laptop.caller)).toMatchObject({ ok: true });
    expect(await bridge.ask("tasks", {}, phone.caller)).toMatchObject({ error: { code: "SESSION_ENDED" } });

    expect(await bridge.ask("people", change, laptop.caller)).toMatchObject(refusedWith("wrongCurrentPassword", "NOT_AUTHORIZED"));
    const waiting = await bridge.ask("people", change, laptop.caller);
    expect(waiting).toMatchObject(refusedWith("wait", "RATE_LIMITED"));
    expect(waiting.error?.details?.["retryAfterMs"]).toBeGreaterThan(0);
  });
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
  const { ask } = await connect({ endpoint: endpoint.endpoint, sessionId: "owner-session", token }, "bridge");
  const caller = { personId: "operator", signInId: "sign-in-1" };
  expect(await ask("device", { action: "status" }, caller)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
  expect(ran).toEqual([]);
  expect(await ask("device", { action: "status" })).toMatchObject({ ok: true });
});

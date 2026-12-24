import type { HubPayload, HubStatus } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { openHub, type Hub } from "../../src/features/hub/owner.js";
import { hostCaller, type Caller } from "../../src/features/people/caller.js";
import { openSignIns } from "../../src/features/people/sign-ins.js";
import { SqliteStore } from "../support/database-fixture.js";
import { PASSWORD } from "../support/hub-owner.js";

const NOW = "2026-03-01T08:00:00.000Z";
const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0).reverse()) stop();
});

/** The main admin's Tavi on a computer whose one address the test moves. */
async function household() {
  const store = await SqliteStore.open({ databasePath: ":memory:" });
  const { people } = store.repositories;
  const signIns = await openSignIns({
    people,
    workspaceId: "default",
    now: () => Date.parse(NOW),
    newId: (() => {
      let ids = 0;
      return () => `s${String((ids += 1))}`;
    })(),
    onError: () => undefined,
  });
  running.push(signIns.close);
  let address = "192.168.1.20";
  let listable = true;
  const errors: string[] = [];
  const open = async (): Promise<Hub> => {
    const hub = await openHub({
      settings: { get: async (key) => await store.getMeta(key), set: async (key, value) => await store.setMeta(key, value, NOW) },
      people,
      workspaceId: "default",
      signIns,
      onError: (message) => errors.push(message),
      host: {
        interfaces: () => {
          if (!listable) throw new Error("uv_interface_addresses returned Unknown system error 1");
          return { en0: [{ address, internal: false } as never] };
        },
        hostname: () => "study",
      },
      lookEveryMs: 5,
    });
    running.push(hub.close);
    return hub;
  };
  const hub = await open();
  const ask = async (payload: HubPayload, from: Caller = hostCaller(false), to = hub) => await to.command(payload, from);
  const statusOf = async (payload: HubPayload): Promise<HubStatus> => {
    const answer = await ask(payload);
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result;
  };
  const signIn = async (name = "Admin") =>
    await signIns.enter({ name, password: PASSWORD, keep: true, device: { label: "Safari on iPhone", via: "lan" } });
  return {
    store,
    people,
    signIns,
    hub,
    open,
    ask,
    statusOf,
    signIn,
    errors,
    move: (to: string) => (address = to),
    list: (can: boolean) => (listable = can),
  };
}

describe("the hub's settings", () => {
  it("starts off, turns on at this computer's addresses, and is still on after a restart", async () => {
    const { hub, open, statusOf } = await household();
    expect(hub.state()).toEqual({ mode: "solo", revision: 0 });
    expect(await statusOf({ action: "status" })).toEqual({
      mode: "solo",
      chosen: false,
      port: 8790,
      listen: "auto",
      urls: [],
      open: [],
      followed: false,
      admin: { name: "Admin", hasPassword: false },
    });
    expect(await statusOf({ action: "on", name: "Ana", password: PASSWORD, port: 8800 })).toEqual({
      mode: "hub",
      chosen: true,
      port: 8800,
      listen: "auto",
      urls: ["http://192.168.1.20:8800", "http://study.local:8800"],
      open: [],
      followed: false,
      admin: { name: "Ana", hasPassword: true },
    });
    const reach = { port: 8800, addresses: ["192.168.1.20"], names: ["study.local"] };
    expect(hub.state()).toEqual({ mode: "hub", revision: 1, reach });
    expect((await open()).state()).toEqual({ mode: "hub", revision: 0, reach });
  });

  it("does not turn on before the main admin has a password, or with one that will not do", async () => {
    const { hub, ask, people } = await household();
    expect(await ask({ action: "on" })).toMatchObject({ error: { i18n: { key: "error.hub.passwordNeeded", params: { name: "Admin" } } } });
    expect(await ask({ action: "on", name: "Ana", password: "short" })).toMatchObject({
      error: { i18n: { key: "error.people.passwordTooShort" } },
    });
    expect(hub.mode()).toBe("solo");
    // Refused as a whole: the name is as it was.
    expect((await people.get("default", "operator"))?.name).toBe("Admin");
  });

  it("listens at the addresses named, and at none the internet reaches", async () => {
    const { hub, ask, statusOf } = await household();
    expect(await ask({ action: "on", password: PASSWORD, listen: ["192.168.1.20", "203.0.113.9"] })).toMatchObject({
      error: { i18n: { key: "error.hub.notPrivate", params: { address: "203.0.113.9" } } },
    });
    expect(hub.mode()).toBe("solo");
    expect((await statusOf({ action: "on", password: PASSWORD, listen: ["10.0.0.7"] })).urls[0]).toBe("http://10.0.0.7:8790");
    // On again with nothing said keeps what was chosen.
    expect(await statusOf({ action: "on" })).toMatchObject({ listen: ["10.0.0.7"] });
    expect(await statusOf({ action: "on", listen: "auto" })).toMatchObject({ listen: "auto" });
  });

  it("goes off with everybody signed out, and keeps the accounts", async () => {
    const { hub, signIns, signIn, statusOf } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    const entered = await signIn();
    if (entered.kind !== "in") throw new Error(entered.kind);
    const ended: string[] = [];
    signIns.onEnded((id) => ended.push(id));
    expect(await statusOf({ action: "off" })).toMatchObject({ mode: "solo", urls: [], admin: { hasPassword: true } });
    expect(ended).toEqual([entered.result.signIn.signInId]);
    expect(hub.state()).toEqual({ mode: "solo", revision: 2 });
    // Nothing changes when it is off already.
    await statusOf({ action: "off" });
    expect(hub.state().revision).toBe(2);
    expect(await statusOf({ action: "on" })).toMatchObject({ mode: "hub" });
  });

  it("signs everybody out when it is asked again after that failed half way", async () => {
    const { ask, signIns, signIn, statusOf } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    const entered = await signIn();
    if (entered.kind !== "in") throw new Error(entered.kind);
    const { endAll } = signIns;
    Object.assign(signIns, { endAll: () => Promise.reject(new Error("the disk is full")) });
    await expect(ask({ action: "off" })).rejects.toThrow("the disk is full");
    Object.assign(signIns, { endAll });
    const ended: string[] = [];
    signIns.onEnded((id) => ended.push(id));
    expect(await statusOf({ action: "off" })).toMatchObject({ mode: "solo" });
    expect(ended).toEqual([entered.result.signIn.signInId]);
  });

  it("holds without this computer's addresses where they cannot be listed, and finds them once they can", async () => {
    const { hub, open, statusOf, errors, list } = await household();
    list(false);
    // Off, it never asks for them.
    expect((await open()).state()).toEqual({ mode: "solo", revision: 0 });
    expect(errors).toEqual([]);
    expect(await statusOf({ action: "on", password: PASSWORD })).toMatchObject({ mode: "hub", urls: [] });
    list(true);
    await waitFor(() => hub.state().reach?.addresses.length === 1);
    // Said once, however often it was looked at.
    expect(errors).toEqual(["could not list this computer's network addresses"]);
  });

  it("remembers that one person said it is theirs alone, and what a home is called", async () => {
    const { hub, open, statusOf } = await household();
    expect(await statusOf({ action: "off" })).toMatchObject({ mode: "solo", chosen: true });
    // Nothing a bridge goes by changed.
    expect(hub.state()).toEqual({ mode: "solo", revision: 0 });
    expect(await statusOf({ action: "on", password: PASSWORD, home: "The Hill" })).toMatchObject({ home: "The Hill" });
    expect(hub.state()).toMatchObject({ home: "The Hill" });
    expect((await open()).state()).toMatchObject({ mode: "hub", home: "The Hill" });
    await statusOf({ action: "off" });
    expect(hub.state()).toEqual({ mode: "solo", revision: 2 });
    expect(await statusOf({ action: "on" })).toMatchObject({ home: "The Hill" });
  });

  it("is the terminal's to change, or a page's opened from its link: nobody signed in may ask", async () => {
    const { ask } = await household();
    const signedIn: Caller = { via: "sign-in", signInId: "s1", principalId: "operator", name: "Admin", role: "admin", primary: true };
    const refused = { ok: false, error: { code: "NOT_AUTHORIZED", i18n: { key: "error.people.terminalOnly" } } };
    for (const action of ["status", "on", "off"] as const) {
      expect(await ask({ action }, signedIn)).toMatchObject(refused);
    }
    const page = hostCaller(true);
    expect(await ask({ action: "status" }, page)).toMatchObject({ ok: true });
    expect(await ask({ action: "on", name: "Ana", password: PASSWORD }, page)).toMatchObject({ ok: true, result: { mode: "hub" } });
    // The first password only: another in its place is the terminal's.
    expect(await ask({ action: "on", password: "four large red trains" }, page)).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED", i18n: { key: "error.hub.hasPassword" } },
    });
    expect(await ask({ action: "off" }, page)).toMatchObject({ ok: true });
    expect(await ask({ action: "on" }, page)).toMatchObject({ ok: true, result: { mode: "hub", admin: { name: "Ana" } } });
  });
});

describe("the bridges that follow the hub", () => {
  it("are told of a change, and turning it on answers once they have acted on it", async () => {
    const { hub, statusOf } = await household();
    const bridge = hub.attach(() => {
      const { revision, reach } = hub.state();
      setTimeout(() => bridge.served(revision, reach === undefined ? [] : [`http://192.168.1.20:${String(reach.port)}`]), 20);
    });
    bridge.served(0, []);
    // One that never said where it answers holds nothing up.
    hub.attach(() => undefined);
    expect((await statusOf({ action: "on", password: PASSWORD })).open).toEqual(["http://192.168.1.20:8790"]);
    expect((await statusOf({ action: "off" })).open).toEqual([]);
    await statusOf({ action: "on" });
    expect((await statusOf({ action: "status" })).followed).toBe(true);
    bridge.gone();
    expect(await statusOf({ action: "status" })).toMatchObject({ open: [], followed: false });
  });

  it("are told when this computer's address changed, while the hub is on", async () => {
    const { hub, statusOf, move } = await household();
    let told = 0;
    hub.attach(() => (told += 1));
    move("192.168.7.2");
    await statusOf({ action: "on", password: PASSWORD });
    expect(told).toBe(1);
    move("10.0.0.7");
    await waitFor(() => told === 2);
    expect(hub.state().reach?.addresses).toEqual(["10.0.0.7"]);
  });
});

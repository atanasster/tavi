import { HubReachSchema, type HubPayload, type HubStatus } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { openHub, type Hub } from "../../src/features/hub/owner.js";
import type { Tailscale, TailscaleRefusal } from "../../src/features/hub/tailscale.js";
import { hostCaller, type Caller } from "../../src/features/people/caller.js";
import { openSignIns } from "../../src/features/people/sign-ins.js";
import { SqliteStore } from "../support/database-fixture.js";
import { PASSWORD } from "../support/hub-owner.js";

const NOW = "2026-03-01T08:00:00.000Z";
const TAILNET_URL = "https://study.example-tailnet.ts.net";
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
  /** What Tailscale serves, as `port url`; it refuses while `refusal` is set. */
  const tailnet: { served: string[]; refusal: TailscaleRefusal | undefined; answers?: Promise<void> } = {
    served: [],
    refusal: undefined,
  };
  const tailscale: Tailscale = {
    serve: async (port, before = port) => {
      if (tailnet.refusal !== undefined) return tailnet.refusal;
      if (!tailnet.served.every((one) => one === `${String(before)} ${TAILNET_URL}`)) return { why: "taken", url: TAILNET_URL };
      tailnet.served = [`${String(port)} ${TAILNET_URL}`];
      return { url: TAILNET_URL };
    },
    stop: async (port) => {
      await tailnet.answers;
      if (tailnet.refusal === undefined) tailnet.served = tailnet.served.filter((one) => one !== `${String(port)} ${TAILNET_URL}`);
      return tailnet.refusal;
    },
  };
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
      tailscale,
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
    tailnet,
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
    // Made as it is first turned on, and the same from then on.
    const { server } = hub.state();
    expect(server).toMatch(/^[0-9a-f]{16}$/);
    expect(hub.state()).toEqual({ mode: "hub", revision: 1, reach, server });
    expect((await open()).state()).toEqual({ mode: "hub", revision: 0, reach, server });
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

  it("is the terminal's to turn on, or a page's opened from its link: an admin signed in sees it, and closes it", async () => {
    const { ask, signIn } = await household();
    let signInId = "none";
    const signedIn = (role: "admin" | "member"): Caller => ({
      via: "sign-in",
      signInId,
      principalId: "operator",
      name: "Admin",
      role,
      primary: role === "admin",
    });
    const refused = { ok: false, error: { code: "NOT_AUTHORIZED", i18n: { key: "error.people.terminalOnly" } } };
    expect(await ask({ action: "on", password: PASSWORD }, signedIn("admin"))).toMatchObject(refused);
    for (const payload of [{ action: "status" }, { action: "on" }, { action: "off" }, { action: "tailscale", on: false }] as const)
      expect(await ask(payload, signedIn("member"))).toMatchObject(refused);
    const page = hostCaller(true);
    expect(await ask({ action: "status" }, page)).toMatchObject({ ok: true });
    expect(await ask({ action: "on", name: "Ana", password: PASSWORD }, page)).toMatchObject({ ok: true, result: { mode: "hub" } });
    const entered = await signIn("Ana");
    if (entered.kind !== "in") throw new Error(entered.kind);
    signInId = entered.result.signIn.signInId;
    for (const action of ["status", "off"] as const) expect(await ask({ action }, signedIn("admin"))).toMatchObject({ ok: true });
    expect(await ask({ action: "on" }, page)).toMatchObject({ ok: true, result: { mode: "hub" } });
    // The first password only: another in its place is the terminal's.
    expect(await ask({ action: "on", password: "four large red trains" }, page)).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED", i18n: { key: "error.hub.hasPassword" } },
    });
    expect(await ask({ action: "off" }, page)).toMatchObject({ ok: true });
    expect(await ask({ action: "on" }, page)).toMatchObject({ ok: true, result: { mode: "hub", admin: { name: "Ana" } } });
  });
});

describe("the hub over Tailscale", () => {
  it("answers at the tailnet's name too, first of its addresses, and is still there after a restart", async () => {
    const { hub, open, statusOf, tailnet } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    expect(await statusOf({ action: "tailscale", on: true })).toMatchObject({
      tailscale: TAILNET_URL,
      urls: [TAILNET_URL, "http://192.168.1.20:8790", "http://study.local:8790"],
    });
    expect(tailnet.served).toEqual([`8790 ${TAILNET_URL}`]);
    expect(hub.state().reach?.urls).toEqual([TAILNET_URL]);
    expect((await open()).state().reach?.urls).toEqual([TAILNET_URL]);
    // It moves with the hub's port.
    expect(await statusOf({ action: "on", port: 8800 })).toMatchObject({ tailscale: TAILNET_URL });
    expect(tailnet.served).toEqual([`8800 ${TAILNET_URL}`]);
    const off = await statusOf({ action: "tailscale", on: false });
    expect(off.tailscale).toBeUndefined();
    expect(off.urls).toEqual(["http://192.168.1.20:8800", "http://study.local:8800"]);
    expect(tailnet.served).toEqual([]);
  });

  it("goes off with the hub, which nothing Tailscale says keeps on", async () => {
    const { hub, open, statusOf, tailnet, errors } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    await statusOf({ action: "tailscale", on: true });
    await statusOf({ action: "off" });
    expect(tailnet.served).toEqual([]);
    expect((await statusOf({ action: "on" })).tailscale).toBeUndefined();
    await statusOf({ action: "tailscale", on: true });
    tailnet.refusal = { why: "denied" };
    expect(await statusOf({ action: "off" })).toMatchObject({ mode: "solo", urls: [] });
    expect(errors).toEqual(["could not take Tavi's address down from Tailscale"]);
    expect(hub.state().reach).toBeUndefined();
    expect((await (await open()).command({ action: "on" }, hostCaller(false))).ok).toBe(true);
  });

  it("closes the hub and signs everybody out before it asks Tailscale for anything", async () => {
    const { ask, hub, statusOf, tailnet } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    await statusOf({ action: "tailscale", on: true });
    let answer = (): void => undefined;
    tailnet.answers = new Promise((resolve) => (answer = resolve));
    const off = ask({ action: "off" });
    await waitFor(() => hub.mode() === "solo");
    expect(hub.state().reach).toBeUndefined();
    answer();
    expect(await off).toMatchObject({ ok: true });
    expect(tailnet.served).toEqual([]);
  });

  it("still knows for its own what it could not take down, after a restart too", async () => {
    const { open, statusOf, tailnet } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    await statusOf({ action: "tailscale", on: true });
    // Nobody is signed in to Tailscale: what it holds comes back with them.
    tailnet.refusal = { why: "signedOut" };
    expect((await statusOf({ action: "tailscale", on: false })).tailscale).toBeUndefined();
    expect(tailnet.served).toEqual([`8790 ${TAILNET_URL}`]);
    tailnet.refusal = undefined;
    const again = await open();
    const ask = async (payload: HubPayload) => await again.command(payload, hostCaller(false));
    expect(await ask({ action: "on", port: 8800 })).toMatchObject({ ok: true });
    expect(await ask({ action: "tailscale", on: true })).toMatchObject({ result: { tailscale: TAILNET_URL } });
    expect(tailnet.served).toEqual([`8800 ${TAILNET_URL}`]);
    tailnet.refusal = { why: "signedOut" };
    await ask({ action: "tailscale", on: false });
    tailnet.refusal = undefined;
    await ask({ action: "tailscale", on: false });
    expect(tailnet.served).toEqual([]);
  });

  it("carries out nothing for an admin whose sign-in ended while it waited its turn", async () => {
    const { ask, hub, signIn, signIns, statusOf, tailnet } = await household();
    await statusOf({ action: "on", password: PASSWORD });
    await statusOf({ action: "tailscale", on: true });
    const entered = await signIn();
    if (entered.kind !== "in") throw new Error(entered.kind);
    const { signInId, personId } = entered.result.signIn;
    let answer = (): void => {};
    tailnet.answers = new Promise<void>((resolve) => (answer = resolve));
    const earlier = ask({ action: "tailscale", on: false });
    const waiting = ask(
      { action: "off" },
      { via: "sign-in", signInId, principalId: personId, name: "Admin", role: "admin", primary: true },
    );
    await signIns.end(signInId);
    answer();
    expect(await earlier).toMatchObject({ ok: true });
    expect(await waiting).toMatchObject({ ok: false, error: { code: "SESSION_ENDED" } });
    expect(hub.mode()).toBe("hub");
  });

  it("says what to do when Tailscale does not serve it, and changes nothing", async () => {
    const { ask, hub, statusOf, tailnet } = await household();
    expect(await ask({ action: "tailscale", on: true })).toMatchObject({ error: { i18n: { key: "error.hub.tailscaleNeedsHub" } } });
    await statusOf({ action: "on", password: PASSWORD });
    for (const [refusal, key] of [
      [{ why: "missing" }, "tailscaleMissing"],
      [{ why: "signedOut" }, "tailscaleSignedOut"],
      [{ why: "noHttps" }, "tailscaleNoHttps"],
      [{ why: "denied" }, "tailscaleDenied"],
      [{ why: "taken", url: TAILNET_URL }, "tailscaleTaken"],
      [{ why: "funnel", url: TAILNET_URL }, "tailscaleFunnel"],
      [{ why: "failed", said: "no daemon" }, "tailscaleFailed"],
    ] as const) {
      tailnet.refusal = refusal;
      const said = await ask({ action: "tailscale", on: true });
      const code = { taken: "CONFLICT", funnel: "CONFLICT", failed: "UNAVAILABLE" }[refusal.why as string] ?? "NOT_CONFIGURED";
      expect(said).toMatchObject({ ok: false, error: { code, i18n: { key: expect.stringContaining(`error.hub.${key}`) } } });
    }
    expect(hub.state().reach?.urls).toBeUndefined();
    // The hub's port changes all the same when only the tailnet's address cannot follow.
    tailnet.refusal = undefined;
    await statusOf({ action: "tailscale", on: true });
    tailnet.refusal = { why: "denied" };
    expect(await ask({ action: "on", port: 8800 })).toMatchObject({
      error: { i18n: { key: "error.hub.tailscaleLeft", params: { port: "8800" } } },
    });
    const after = await statusOf({ action: "status" });
    expect(after.port).toBe(8800);
    expect(after.tailscale).toBeUndefined();
    // Taken down where the program is gone: nothing is served there to take down.
    tailnet.refusal = undefined;
    await statusOf({ action: "tailscale", on: true });
    tailnet.refusal = { why: "missing" };
    expect((await statusOf({ action: "tailscale", on: false })).tailscale).toBeUndefined();
  });
});

describe("the hub behind the household's own proxy", () => {
  const PUBLIC_URL = "https://tavi.example.com";
  const HERE = ["127.0.0.1", "::1"];

  it("answers at its address first, believing the proxy named or one on this computer", async () => {
    const { hub, open, statusOf } = await household();
    const on = await statusOf({ action: "on", password: PASSWORD, publicUrl: PUBLIC_URL });
    expect(on).toMatchObject({ publicUrl: PUBLIC_URL });
    expect(on.trustedProxies).toBeUndefined();
    expect(on.urls).toEqual([PUBLIC_URL, "http://192.168.1.20:8790", "http://study.local:8790"]);
    expect(hub.state().reach).toMatchObject({ urls: [PUBLIC_URL], proxies: HERE });
    const trustedProxies = ["192.168.1.5", "10.1.0.0/16"];
    expect(await statusOf({ action: "on", trustedProxies })).toMatchObject({ publicUrl: PUBLIC_URL, trustedProxies });
    expect(hub.state().reach?.proxies).toEqual(trustedProxies);
    expect((await open()).state().reach).toMatchObject({ urls: [PUBLIC_URL], proxies: trustedProxies });
    // Tailscale is on this computer.
    await statusOf({ action: "tailscale", on: true });
    expect(hub.state().reach).toMatchObject({ urls: [PUBLIC_URL, TAILNET_URL], proxies: [...HERE, ...trustedProxies] });
    const many = Array.from({ length: 64 }, (_, index) => `10.0.0.${String(index)}`);
    await statusOf({ action: "on", trustedProxies: many });
    expect(HubReachSchema.safeParse(hub.state().reach).success).toBe(true);
    await statusOf({ action: "tailscale", on: false });
    // Off, nothing answers there; on again it is where it was.
    expect((await statusOf({ action: "off" })).publicUrl).toBeUndefined();
    expect(await statusOf({ action: "on" })).toMatchObject({ publicUrl: PUBLIC_URL, trustedProxies: many });
    // With no address in front of it nobody's word is taken.
    const off = await statusOf({ action: "on", publicUrl: "" });
    expect(off.publicUrl).toBeUndefined();
    expect(hub.state().reach).toEqual({ port: 8790, addresses: ["192.168.1.20"], names: ["study.local"] });
  });

  it("takes no proxy that is no address", async () => {
    const { ask, hub } = await household();
    for (const value of ["10.0.0.0/99", "::ffff:192.168.1.0/120"])
      expect(await ask({ action: "on", password: PASSWORD, publicUrl: PUBLIC_URL, trustedProxies: [value] })).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT", i18n: { key: "error.channels.notAnAddress", params: { value } } },
      });
    expect(hub.mode()).toBe("solo");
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

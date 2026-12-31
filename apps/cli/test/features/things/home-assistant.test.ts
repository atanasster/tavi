import { coreEnglish } from "@tavi/contracts/locales/core";
import type { ScriptedHomeAssistant } from "@tavi/test-support/home-assistant";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createHomeAssistantKey,
  homeAssistantAddress,
  HomeAssistantSignIns,
  isHomeAssistant,
} from "../../../src/features/things/home-assistant.js";
import { heldSensors, withHomeAssistant } from "../../support/home-assistant.js";
import { keptInMemory } from "../../support/secrets.js";

/** How a person lets Tavi in at the home's own Home Assistant, and how it stays let in. */

const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});
const ORIGIN = "https://hub.home.arpa:9443";
const MINUTE = 60_000;

async function at() {
  const ha = await withHomeAssistant(heldSensors({}), ends);
  const clock = { nowMs: 1_000_000 };
  const now = (): number => clock.nowMs;
  const { secrets, stored } = keptInMemory();
  const fetch = vi.fn(globalThis.fetch);
  const key = createHomeAssistantKey({ secrets, now, fetch });
  const warned: unknown[] = [];
  const signIns = new HomeAssistantSignIns(now, (message, fields) => void warned.push([message, fields]));
  const begin = () => signIns.begin(ha.url, ORIGIN, coreEnglish, async (code, clientId) => await key.take(ha.url, clientId, code));
  const comesBack = async (page: string | undefined) => {
    const said = new URL(ha.signIn(page ?? "")).searchParams;
    return await signIns.callback({ state: said.get("state") ?? "", code: said.get("code") ?? "" });
  };
  const asks = () => fetch.mock.calls.map(([url]) => String(url).slice(ha.url.length));
  return { ha, clock, stored, key, signIns, begin, comesBack, fetch, asks, warned };
}
type At = Awaited<ReturnType<typeof at>>;
const signedIn = async (): Promise<At> => {
  const its = await at();
  await its.comesBack(its.begin().page);
  return its;
};

describe("a sign-in at Home Assistant", () => {
  it("is on its own page, comes back to Tavi's, and keeps what it answered with", async () => {
    const { ha, begin, comesBack, signIns, key, stored } = await at();
    expect(signIns.look()).toEqual({ how: "none" });
    const { how, page = "" } = begin();
    expect(how).toBe("waiting");
    const url = new URL(page);
    expect(`${url.origin}${url.pathname}`).toBe(`${ha.url}/auth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      ...{ response_type: "code", client_id: `${ORIGIN}/`, redirect_uri: `${ORIGIN}/oauth/callback` },
    });
    expect(await comesBack(page)).toMatchObject({ ok: true });
    expect(signIns.look()).toEqual({ how: "done" });
    expect(await key.token(ha.url)).toEqual(expect.any(String));
    // What opens it for half an hour is written down nowhere.
    expect([...stored.values()].join()).not.toContain(await key.token(ha.url));
  });

  it("is used once, by whoever has its state, and only for so long", async () => {
    const { begin, comesBack, signIns, clock, stored } = await at();
    const { page: before } = begin();
    const { page } = begin();
    // The one before was given up.
    expect(signIns.owns(new URL(before ?? "").searchParams.get("state") ?? "")).toBe(false);
    expect(await comesBack(before)).toMatchObject({ ok: false });
    expect(await comesBack(page)).toMatchObject({ ok: true });
    expect(await comesBack(page)).toMatchObject({ ok: false });
    expect(signIns.look()).toEqual({ how: "done" });
    stored.clear();
    const late = begin().page;
    clock.nowMs += 11 * MINUTE;
    expect(signIns.look()).toEqual({ how: "failed", why: "late" });
    expect(await comesBack(late)).toMatchObject({ ok: false });
    expect(stored.size).toBe(0);
  });

  it("says why it did not let Tavi in", async () => {
    const { begin, signIns, warned } = await at();
    const back = async (more: { code?: string; error?: string }) => {
      const state = new URL(begin().page ?? "").searchParams.get("state") ?? "";
      const { message } = await signIns.callback({ state, ...more });
      return [message, signIns.look()];
    };
    expect(await back({ error: "access_denied" })).toEqual([expect.stringContaining("did not let"), { how: "failed", why: "refused" }]);
    expect(await back({ code: "made-up" })).toEqual([expect.any(String), { how: "failed", why: "failed" }]);
    // What happened is written down, and nothing that opens anything.
    expect(warned).toEqual([["a sign-in at the home's Home Assistant failed", { error: expect.any(String) }]]);
    expect(JSON.stringify(warned)).not.toContain("made-up");
  });

  it("goes nowhere but to a page's own address", () => {
    const signIns = new HomeAssistantSignIns(
      () => 0,
      () => undefined,
    );
    for (const origin of ["javascript:alert(1)", "file:///etc", "nowhere"])
      expect(() => signIns.begin("http://ha:8123", origin, coreEnglish, async () => undefined)).toThrow();
  });
});

describe("what opens Home Assistant", () => {
  it("is asked for anew only once it runs out, and by one at a time", async () => {
    const { ha, key, clock, asks } = await signedIn();
    const first = await key.token(ha.url);
    expect(await key.token(ha.url)).toBe(first);
    expect(asks()).toEqual(["/auth/token"]);
    clock.nowMs += 29.5 * MINUTE;
    const [second, same] = await Promise.all([key.token(ha.url), key.token(ha.url)]);
    expect(second).not.toBe(first);
    expect(same).toBe(second);
    expect(asks()).toHaveLength(2);
    // One that opened nothing is not given again.
    expect(await key.token(ha.url, second)).not.toBe(second);
  });

  it("is nothing once it was taken back there, or at another address, and is not that while nothing answers", async () => {
    const { ha, key, clock } = await signedIn();
    expect(await key.token("http://elsewhere:8123")).toBeUndefined();
    expect(await key.token(ha.url)).toBeDefined();
    clock.nowMs += 60 * MINUTE;
    ha.forgets();
    expect(await key.token(ha.url)).toBeUndefined();
    expect(key.isSignedOut()).toBe(true);
    await ha.close();
    ends.length = 0;
    const other = await signedIn();
    other.clock.nowMs += 60 * MINUTE;
    await other.ha.close();
    ends.length = 0;
    await expect(other.key.token(other.ha.url)).rejects.toThrow();
    expect(other.key.isSignedOut()).toBe(false);
  });

  it("is given back as it is forgotten, and as somebody signs in again", async () => {
    const { ha, key, stored, begin, comesBack } = await signedIn();
    await comesBack(begin().page);
    expect(ha.signedIn()).toBe(1);
    await key.forget();
    expect([ha.signedIn(), stored.size]).toEqual([0, 0]);
    expect(await key.token(ha.url)).toBeUndefined();
  });

  it("is sent to no other place that the address leads on to", async () => {
    const { fetch } = await signedIn();
    expect(fetch.mock.calls.every(([, init]) => init?.redirect === "error")).toBe(true);
  });
});

describe("where Home Assistant is", () => {
  it.each([
    ["homeassistant.local", "http://homeassistant.local:8123"],
    ["10.0.0.2:8124", "http://10.0.0.2:8124"],
    ["https://ha.example.com/", "https://ha.example.com"],
    ["http://ha.local:8123/base/", "http://ha.local:8123/base"],
  ])("%s is %s", (typed, url) => expect(homeAssistantAddress(typed)).toBe(url));

  it("is known by its own page", async () => {
    const ha: ScriptedHomeAssistant = await withHomeAssistant(heldSensors({}), ends);
    expect(await isHomeAssistant(ha.url, globalThis.fetch)).toBe(true);
    expect(await isHomeAssistant(ha.url, async () => new Response(JSON.stringify({ name: "Router" })))).toBe(false);
    expect(await isHomeAssistant("http://127.0.0.1:9", globalThis.fetch)).toBe(false);
  });
});

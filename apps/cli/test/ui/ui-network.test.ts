import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  DISPLAY_LAN_PATH,
  UI_AUTH_STATE_PATH,
  UI_IPC_PATH,
  UI_SESSION_PATH,
  UI_SIGN_IN_PATH,
  UI_TAB_PATH,
  type HubPayload,
  type HubStatus,
  type PeopleListResult,
  type SignInStateResult,
} from "@tavi/contracts";
import type { ClientResponse, Connection } from "@tavi/client/node";
import { REMOTE_MIRROR_FILE, type RemoteMirror } from "@tavi/node-kit";
import { hashPluginDirectory } from "@tavi/runtime";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { runUi, type UiCommandOptions } from "../../src/features/ui/client.js";
import { HOST_ADDRESSES, homeAddresses } from "../../src/features/hub/addresses.js";
import type { Announce } from "../../src/shared/announcer.js";
import { discoveryDialer } from "../../src/server/owner-dialer.js";
import { startUiBridge, type UiBridge, type UiBridgeOptions } from "../../src/server/ui-bridge.js";
import { hubOwner, PASSWORD } from "../support/hub-owner.js";
import { openUiTab } from "../support/ui-tab.js";

/** The web UI at more addresses than this computer's own: which hosts it answers, and what each may do there. */

const directories = temporaryDirectories({ prefix: "tavi-ui-network-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const NETWORK = {
  addresses: [],
  names: ["study.local", "study.example.ts.net"],
  urls: ["https://study.example.ts.net", "https://tavi.example.com"],
  proxies: ["127.0.0.1"],
};

async function bridgeOf(directory: string, options: Partial<UiBridgeOptions> = {}): Promise<UiBridge> {
  const bridge = await startUiBridge({ dataDirectory: directory, network: NETWORK, ...options });
  running.push(() => bridge.close());
  return bridge;
}

/** An owner whose main admin has a password, and a bridge that serves the network. */
async function hub(options: Partial<UiBridgeOptions> = {}) {
  const directory = directories.create();
  const owner = await hubOwner(directory, running);
  await owner.setPassword(PASSWORD);
  return { bridge: await bridgeOf(directory, options), directory, sessionId: owner.sessionId, terminal: owner.terminal };
}

/** A dialer whose requests pass `each` first: what it answers is the owner's answer, and nothing lets the owner answer. */
function dialThrough(
  directory: string,
  each: (command: string, payload: unknown) => Promise<ClientResponse | undefined>,
): () => Promise<Connection | undefined> {
  return async () => {
    const connection = await discoveryDialer(directory)();
    if (connection === undefined) return undefined;
    return {
      ...connection,
      get closed() {
        return connection.closed;
      },
      request: async (command, payload, id, options) =>
        (await each(command, payload)) ?? (await connection.request(command, payload, id, options)),
    };
  };
}

interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** One request as a browser that reached the bridge by another name sends it. */
const ask = async (
  bridge: UiBridge,
  method: string,
  path: string,
  headers: Record<string, string>,
  { body, address = "127.0.0.1" }: { readonly body?: unknown; readonly address?: string } = {},
): Promise<Answer> =>
  await new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: address, port: bridge.port, method, path, headers, agent: false }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });
    outgoing.on("error", reject);
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });

/** The headers of a page's own requests, loaded from `origin`. */
const pageAt = (origin: string): { readonly host: string; readonly origin: string } => ({ host: new URL(origin).host, origin });
const signInAt = async (bridge: UiBridge, origin: string, address?: string) => {
  const answer = await ask(bridge, "POST", UI_SIGN_IN_PATH, pageAt(origin), {
    body: { name: "Admin", password: PASSWORD, keep: true },
    ...(address === undefined ? {} : { address }),
  });
  expect(answer.status, `${origin}: ${answer.body}`).toBe(200);
  const set = String(answer.headers["set-cookie"]);
  return { set, cookie: set.split(";")[0] ?? "", secret: (JSON.parse(answer.body) as { secret: string }).secret };
};

/** A tab opened by a page at `origin`. */
async function tabAt(bridge: UiBridge, origin: string, auth: { cookie: string; secret: string }, sessionId: string, address = "127.0.0.1") {
  const { cookie, secret } = auth;
  const at = `${address.includes(":") ? `[${address}]` : address}:${String(bridge.port)}`;
  const tab = await openUiTab(`ws://${at}${UI_IPC_PATH}`, { headers: { ...pageAt(origin), cookie }, secret, sessionId }, running);
  expect(tab.ready).toBe(true);
  return tab;
}

describe("the web UI on the network", () => {
  it("loads at each of its hosts under that host's own policy, and at no other", async () => {
    const { bridge } = await hub();
    const lan = `http://study.local:${String(bridge.port)}`;
    for (const origin of [bridge.origin, lan, `http://study.example.ts.net:${String(bridge.port)}`, "https://study.example.ts.net"]) {
      const page = await ask(bridge, "GET", "/", { host: new URL(origin).host, accept: "text/html" });
      expect(page.status, origin).toBe(200);
      const csp = String(page.headers["content-security-policy"]);
      expect(csp).toContain(`connect-src 'self' ${origin.replace(/^http/u, "ws")};`);
      expect(csp).toContain(`frame-src ${origin}/plugin-ui/;`);
    }
    // A browser sends no `Sec-Fetch-*` to a plain http address of the network: a route is one by what it asks for.
    expect((await ask(bridge, "GET", "/center/tasks", { host: new URL(lan).host, accept: "text/html" })).status).toBe(200);
    for (const host of ["evil.example", `evil.example:${String(bridge.port)}`, "study.local", "192.168.1.20"])
      expect((await ask(bridge, "GET", "/", { host })).status, host).toBe(403);
  });

  it("takes a request only from a page of the very host it is asked at", async () => {
    const { bridge } = await hub();
    const lan = `http://study.local:${String(bridge.port)}`;
    const { cookie } = await signInAt(bridge, lan);
    expect((await ask(bridge, "POST", UI_TAB_PATH, { ...pageAt(lan), cookie }, { body: {} })).status).toBe(200);
    for (const origin of [bridge.origin, "https://study.example.ts.net", "https://study.local", "http://evil.example", "null"])
      expect((await ask(bridge, "POST", UI_TAB_PATH, { ...pageAt(lan), origin, cookie }, { body: {} })).status, origin).toBe(403);
    expect((await ask(bridge, "POST", UI_TAB_PATH, { host: pageAt(lan).host, cookie }, { body: {} })).status).toBe(403);
    // A screen pairs by its own code: at a host served, from its page or from no page at all.
    const screen = async (headers: Record<string, string>): Promise<number | "open"> =>
      await new Promise((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${String(bridge.port)}${DISPLAY_LAN_PATH}`, { headers });
        running.push(() => socket.terminate());
        socket.on("open", () => resolve("open"));
        socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
        socket.on("error", () => undefined);
      });
    expect(await screen({ host: pageAt(lan).host })).toBe("open");
    expect(await screen(pageAt(lan))).toBe("open");
    expect(await screen({ ...pageAt(lan), origin: "http://evil.example" })).toBe(403);
    expect(await screen({ host: "evil.example" })).toBe(403);
  });

  it("holds an https address's cookie to https, apart from the same host's plain one", async () => {
    const { bridge } = await hub();
    const [https, plain] = ["https://study.example.ts.net", `http://study.example.ts.net:${String(bridge.port)}`];
    const [secure, open] = [await signInAt(bridge, https), await signInAt(bridge, plain)];
    expect(secure.set).toMatch(/^__Host-tavi_sign_in_443=[\w-]{43}; Secure; HttpOnly; SameSite=Strict; Path=\/;/u);
    expect(open.set).not.toContain("Secure");
    const tab = async (origin: string, cookie: string): Promise<number> =>
      (await ask(bridge, "POST", UI_TAB_PATH, { ...pageAt(origin), cookie }, { body: {} })).status;
    expect(await tab(https, secure.cookie)).toBe(200);
    // One a plain page of the host set is no sign-in over https, nor the other way about.
    expect([await tab(https, open.cookie), await tab(plain, secure.cookie)]).toEqual([401, 401]);
  });

  it("answers at its https address only what a trusted proxy passes on", async () => {
    const { bridge } = await hub({ network: { ...NETWORK, proxies: [] } });
    const [host, lan] = ["study.example.ts.net", `study.local:${String(bridge.port)}`];
    const says = { "x-forwarded-proto": "https", "x-forwarded-host": host, "x-forwarded-for": "100.64.0.9" };
    expect((await ask(bridge, "GET", "/", { host })).status).toBe(403);
    expect((await ask(bridge, "GET", "/", { host, ...says })).status).toBe(403);
    // What a stranger forwards changes nothing about a plain page either: it is the one it would be without.
    const { cookie } = await signInAt(bridge, `http://${lan}`);
    const page = await ask(bridge, "GET", "/", { host: lan, ...says });
    expect(page.status).toBe(200);
    expect(String(page.headers["content-security-policy"])).toContain(`connect-src 'self' ws://${lan};`);
    const out = await ask(
      bridge,
      "POST",
      UI_SIGN_IN_PATH,
      { ...pageAt(`http://${lan}`), cookie, ...says },
      {
        body: { name: "Admin", password: PASSWORD, keep: true },
      },
    );
    expect(String(out.headers["set-cookie"])).not.toContain("Secure");
  });

  it("answers what a proxy passes on at its https address alone", async () => {
    const { bridge } = await hub();
    const from = { "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https" };
    expect((await ask(bridge, "GET", "/", { host: "study.example.ts.net", ...from })).status).toBe(200);
    for (const host of [
      new URL(bridge.origin).host,
      `localhost:${String(bridge.port)}`,
      `study.local:${String(bridge.port)}`,
      "evil.example",
    ])
      expect((await ask(bridge, "GET", "/", { host, ...from })).status, host).toBe(403);
  });

  it("counts wrong passwords against the device a proxy names", async () => {
    const { bridge } = await hub();
    const at = pageAt("https://study.example.ts.net");
    const tryAt = async (device: string, password: string) =>
      (
        await ask(
          bridge,
          "POST",
          UI_SIGN_IN_PATH,
          { ...at, "x-forwarded-for": device },
          { body: { name: `Nobody ${password}`, password, keep: true } },
        )
      ).status;
    for (const one of Array.from({ length: 10 }, (_, index) => index))
      expect(await tryAt("fd7a:115c:a1e0::9", `wrong ${String(one)}`)).toBe(401);
    expect(await tryAt("fd7a:115c:a1e0::9", "wrong again")).toBe(429);
    // A client's own claim comes before what the proxy adds.
    expect(await tryAt("100.64.0.7, fd7a:115c:a1e0::9", "wrong again")).toBe(429);
    expect(await tryAt("fd7a:115c:a1e0::7", "wrong")).toBe(401);
  });

  it("counts every try against whoever connected when nothing trusted passed it on, whatever they say", async () => {
    for (const proxies of [[], ["192.0.2.1"]]) {
      const { bridge } = await hub({ network: { ...NETWORK, proxies } });
      const tryAs = async (one: number): Promise<number> =>
        (
          await ask(
            bridge,
            "POST",
            UI_SIGN_IN_PATH,
            { ...pageAt(`http://study.local:${String(bridge.port)}`), "x-forwarded-for": `100.64.0.${String(one)}` },
            { body: { name: `Nobody ${String(one)}`, password: "wrong", keep: true } },
          )
        ).status;
      const answers: number[] = [];
      for (let one = 1; one <= 11; one += 1) answers.push(await tryAs(one));
      expect(answers).toEqual([...Array.from({ length: 10 }, () => 401), 429]);
    }
  });

  it("says how a device came in by the address its proxy names, or by the address asked at when it names none", async () => {
    const { bridge, terminal } = await hub();
    const vias: string[] = [];
    for (const [origin, device] of [
      ["https://tavi.example.com", "192.168.1.30"],
      ["https://tavi.example.com", "100.64.0.9"],
      ["https://tavi.example.com", "127.0.0.1"],
      ["https://tavi.example.com", undefined],
      ["https://study.example.ts.net", undefined],
    ] as const) {
      const entered = await ask(
        bridge,
        "POST",
        UI_SIGN_IN_PATH,
        { ...pageAt(origin), ...(device === undefined ? { "x-forwarded-proto": "https" } : { "x-forwarded-for": device }) },
        { body: { name: "Admin", password: PASSWORD, keep: true } },
      );
      expect(entered.status, entered.body).toBe(200);
      const { result } = await terminal.request("people", { action: "list" }, `list-${String(vias.length)}`);
      const signIns = (result as PeopleListResult).people.flatMap((one) => one.signIns);
      vias.push(signIns.toSorted((one, other) => one.createdAt.localeCompare(other.createdAt)).at(-1)?.via ?? "none");
    }
    expect(vias).toEqual(["lan", "tailscale", "loopback", "public", "tailscale"]);
  });

  it("opens no socket at an https address but for a trusted proxy, and closes those of one trusted no more", async () => {
    const { bridge, sessionId } = await hub();
    const https = "https://study.example.ts.net";
    const auth = await signInAt(bridge, https);
    const tab = await tabAt(bridge, https, auth, sessionId);
    const at = (path: string): string => `ws://127.0.0.1:${String(bridge.port)}${path}`;
    const opened = async (path: string): Promise<{ readonly status: number | "open"; readonly closedWith: () => number | undefined }> =>
      await new Promise((resolve) => {
        const socket = new WebSocket(at(path), { headers: { ...pageAt(https), cookie: auth.cookie } });
        running.push(() => socket.terminate());
        let code: number | undefined;
        socket.on("close", (given) => (code = given));
        socket.on("open", () => resolve({ status: "open", closedWith: () => code }));
        socket.on("unexpected-response", (_request, response) => resolve({ status: response.statusCode ?? 0, closedWith: () => code }));
        socket.on("error", () => undefined);
      });
    const screen = await opened(DISPLAY_LAN_PATH);
    expect(screen.status).toBe("open");
    await bridge.serveOn({ ...NETWORK, proxies: ["192.0.2.1"] });
    await waitFor(() => tab.closedWith() !== undefined && screen.closedWith() !== undefined);
    expect([(await opened(UI_IPC_PATH)).status, (await opened(DISPLAY_LAN_PATH)).status]).toEqual([401, 403]);
  });

  it("takes a terminal link at the bridge's own address only", async () => {
    const { bridge } = await hub();
    const lan = `http://study.local:${String(bridge.port)}`;
    const link = bridge.mintLink();
    expect(link.startsWith(`${bridge.origin}/#`)).toBe(true);
    const token = link.slice(link.indexOf("#") + 1);
    expect((await ask(bridge, "POST", UI_SESSION_PATH, pageAt(lan), { body: { token } })).status).toBe(403);
    const session = await ask(bridge, "POST", UI_SESSION_PATH, pageAt(bridge.origin), { body: { token } });
    expect(session.status).toBe(200);
    const cookie = String(session.headers["set-cookie"]).split(";")[0] ?? "";
    // Nor is the session it gave one anywhere else, were its cookie carried there.
    const socket = new WebSocket(`ws://127.0.0.1:${String(bridge.port)}${UI_IPC_PATH}`, { headers: { ...pageAt(lan), cookie } });
    running.push(() => socket.terminate());
    expect(
      await new Promise((resolve) => {
        socket.on("unexpected-response", (_request, response) => resolve(response.statusCode));
        socket.on("error", () => undefined);
      }),
    ).toBe(401);
  });

  it("says itself which address an app's sign-in comes back to", async () => {
    const { directory, sessionId } = await hub();
    const sent: { command: string; payload: unknown }[] = [];
    const dial = dialThrough(directory, async (command, payload) => {
      sent.push({ command, payload });
      return undefined;
    });
    const bridge = await bridgeOf(directory, { dial });
    const lan = `http://study.local:${String(bridge.port)}`;
    const tab = await tabAt(bridge, lan, await signInAt(bridge, lan), sessionId);
    const payloads = [
      ["apps", { action: "connect", appId: "x", via: "here", origin: "http://127.0.0.1:1" }],
      ["channels", { action: "oauth-start", workspaceId: "default", connectionId: "c", origin: "https://evil.example" }],
      ["onboarding", { action: "sign-in", preset: "openrouter", callbackOrigin: "http://127.0.0.1:1" }],
      ["apps", { action: "connect", appId: "x", via: "public" }],
      ["apps", { action: "list" }],
    ] as const;
    for (const [command, payload] of payloads) await tab.ask(command, payload);
    const passed = sent.filter(({ command }) => command !== "sign-in").map(({ payload }) => payload);
    expect(passed).toEqual([
      { ...payloads[0][1], origin: lan },
      { ...payloads[1][1], origin: lan },
      { ...payloads[2][1], callbackOrigin: lan },
      payloads[3][1],
      payloads[4][1],
    ]);
  });
});

describe("what a signed-in person alone is given", () => {
  it("serves a plugin's page to a person signed in, except at the address only this computer reaches", async () => {
    const { directory } = await hub();
    const staticDirectory = join(directory, "canvas");
    const plugin = join(staticDirectory, "plugins", "tavi.view");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "live.html"), "<!doctype html><p>built in</p>");
    writeFileSync(join(staticDirectory, "index.html"), "<!doctype html>");
    const contentHash = hashPluginDirectory(plugin).hash;
    const contribution = { id: "live", title: "View", document: "live.html", channels: [], placements: [{ slot: "chat.panel.tab" }] };
    const entry = { pluginId: "tavi.view", kind: "builtin", contentHash, ui: { abi: "tavi.ui/1", contributions: [contribution] } };
    const dial = dialThrough(directory, async (command) =>
      command === "plugins" ? { ok: true, result: { entries: [entry], icons: [] } } : undefined,
    );
    const bridge = await bridgeOf(directory, { dial, staticDirectory });
    const document = async (origin: string, cookie?: string): Promise<number> => {
      const told = { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate" };
      const headers = {
        host: new URL(origin).host,
        ...(origin.startsWith("http://study") ? {} : told),
        ...(cookie === undefined ? {} : { cookie }),
      };
      return (await ask(bridge, "GET", `/plugin-ui/tavi.view/${contentHash}/live.html`, headers)).status;
    };
    const link = bridge.mintLink();
    const session = await ask(bridge, "POST", UI_SESSION_PATH, pageAt(bridge.origin), {
      body: { token: link.slice(link.indexOf("#") + 1) },
    });
    const linkCookie = String(session.headers["set-cookie"]).split(";")[0] ?? "";
    for (const origin of ["https://study.example.ts.net", `http://study.local:${String(bridge.port)}`]) {
      expect([await document(origin), await document(origin, linkCookie)], origin).toEqual([401, 401]);
      expect(await document(origin, (await signInAt(bridge, origin)).cookie), origin).toBe(200);
    }
    expect(await document(bridge.origin)).toBe(200);
  });

  it("holds a cookie to https though its address was given up while the password was checked", async () => {
    const { directory } = await hub();
    let arrived = (): void => {};
    let go = (): void => {};
    const entering = new Promise<void>((resolve) => (arrived = resolve));
    const held = new Promise<void>((resolve) => (go = resolve));
    const dial = dialThrough(directory, async (command, payload) => {
      if (command === "sign-in" && (payload as { action: string }).action === "enter") {
        arrived();
        await held;
      }
      return undefined;
    });
    const bridge = await bridgeOf(directory, { dial });
    const signedIn = signInAt(bridge, "https://study.example.ts.net");
    await entering;
    await bridge.serveOn({ addresses: [], names: [], urls: [] });
    go();
    expect((await signedIn).set).toMatch(/^__Host-.*; Secure;/u);
  });
});

describe("listening on the network", () => {
  /** `::1` stands in for an address of the network: every computer that has IPv6 at all has it. */
  const ADDRESS = "::1";

  it("opens an address and closes it with its tabs, leaving the bridge's own as it was", async (ctx) => {
    const { bridge, sessionId } = await hub();
    if ((await bridge.serveOn({ ...NETWORK, addresses: [ADDRESS] })).length > 0) return ctx.skip();
    const away = `http://[${ADDRESS}]:${String(bridge.port)}`;
    const lan = `http://study.local:${String(bridge.port)}`;
    const load = async (host: string): Promise<number> => (await ask(bridge, "GET", "/", { host }, { address: ADDRESS })).status;
    expect(await load(new URL(away).host)).toBe(200);
    expect(await load(new URL(lan).host)).toBe(200);
    // This computer's own address is nobody's on the network, whatever a request calls itself.
    expect([await load(new URL(bridge.origin).host), await load(`localhost:${String(bridge.port)}`)]).toEqual([403, 403]);

    const auth = await signInAt(bridge, away, ADDRESS);
    const [far, near] = [
      await tabAt(bridge, away, auth, sessionId, ADDRESS),
      await tabAt(bridge, bridge.origin, await signInAt(bridge, bridge.origin), sessionId),
    ];
    // Asked for again, nothing changes.
    expect(await bridge.serveOn({ ...NETWORK, addresses: [ADDRESS] })).toEqual([]);
    expect(far.closedWith()).toBeUndefined();

    expect(await bridge.serveOn({ addresses: [], names: [], urls: [] })).toEqual([]);
    await waitFor(() => far.closedWith() !== undefined);
    await expect(load(new URL(away).host)).rejects.toThrow(/ECONNREFUSED/);
    expect((await ask(bridge, "GET", "/", { host: new URL(lan).host })).status).toBe(403);
    expect((await ask(bridge, "POST", UI_AUTH_STATE_PATH, pageAt(bridge.origin), { body: {} })).status).toBe(200);
    expect(near.closedWith()).toBeUndefined();
  });

  it("closes a screen that came by a host it gives up", async () => {
    const { bridge } = await hub();
    const screen = async (host: string): Promise<{ closedWith: () => number | undefined }> => {
      const socket = new WebSocket(`ws://127.0.0.1:${String(bridge.port)}${DISPLAY_LAN_PATH}`, { headers: { host } });
      running.push(() => socket.terminate());
      let code: number | undefined;
      socket.on("close", (given) => (code = given));
      await new Promise((resolve, reject) => socket.on("open", resolve).on("error", reject));
      return { closedWith: () => code };
    };
    const [far, near] = [await screen("study.example.ts.net"), await screen(new URL(bridge.origin).host)];
    await bridge.serveOn({ addresses: [], names: [], urls: [] });
    await waitFor(() => far.closedWith() !== undefined);
    expect([far.closedWith(), near.closedWith()]).toEqual([1001, undefined]);
  });

  it("leaves no address open when it is closed while one is being opened", async () => {
    const bridge = await bridgeOf(directories.create());
    await Promise.all([bridge.serveOn({ ...NETWORK, addresses: [ADDRESS] }), bridge.close()]);
    const load = async (): Promise<Answer> => await ask(bridge, "GET", "/", { host: "study.local" }, { address: ADDRESS });
    await expect(load()).rejects.toThrow(/ECONNREFUSED|EADDRNOTAVAIL/);
    expect(await bridge.serveOn({ ...NETWORK, addresses: [ADDRESS] })).toEqual([]);
    await expect(load()).rejects.toThrow(/ECONNREFUSED|EADDRNOTAVAIL/);
  });

  it("answers the addresses it could not listen on, says each once, and never takes every address for one", async () => {
    const log: string[] = [];
    const bridge = await bridgeOf(directories.create(), { log: (line) => log.push(line) });
    // 192.0.2.0/24 is nobody's: an address this computer does not have, as one that is not up yet.
    const missing = ["192.0.2.7", "0.0.0.0", "::", "0:0::0", "::ffff:0.0.0.0", "localhost"];
    expect(await bridge.serveOn({ addresses: missing, names: [], urls: [] })).toEqual(missing);
    expect(await bridge.serveOn({ addresses: missing, names: [], urls: [] })).toEqual(missing);
    expect(log.filter((line) => line.includes("cannot listen on 192.0.2.7"))).toHaveLength(1);
    expect(log.filter((line) => line.includes("that is every address"))).toHaveLength(4);
    expect(log.filter((line) => line.includes("that is not an address"))).toHaveLength(1);
  });

  it("says plainly of an address that something has already that this page is not open there", async (ctx) => {
    const log: string[] = [];
    const bridge = await bridgeOf(directories.create(), { log: (line) => log.push(line) });
    const other = createServer();
    const isHeld = await new Promise<boolean>((resolve) => {
      other.once("error", () => resolve(false));
      other.listen(0, "::1", () => resolve(true));
    });
    if (!isHeld) return ctx.skip();
    const { port } = other.address() as AddressInfo;
    expect(await bridge.serveOn({ addresses: ["::1"], names: [], urls: [], port })).toEqual(["::1"]);
    await new Promise((resolve) => other.close(resolve));
    expect(log.filter((line) => line.startsWith(`ui: ::1, port ${String(port)} is in use already`))).toHaveLength(1);
    expect(log.join("\n")).not.toContain("EADDRINUSE");
  });
});

describe("following the hub", () => {
  const ADDRESS = "::1";

  /** A port nothing listens on now. */
  const freePort = async (): Promise<number> => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    return port;
  };

  /** An owner, and a bridge told that the owner's computer is at `ADDRESS`. */
  async function following(address = ADDRESS) {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    // Nothing of a test's is said on the network it runs on.
    const announced: string[] = [];
    const announce: Announce = ({ name, type, port }) => {
      announced.push(`${name} ${type} ${String(port)}`);
      return () => {
        announced.push("goodbye");
        return Promise.resolve();
      };
    };
    const dial = async (): Promise<Connection | undefined> => {
      const connection = await discoveryDialer(directory)();
      return connection === undefined
        ? undefined
        : {
            ...connection,
            get closed() {
              return connection.closed;
            },
            request: async (command, payload, id, options) => {
              const answer = await connection.request(command, payload, id, options);
              const state = answer.result as SignInStateResult | undefined;
              if (command !== "sign-in" || !answer.ok || state?.reach === undefined) return answer;
              return { ...answer, result: { ...state, reach: { ...state.reach, addresses: [address] } } };
            },
          };
    };
    const bridge = await startUiBridge({ dataDirectory: directory, followsHub: true, dial, announce });
    running.push(() => bridge.close());
    const turn = async (payload: HubPayload): Promise<HubStatus> => {
      const answer = await owner.terminal.request("hub", payload, `hub-${String((turns += 1))}`);
      if (!answer.ok) throw new Error(answer.error?.message);
      return answer.result as HubStatus;
    };
    const load = async (port: number): Promise<number | undefined> =>
      await fetch(`http://[${ADDRESS}]:${String(port)}/`).then(
        (response) => response.status,
        () => undefined,
      );
    return { ...owner, bridge, turn, load, announced };
  }
  let turns = 0;

  it("is announced under the server's id where it is open to the home, and says goodbye as it closes", async (ctx) => {
    const [address] = homeAddresses(HOST_ADDRESSES);
    if (address === undefined) return ctx.skip();
    const { bridge, turn, announced } = await following(address);
    const port = await freePort();
    await turn({ action: "on", password: PASSWORD, port });
    await waitFor(() => announced.length === 1);
    expect(announced[0]).toMatch(new RegExp(`^[0-9a-f]{16} tavi ${String(port)}$`));
    await bridge.close();
    expect(announced.slice(1)).toEqual(["goodbye"]);
  });

  it("opens when the hub is turned on, moves with its port, and closes with everybody signed out when it is turned off", async (ctx) => {
    const { bridge, turn, load, sessionId } = await following();
    const [first, second] = [await freePort(), await freePort()];
    await turn({ action: "on", password: PASSWORD, port: first });
    if (!(await reached(() => load(first), 200))) return ctx.skip();

    const away = `http://[${ADDRESS}]:${String(first)}`;
    const answer = await fetch(`${away}${UI_SIGN_IN_PATH}`, {
      method: "POST",
      headers: { origin: away },
      body: JSON.stringify({ name: "Admin", password: PASSWORD, keep: true }),
    });
    expect(answer.status).toBe(200);
    // Named for the port the browser sees: a cookie goes to every port of its host.
    const cookie = String(answer.headers.get("set-cookie")).split(";")[0] ?? "";
    expect(cookie).toMatch(new RegExp(`^tavi_sign_in_${String(first)}=`));
    const { secret } = (await answer.json()) as { secret: string };
    const far = await openUiTab(
      `ws://[${ADDRESS}]:${String(first)}${UI_IPC_PATH}`,
      { headers: { origin: away, cookie }, secret, sessionId },
      running,
    );
    expect(far.ready).toBe(true);

    await turn({ action: "on", port: second });
    expect(await reached(() => load(second), 200)).toBe(true);
    expect(await load(first)).toBeUndefined();
    await waitFor(() => far.closedWith() !== undefined);

    const near = await signInAt(bridge, bridge.origin);
    expect(await turn({ action: "off" })).toMatchObject({ mode: "solo", open: [] });
    expect(await load(second)).toBeUndefined();
    const state = await ask(bridge, "POST", UI_AUTH_STATE_PATH, { ...pageAt(bridge.origin), cookie: near.cookie }, { body: {} });
    expect(JSON.parse(state.body)).toEqual({ mode: "solo" });
    const again = await ask(bridge, "POST", UI_SIGN_IN_PATH, pageAt(bridge.origin), {
      body: { name: "Admin", password: PASSWORD, keep: true },
    });
    expect(again.status).toBe(409);
  });

  it("listens at the port it would rather have, and at any other when that is taken", async () => {
    const directory = directories.create();
    const preferredPort = await freePort();
    const first = await startUiBridge({ dataDirectory: directory, preferredPort });
    running.push(() => first.close());
    const second = await startUiBridge({ dataDirectory: directory, preferredPort });
    running.push(() => second.close());
    expect(first.port).toBe(preferredPort);
    expect(second.port).not.toBe(preferredPort);
  });

  it("starts at another port where this user may not take the one it would rather have", async () => {
    // Refused below 1024 to most users; to one who may, it is a port like any other.
    const bridge = await startUiBridge({ dataDirectory: directories.create(), preferredPort: 1 });
    running.push(() => bridge.close());
    expect((await fetch(bridge.origin)).status).toBe(200);
  });

  it("is what `tavi ui` does on the owner's computer, and not at one address or with an owner elsewhere", async () => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    const hub = async (payload: HubPayload): Promise<HubStatus> =>
      (await owner.terminal.request("hub", payload, `ui-${payload.action}-${String((turns += 1))}`)).result as HubStatus;
    const port = await freePort();
    // An address no computer of a test has: `tavi ui` follows, and can open nothing.
    await hub({ action: "on", password: PASSWORD, port, listen: ["10.255.254.254"] });
    const uiAt = async (options: Partial<UiCommandOptions> = {}): Promise<{ bridge: UiBridge; stop: () => Promise<unknown> }> => {
      let stop: () => void = () => undefined;
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      let started: UiBridge | undefined;
      const done = runUi(
        { dataDirectory: directory, printUrl: true, ...options },
        { stdout: () => undefined, stderr: () => undefined },
        { ok: 0, unavailable: 4 },
        { stopped, onListening: (bridge) => (started = bridge) },
      );
      const end = async (): Promise<unknown> => {
        stop();
        return await done;
      };
      running.push(end);
      await waitFor(() => started !== undefined);
      if (started === undefined) throw new Error("tavi ui did not start");
      return { bridge: started, stop: end };
    };
    const followed = async (): Promise<boolean> => (await hub({ action: "status" })).followed;

    const here = await uiAt();
    expect(here.bridge.port).toBe(port);
    expect(await reached(followed, true)).toBe(true);
    await here.stop();
    expect(await reached(followed, false)).toBe(true);

    const atOne = await uiAt({ lanAddress: "127.0.0.1" });
    expect(atOne.bridge.port).not.toBe(port);
    const mirror: RemoteMirror = { version: 1, target: "mini.lan", remoteDataDirectory: "/srv/tavi", remoteHome: "/home/ana" };
    writeFileSync(join(directory, REMOTE_MIRROR_FILE), JSON.stringify(mirror));
    const elsewhere = await uiAt();
    expect(elsewhere.bridge.port).not.toBe(port);
    // Long enough for one that follows to have said so.
    await delay(200);
    expect(await followed()).toBe(false);
  });
});

/** Whether `read` comes to answer `wanted` within a few seconds. */
async function reached<T>(read: () => Promise<T>, wanted: T): Promise<boolean> {
  for (let tries = 0; tries < 60; tries += 1) {
    if ((await read()) === wanted) return true;
    await delay(50);
  }
  return false;
}

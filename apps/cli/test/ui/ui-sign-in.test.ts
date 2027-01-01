import { connect } from "node:net";
import { join } from "node:path";

import {
  UI_ASK_PATH,
  UI_AUTH_STATE_PATH,
  UI_CLOSE,
  UI_IPC_PATH,
  UI_OWNER_PATH,
  UI_SECRET_HEADER,
  UI_SESSION_PATH,
  UI_SIGN_IN_PATH,
  UI_SIGN_OUT_PATH,
  UI_TAB_PATH,
  UiAskAnswerSchema,
  type UiRefusal,
  type UiSignedInAnswer,
} from "@tavi/contracts";
import type { ClientResponse, Connection, RequestOptions } from "@tavi/client/node";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { PASSWORDS_AT_ONCE, verifyPassword } from "../../src/features/people/passwords.js";
import { countedAs, deviceLabel, viaOf } from "../../src/server/peer.js";
import { discoveryDialer } from "../../src/server/owner-dialer.js";
import { startUiBridge, UI_MAX_ASK_BYTES, type UiBridge, type UiBridgeOptions } from "../../src/server/ui-bridge.js";
import { SqliteStore } from "../support/database-fixture.js";
import { hubOwner, PASSWORD } from "../support/hub-owner.js";
import { openUiTab } from "../support/ui-tab.js";

/** Signing in to the web UI with a name and a password, against a real owner. */

const directories = temporaryDirectories({ prefix: "tavi-ui-sign-in-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

/** An owner whose main admin has a password. */
async function hub() {
  const directory = directories.create();
  const owner = await hubOwner(directory, running);
  await owner.setPassword(PASSWORD);
  return { directory, ...owner };
}

async function bridgeOf(directory: string, options: Partial<UiBridgeOptions> = {}): Promise<UiBridge> {
  const bridge = await startUiBridge({ dataDirectory: directory, ...options });
  running.push(() => bridge.close());
  return bridge;
}

interface Auth {
  readonly cookie: string;
  readonly secret: string;
}

/** On a connection of its own: a kept one may be the bridge's that a test just closed, and a POST on it is not sent again. */
const post = async (bridge: UiBridge, path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> =>
  await fetch(`${bridge.origin}${path}`, {
    method: "POST",
    headers: { origin: bridge.origin, connection: "close", ...headers },
    body: JSON.stringify(body),
  });

const tryIn = async (bridge: UiBridge, given: Partial<{ name: string; password: string; keep: boolean }> = {}, headers = {}) =>
  await post(bridge, UI_SIGN_IN_PATH, { name: "Admin", password: PASSWORD, keep: true, ...given }, { "user-agent": IPHONE, ...headers });

const authOf = async (answer: Response): Promise<Auth> => {
  expect(answer.status).toBe(200);
  const { secret } = (await answer.json()) as { secret: string };
  return { cookie: (answer.headers.get("set-cookie") ?? "").split(";")[0] ?? "", secret };
};
const signIn = async (bridge: UiBridge): Promise<Auth> => await authOf(await tryIn(bridge));
const linked = async (bridge: UiBridge): Promise<Auth> => {
  const link = bridge.mintLink();
  return await authOf(await post(bridge, UI_SESSION_PATH, { token: link.slice(link.indexOf("#") + 1) }));
};
const ownerAnswers = async (bridge: UiBridge, auth: Auth): Promise<number> =>
  (await post(bridge, UI_OWNER_PATH, {}, { cookie: auth.cookie, [UI_SECRET_HEADER]: auth.secret })).status;

/** An upgrade's status, when the bridge refuses it; nothing while it waits, or once a tab is open. */
function upgradeOf(bridge: UiBridge, cookie: string) {
  const socket = new WebSocket(`${bridge.origin.replace("http", "ws")}${UI_IPC_PATH}`, { headers: { origin: bridge.origin, cookie } });
  running.push(() => socket.terminate());
  let status: number | undefined;
  socket.on("unexpected-response", (_request, response) => (status = response.statusCode));
  socket.on("error", () => undefined);
  return { status: () => status };
}

/** A tab of a page of the bridge's own. */
const openTab = async (bridge: UiBridge, { cookie, secret }: Auth, sessionId: string) =>
  await openUiTab(
    `${bridge.origin.replace("http", "ws")}${UI_IPC_PATH}`,
    { headers: { origin: bridge.origin, cookie }, secret, sessionId },
    running,
  );

interface Dialled {
  /** It is told of no end. */
  readonly deaf?: boolean;
  /** Told of all that is asked of the owner. */
  readonly heard?: (command: string, payload: unknown) => void;
  /** Answers a `sign-in` request in the owner's place, or holds it back; nothing, the owner answers. */
  readonly instead?: (action: string, asking: () => Promise<ClientResponse>) => Promise<ClientResponse> | undefined;
}

/** The bridge's connection to the owner, with what it asks of `sign-in` noted. */
function watchedDialer(directory: string, { deaf = false, instead, heard }: Dialled = {}) {
  const asked: string[] = [];
  const dial = async (): Promise<Connection | undefined> => {
    const connection = await discoveryDialer(directory)();
    if (connection === undefined) return undefined;
    return {
      ...connection,
      get closed() {
        return connection.closed;
      },
      ...(deaf ? { onSignInEnded: () => () => undefined } : {}),
      request: async (command: string, payload: unknown, id: string, options?: RequestOptions) => {
        const asking = async (): Promise<ClientResponse> => await connection.request(command, payload, id, options);
        heard?.(command, payload);
        if (command !== "sign-in") return await asking();
        const { action } = payload as { action: string };
        asked.push(action);
        return await (instead?.(action, asking) ?? asking());
      },
    };
  };
  return { dial, asked };
}

describe("the phone app", () => {
  const LIST = { command: "hardware", payload: { action: "list" } };

  it("asks one thing at a time as the person it is signed in as, and nothing once it signed out", async () => {
    const { directory } = await hub();
    const bridge = await bridgeOf(directory);
    const app = await signIn(bridge);
    const held = (auth: Auth) => ({ cookie: auth.cookie, [UI_SECRET_HEADER]: auth.secret });
    const ask = async (body: unknown, headers: Record<string, string> = held(app)) => await post(bridge, UI_ASK_PATH, body, headers);

    const added = await ask({ command: "hardware", payload: { action: "add", id: "hall" } });
    expect([added.status, await added.json()]).toMatchObject([200, { ok: true }]);
    expect(UiAskAnswerSchema.parse(await (await ask(LIST)).json())).toMatchObject({ ok: true, result: { devices: [{ id: "hall" }] } });
    // All that the home has, as the phone's lists draw it.
    const looked = UiAskAnswerSchema.parse(await (await ask({ command: "catalogue", payload: { action: "look" } })).json());
    expect(looked).toMatchObject({ ok: true, result: { entries: [] } });
    // Far longer than anything said to sign in: it is the owner that finds it too long for what a device is for.
    const long = await ask({ command: "hardware", payload: { action: "purpose", id: "hall", purpose: "x".repeat(8_000) } });
    expect([long.status, await long.json()]).toMatchObject([200, { ok: false, error: { code: "INVALID_INPUT" } }]);
    // The owner's refusals are the answer: the terminal's own stay the terminal's.
    expect(await (await ask({ command: "hardware", payload: { action: "approvals", id: "hall", on: true } })).json()).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED" },
    });
    for (const [body, status] of [
      [{ command: "people", payload: { action: "me" } }, 400],
      [{ command: "run", payload: {} }, 400],
      [{ ...LIST, caller: { personId: "operator" } }, 400],
      [{ command: "hardware", payload: "x".repeat(UI_MAX_ASK_BYTES) }, 413],
    ] as const)
      expect((await ask(body)).status, JSON.stringify(body).slice(0, 80)).toBe(status);

    // Each of what it holds is needed, and it is the server's own page as far as an origin says so.
    const link = await linked(bridge);
    for (const headers of [
      {},
      { cookie: app.cookie },
      { [UI_SECRET_HEADER]: app.secret },
      { ...held(app), [UI_SECRET_HEADER]: link.secret },
      { ...held(app), origin: "capacitor://localhost" },
      held(link),
    ] as Record<string, string>[])
      expect((await ask(LIST, headers)).status, JSON.stringify(headers)).toBe(401);
    expect((await fetch(`${bridge.origin}${UI_ASK_PATH}`)).status).toBe(405);

    expect((await post(bridge, UI_SIGN_OUT_PATH, {}, { cookie: app.cookie })).status).toBe(200);
    expect((await ask(LIST)).status).toBe(401);
    // Nor at a bridge that never knew it: the sign-in is the owner's.
    const other = await bridgeOf(directory);
    const cookie = app.cookie.replace(String(bridge.port), String(other.port));
    expect((await post(other, UI_ASK_PATH, LIST, { ...held(app), cookie })).status).toBe(401);
  });

  it("a sign-in that it begins at another site comes back to the server's own page, which it need not know", async () => {
    const { directory } = await hub();
    const asked: unknown[] = [];
    const { dial } = watchedDialer(directory, { heard: (command, payload) => void (command === "things" && asked.push(payload)) });
    const bridge = await bridgeOf(directory, { dial });
    const app = await signIn(bridge);
    const connect = { action: "connect", url: "http://ha.local:8123" };
    for (const origin of ["", "https://elsewhere.example"])
      await post(
        bridge,
        UI_ASK_PATH,
        { command: "things", payload: { ...connect, origin } },
        { cookie: app.cookie, [UI_SECRET_HEADER]: app.secret },
      );
    expect(asked).toEqual([
      { ...connect, origin: bridge.origin },
      { ...connect, origin: bridge.origin },
    ]);
  });

  it("is told apart from nobody when no owner can be asked", async () => {
    const { directory, stop } = await hub();
    const bridge = await bridgeOf(directory);
    const app = await signIn(bridge);
    await stop();
    const answer = await post(bridge, UI_ASK_PATH, LIST, { cookie: app.cookie, [UI_SECRET_HEADER]: app.secret });
    expect(answer.status).toBe(503);
  });
});

describe("signing in to the web UI", () => {
  it("gives a cookie the browser keeps and a secret for the tab, and runs its requests as that person", async () => {
    const { directory, sessionId } = await hub();
    const bridge = await bridgeOf(directory);
    const nobody = await post(bridge, UI_AUTH_STATE_PATH);
    expect(await nobody.json()).toEqual({ mode: "hub" });

    const answer = await tryIn(bridge);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("set-cookie")).toMatch(
      new RegExp(`^tavi_sign_in_${String(bridge.port)}=[\\w-]{43}; HttpOnly; SameSite=Strict; Path=/; Max-Age=(2592000|2591999)$`),
    );
    const cookie = (answer.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const { secret, person } = (await answer.json()) as UiSignedInAnswer;
    expect(person).toEqual({ id: "operator", name: "Admin" });
    expect(await (await post(bridge, UI_AUTH_STATE_PATH, {}, { cookie })).json()).toEqual({ mode: "hub", person });

    const tab = await openTab(bridge, { cookie, secret }, sessionId);
    expect(tab.ready).toBe(true);
    const devices = await tab.ask("people", { action: "sign-ins" });
    expect(devices).toMatchObject({ ok: true, result: { signIns: [{ label: "Safari on iPhone", via: "loopback" }] } });
    // The request named the sign-in: a terminal link's page has none.
    const { signIns, current } = (devices as { result: { signIns: { id: string }[]; current?: string } }).result;
    expect(current).toBe(signIns[0]?.id);

    // Without "Keep me signed in" the cookie goes when the browser is closed.
    expect((await tryIn(bridge, { keep: false })).headers.get("set-cookie")).not.toContain("Max-Age");
  });

  it("opens a second tab with no link, and lasts through a restart of tavi ui", async () => {
    const { directory, sessionId } = await hub();
    const first = await bridgeOf(directory);
    const auth = await signIn(first);
    const second = await authOf(await post(first, UI_TAB_PATH, {}, { cookie: auth.cookie }));
    expect((await openTab(first, second, sessionId)).ready).toBe(true);
    await first.close();

    const again = await bridgeOf(directory, { port: first.port });
    // The secret was the old process's: the page asks for another on its cookie.
    expect(await ownerAnswers(again, auth)).toBe(401);
    const renewed = await post(again, UI_TAB_PATH, {}, { cookie: auth.cookie });
    expect(renewed.headers.get("set-cookie")).toContain(`${auth.cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=`);
    const fresh = await authOf(renewed);
    expect(await ownerAnswers(again, fresh)).toBe(200);
    expect((await openTab(again, fresh, sessionId)).ready).toBe(true);
  });

  it("answers only the page, by POST, and takes no cookie for a secret", async () => {
    const { directory, sessionId } = await hub();
    const bridge = await bridgeOf(directory);
    const { cookie } = await signIn(bridge);
    for (const path of [UI_SIGN_IN_PATH, UI_SIGN_OUT_PATH, UI_AUTH_STATE_PATH, UI_TAB_PATH]) {
      expect((await fetch(`${bridge.origin}${path}`)).status, path).toBe(405);
      for (const origin of ["http://evil.example", `http://localhost:${String(bridge.port)}`, "null"])
        expect((await post(bridge, path, {}, { origin, cookie })).status, path).toBe(403);
    }
    expect((await tryIn(bridge, { name: "" })).status).toBe(400);
    expect((await tryIn(bridge, { password: "x".repeat(5_000) })).status).toBe(413);
    expect(await ownerAnswers(bridge, { cookie, secret: "x".repeat(43) })).toBe(401);
    expect((await openTab(bridge, { cookie, secret: "x".repeat(43) }, sessionId)).closedWith()).toBe(UI_CLOSE.unauthenticated);
    // A cookie nobody has is nobody's.
    const made = `${cookie.split("=")[0] ?? ""}=${"x".repeat(43)}`;
    expect((await post(bridge, UI_TAB_PATH, {}, { cookie: made })).status).toBe(401);
    // Another server on this host may have set a cookie of the name too.
    expect((await post(bridge, UI_TAB_PATH, {}, { cookie: `${made}; ${cookie}` })).status).toBe(200);
  });

  it("says 503 while no owner serves, which is not to be signed out", async () => {
    const { directory, stop } = await hub();
    const bridge = await bridgeOf(directory);
    const { cookie, secret } = await signIn(bridge);
    await stop();
    for (const path of [UI_AUTH_STATE_PATH, UI_TAB_PATH]) expect((await post(bridge, path, {}, { cookie })).status, path).toBe(503);
    expect(await ownerAnswers(bridge, { cookie, secret })).toBe(503);
    expect((await tryIn(bridge)).status).toBe(503);
  });

  it("keeps a terminal link's page the main admin's in a browser that is also signed in", async () => {
    const { directory, sessionId } = await hub();
    const bridge = await bridgeOf(directory);
    const [person, link] = [await signIn(bridge), await linked(bridge)];
    const cookie = `${link.cookie}; ${person.cookie}`;
    const [byLink, byName] = [
      await openTab(bridge, { cookie, secret: link.secret }, sessionId),
      await openTab(bridge, { cookie, secret: person.secret }, sessionId),
    ];
    expect(await byLink.ask("people", { action: "me" })).not.toHaveProperty("result.signInId");
    expect(await byName.ask("people", { action: "me" })).toHaveProperty("result.signInId");
    // Signing out ends both: the browser holds nothing afterwards.
    const out = await post(bridge, UI_SIGN_OUT_PATH, {}, { cookie });
    expect(out.headers.getSetCookie().map((one) => one.replace(/;.*Max-Age/, " Max-Age"))).toEqual([
      `tavi_sign_in_${String(bridge.port)}= Max-Age=0`,
      `tavi_ui_${String(bridge.port)}= Max-Age=0`,
    ]);
    await waitFor(() => byLink.closedWith() !== undefined && byName.closedWith() !== undefined);
    expect([
      await ownerAnswers(bridge, { cookie, secret: link.secret }),
      await ownerAnswers(bridge, { cookie, secret: person.secret }),
    ]).toEqual([401, 401]);
  });
});

describe("a sign-in that ends", () => {
  it("closes a tab that only listens within a second, and its cookie is nobody's at once", async () => {
    const { directory, sessionId, setPassword } = await hub();
    const bridge = await bridgeOf(directory);
    const auth = await signIn(bridge);
    const tab = await openTab(bridge, auth, sessionId);
    await setPassword("four wooden garden chairs");
    await waitFor(() => tab.closedWith() !== undefined, 1_000);
    expect(tab.closedWith()).toBe(UI_CLOSE.sessionExpired);
    expect((await post(bridge, UI_TAB_PATH, {}, { cookie: auth.cookie })).status).toBe(401);
    expect(await ownerAnswers(bridge, auth)).toBe(401);
  });

  it("closes the tabs of a browser that signs out, and no other's", async () => {
    const { directory, sessionId } = await hub();
    const bridge = await bridgeOf(directory);
    const [phone, laptop] = [await signIn(bridge), await signIn(bridge)];
    const [onPhone, onLaptop] = [await openTab(bridge, phone, sessionId), await openTab(bridge, laptop, sessionId)];
    expect((await post(bridge, UI_SIGN_OUT_PATH, {}, { cookie: phone.cookie })).status).toBe(200);
    await waitFor(() => onPhone.closedWith() !== undefined);
    expect(await onLaptop.ask("people", { action: "sign-ins" })).toMatchObject({ result: { signIns: [{ label: "Safari on iPhone" }] } });
    // Signing in again on one browser takes the place of what it held.
    await tryIn(bridge, {}, { cookie: laptop.cookie });
    await waitFor(() => onLaptop.closedWith() !== undefined);
  });

  it("closes a tab at its next request when the bridge was not told", async () => {
    const { directory, sessionId, setPassword } = await hub();
    const bridge = await bridgeOf(directory, { dial: watchedDialer(directory, { deaf: true }).dial });
    const tab = await openTab(bridge, await signIn(bridge), sessionId);
    await setPassword("four wooden garden chairs");
    expect(await tab.ask("tasks", {})).toMatchObject({ ok: false, error: { code: "SESSION_ENDED" } });
    await waitFor(() => tab.closedWith() === UI_CLOSE.sessionExpired);
  });

  it("gives no tab to a session that ended while the owner was asked about another cookie", async () => {
    const { directory, sessionId, setPassword } = await hub();
    let at = Date.now();
    let held: { readonly reached: () => void; readonly released: Promise<void> } | undefined;
    const { dial } = watchedDialer(directory, {
      instead: (action, asking) => {
        if (action !== "resolve" || held === undefined) return undefined;
        const { reached, released } = held;
        reached();
        return released.then(asking);
      },
    });
    const bridge = await bridgeOf(directory, { dial, now: () => at });
    /** Open a tab while the owner is slow to answer, and do something meanwhile. */
    const meanwhile = async (auth: Auth, happens: () => Promise<unknown>) => {
      let release = (): void => undefined;
      let reached = (): void => undefined;
      const asked = new Promise<void>((resolve) => (reached = resolve));
      held = { reached, released: new Promise<void>((resolve) => (release = resolve)) };
      const opening = openTab(bridge, auth, sessionId).then(
        (tab) => tab.ready,
        () => false,
      );
      await asked;
      held = undefined;
      await happens();
      release();
      return await opening;
    };
    const unknown = `tavi_sign_in_${String(bridge.port)}=${"x".repeat(43)}`;
    const link = await linked(bridge);
    const both = { cookie: `${link.cookie}; ${unknown}`, secret: link.secret };
    // The terminal link's own session: signed out by a request that holds nothing else.
    expect(await meanwhile(both, async () => await post(bridge, UI_SIGN_OUT_PATH, {}, { cookie: link.cookie }))).toBe(false);
    const person = await signIn(bridge);
    const two = { cookie: `${person.cookie}; ${unknown}`, secret: person.secret };
    expect(await meanwhile(two, async () => undefined)).toBe(true);
    at += 1;
    expect(await meanwhile(two, async () => await setPassword("four wooden garden chairs"))).toBe(false);
  });

  it("goes on with an owner that restarts: who is signed in keeps the tab's secret, and who was signed out meanwhile is", async () => {
    const { directory, stop } = await hub();
    const bridge = await bridgeOf(directory);
    const [phone, laptop] = [await signIn(bridge), await signIn(bridge)];
    await stop();
    const store = await SqliteStore.open({ databasePath: join(directory, "tavi.sqlite") });
    const now = new Date().toISOString();
    const live = await store.repositories.people.liveSignIns(now);
    expect(live).toHaveLength(2);
    // Whichever it was, one of the two is over when the owner comes back.
    await store.repositories.people.endSignIn(live[0]?.id ?? "", now);
    await store.close();

    const again = await hubOwner(directory, running);
    const [onPhone, onLaptop] = [await ownerAnswers(bridge, phone), await ownerAnswers(bridge, laptop)];
    expect([onPhone, onLaptop].sort()).toEqual([200, 401]);
    // The new owner is listened to as the old one was.
    const tab = await openTab(bridge, onPhone === 200 ? phone : laptop, again.sessionId);
    expect(tab.ready).toBe(true);
    await again.setPassword("four wooden garden chairs");
    await waitFor(() => tab.closedWith() === UI_CLOSE.sessionExpired, 1_000);
  });

  it("says so when the owner could not be told of a sign-out, and signs the browser out all the same", async () => {
    const { directory } = await hub();
    const { dial } = watchedDialer(directory, {
      instead: (action) =>
        action === "end" ? Promise.resolve({ ok: false, error: { code: "INTERNAL", message: "disk full at /srv/tavi" } }) : undefined,
    });
    const log: string[] = [];
    const bridge = await bridgeOf(directory, { dial, log: (line) => log.push(line) });
    const out = await post(bridge, UI_SIGN_OUT_PATH, {}, { cookie: (await signIn(bridge)).cookie });
    expect(out.status).toBe(503);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(((await out.json()) as UiRefusal).i18n).toEqual({ key: "error.people.signOutUntold" });
    expect(log.join("\n")).toContain("could not be told of a sign-out");
  });

  it("goes by the owner's answer about a cookie for half a minute, and then asks again", async () => {
    const { directory } = await hub();
    let at = Date.now();
    const { dial, asked } = watchedDialer(directory);
    const bridge = await bridgeOf(directory, { dial, now: () => at });
    const { cookie } = await signIn(bridge);
    const resolved = (): number => asked.filter((action) => action === "resolve").length;
    for (let tab = 0; tab < 3; tab += 1) await post(bridge, UI_TAB_PATH, {}, { cookie });
    expect(resolved()).toBe(0);
    at += 30_000;
    await Promise.all([post(bridge, UI_TAB_PATH, {}, { cookie }), post(bridge, UI_TAB_PATH, {}, { cookie })]);
    expect(resolved()).toBe(1);
    expect(asked.filter((action) => action === "watch")).toHaveLength(1);
  });

  it("adds under a millisecond to a request with a cookie it knows", async () => {
    const { directory } = await hub();
    const bridge = await bridgeOf(directory);
    const { cookie } = await signIn(bridge);
    const took = async (headers: Record<string, string>, status: number): Promise<number> => {
      const from = performance.now();
      const answer = await post(bridge, UI_TAB_PATH, {}, headers);
      await answer.arrayBuffer();
      expect(answer.status).toBe(status);
      return performance.now() - from;
    };
    const median = (times: readonly number[]): number => times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)] ?? 0;
    const known: number[] = [];
    const none: number[] = [];
    // In turn, so that whatever else the computer does weighs on both.
    for (let round = 0; round < 200; round += 1) {
      none.push(await took({}, 401));
      known.push(await took({ cookie }, 200));
    }
    expect(median(known) - median(none)).toBeLessThan(1);
  });

  it("asks the owner nothing for a page that has no such cookie", async () => {
    const { directory, sessionId } = await hub();
    const { dial, asked } = watchedDialer(directory);
    const bridge = await bridgeOf(directory, { dial });
    expect((await openTab(bridge, await linked(bridge), sessionId)).ready).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("a bridge anyone on the network can reach", () => {
  it("outlives clients that leave before their upgrade is answered", async () => {
    const { directory } = await hub();
    const bridge = await bridgeOf(directory);
    for (const cookie of ["", `Cookie: tavi_sign_in_${String(bridge.port)}=${"x".repeat(43)}\r\n`])
      for (let client = 0; client < 10; client += 1)
        await new Promise<void>((resolve) => {
          const socket = connect(bridge.port, "127.0.0.1", () => {
            socket.write(
              `GET ${UI_IPC_PATH} HTTP/1.1\r\nHost: 127.0.0.1:${String(bridge.port)}\r\nOrigin: ${bridge.origin}\r\n${cookie}` +
                "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n",
              () => socket.resetAndDestroy(),
            );
          });
          socket.on("error", () => undefined);
          socket.on("close", () => resolve());
        });
    // An error nobody handled would have ended the process, and fails this run.
    expect((await tryIn(bridge)).status).toBe(200);
  });

  it("holds a few upgrades while the owner is slow to answer, and refuses the rest", async () => {
    const { directory } = await hub();
    const { dial } = watchedDialer(directory, { instead: (action) => (action === "resolve" ? new Promise(() => undefined) : undefined) });
    const bridge = await bridgeOf(directory, { dial, maxPendingTabs: 2 });
    const upgrades = Array.from({ length: 6 }, (_, one) =>
      upgradeOf(bridge, `tavi_sign_in_${String(bridge.port)}=${String(one).repeat(43)}`),
    );
    await waitFor(() => upgrades.filter((upgrade) => upgrade.status() === 503).length === 4);
    expect(upgrades.filter((upgrade) => upgrade.status() === undefined)).toHaveLength(2);
  });

  it("keeps the owner's own failures to its log, and listens again once it can", async () => {
    const { directory } = await hub();
    const failing = new Set(["enter", "watch"]);
    let out = { code: "INTERNAL", message: "SQLITE_IOERR at /srv/tavi/tavi.sqlite" };
    const { dial, asked } = watchedDialer(directory, {
      instead: (action) => (failing.has(action) ? Promise.resolve({ ok: false, error: out }) : undefined),
    });
    const log: string[] = [];
    const bridge = await bridgeOf(directory, { dial, log: (line) => log.push(line) });
    const refused = async (): Promise<void> => {
      const answer = await tryIn(bridge);
      expect(answer.status).toBe(503);
      expect(await answer.text()).not.toContain("SQLITE");
    };
    await refused();
    failing.delete("watch");
    await refused();
    for (const action of ["watch", "enter"]) expect(log.join("\n")).toContain(`could not answer ${action}: INTERNAL: SQLITE_IOERR`);
    expect(log.join("\n")).not.toContain(PASSWORD);
    failing.clear();
    await signIn(bridge);
    // The owner is out of something else than its turns at a password.
    out = { code: "BUDGET_EXCEEDED", message: "SQLITE queue is full" };
    failing.add("enter");
    await refused();
    expect(log.at(-1)).toContain("could not answer enter: BUDGET_EXCEEDED: SQLITE queue is full");
    expect(asked.filter((action) => action === "watch")).toHaveLength(2);
  });
});

describe("wrong passwords", () => {
  it("are refused in one way, and the next try at the name waits", async () => {
    const { directory } = await hub();
    const bridge = await bridgeOf(directory);
    const wrong = await tryIn(bridge, { password: "not the password" });
    const unknown = await tryIn(bridge, { name: "Nobody" });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    const said = (await wrong.json()) as UiRefusal;
    expect(said.i18n).toEqual({ key: "error.people.wrongSignIn" });
    expect(await unknown.json()).toEqual(said);
    const soon = await tryIn(bridge);
    expect(soon.status).toBe(429);
    expect(soon.headers.get("retry-after")).toBe("1");
    expect(((await soon.json()) as UiRefusal).retryAfterMs).toBeGreaterThan(0);
  });

  it("are not said of too many at once, which counts against nobody", async () => {
    const { directory } = await hub();
    const bridge = await bridgeOf(directory);
    let full = true;
    const others = Array.from({ length: 64 + PASSWORDS_AT_ONCE }, async () => {
      while (full) await verifyPassword("x", undefined).catch(async () => await delay(1));
    });
    // One more than the wrong ones an address may have.
    const answers: Response[] = [];
    for (let time = 0; time < 11; time += 1) answers.push(await tryIn(bridge));
    full = false;
    await Promise.all(others);
    for (const answer of answers) {
      expect(answer.status).toBe(429);
      expect(await answer.text()).toContain("error.people.busy");
    }
    await signIn(bridge);
  });

  it("make their address wait ten minutes after ten, whatever the names and however fast", async () => {
    const { directory } = await hub();
    let at = Date.now();
    const bridge = await bridgeOf(directory, { now: () => at });
    // A right one takes nothing off the count.
    await signIn(bridge);
    const tried = await Promise.all(
      Array.from({ length: 14 }, async (_, name) => (await tryIn(bridge, { name: `Name ${String(name)}` })).status),
    );
    expect(tried.filter((status) => status === 401)).toHaveLength(10);
    expect(tried.filter((status) => status === 429)).toHaveLength(4);
    const refused = await tryIn(bridge);
    expect([refused.status, refused.headers.get("retry-after")]).toEqual([429, "600"]);
    at += 10 * 60_000;
    expect((await tryIn(bridge)).status).toBe(200);
  });
});

describe("what a request tells of its browser", () => {
  it("names the device as its person knows it", () => {
    const chrome = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0";
    for (const [label, userAgent] of [
      ["Safari on iPhone", IPHONE],
      ["Chrome on iPhone", IPHONE.replace("Version/18.1", "CriOS/131.0.6778.73")],
      ["Chrome on Windows", `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36`],
      ["Edge on Windows", `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/131.0.0.0`],
      ["Samsung Internet on Android", `Mozilla/5.0 (Linux; Android 14; SM-S921B) SamsungBrowser/27.0 ${chrome} Mobile Safari/537.36`],
      ["Firefox on Linux", "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"],
      [
        "Safari on Mac",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      ],
      ["Browser", "curl/8.7.1"],
      ["Browser", undefined],
    ] as const)
      expect(deviceLabel(userAgent)).toBe(label);
  });

  it("tells the phone app from the browser it is made of", () => {
    expect(deviceLabel(`TaviApp/0.1.0 (iPhone) ${IPHONE}`)).toBe("Tavi app on iPhone");
    expect(deviceLabel(`${IPHONE} TaviApp/0.1.0`)).toBe("Safari on iPhone");
  });

  it("tells the network by the address, an IPv4 one written as IPv6 included", () => {
    for (const [via, addresses] of [
      ["loopback", ["127.0.0.1", "::1", "::ffff:127.0.0.1"]],
      ["lan", ["192.168.1.20", "10.0.0.7", "172.31.0.1", "::ffff:192.168.1.20", "fe80::1%en0", "fd12:3456::1"]],
      ["tailscale", ["100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::5"]],
      ["public", ["203.0.113.9", "100.128.0.1", "172.32.0.1", "2001:db8::1", ""]],
    ] as const)
      for (const address of addresses) expect(viaOf(address), address).toBe(via);
  });

  it("counts an IPv6 household as one", () => {
    expect(countedAs("2001:db8:1:2:aaaa::1")).toBe(countedAs("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
    expect(countedAs("2001:db8:1:2::1")).not.toBe(countedAs("2001:db8:1:3::1"));
    expect(countedAs("fe80::1%en0")).toBe("fe80:0:0:0::/64");
    expect(countedAs("::ffff:192.168.1.20")).toBe("192.168.1.20");
  });
});

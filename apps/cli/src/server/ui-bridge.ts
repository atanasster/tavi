import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, isIPv6 } from "node:net";
import type { Duplex } from "node:stream";
import { extname, join, relative, sep } from "node:path";

import {
  FrameReader,
  IPC_MAX_FRAME_BYTES,
  IPC_MAX_MESSAGE_CHARS,
  IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION,
  IPC_MAX_SUBSCRIPTION_BACKLOG_BYTES,
  IPC_PROTOCOL_VERSION,
  UI_CLOSE,
  UI_IPC_PATH,
  DISPLAY_LAN_PATH,
  DISPLAY_MAX_SINKS,
  UI_ASK_PATH,
  UI_OWNER_PATH,
  UI_SECRET_HEADER,
  UI_SESSION_COOKIE,
  UI_SIGN_IN_COOKIE,
  IPC_SESSION_ENDED,
  UI_SESSION_PATH,
  type UiAskAnswer,
  UiAskRequestSchema,
  UiSessionRequestSchema,
  PluginUiAnswerSchema,
  encodeFrame,
  isUiBridgeCommand,
  type IpcFrame,
  englishOf,
  navPath,
} from "@tavi/contracts";
import { isLocale } from "@tavi/contracts/i18n";
import { clip, definedOnly, errorMessage } from "@tavi/contracts/util";
import {
  CLIENT_DISCONNECTED,
  CLIENT_TIMEOUT,
  type ClientResponse,
  type Connection,
  type LiveFrame,
  type OrphanResponse,
  type SubscriptionEvent,
} from "@tavi/client/node";
import { securityHeaders, serialLock, sha256Hex } from "@tavi/node-kit";
import { createTrustedProxies } from "@tavi/runtime";
import { WebSocketServer, type WebSocket } from "ws";
import type { z } from "zod";

import type { OwnerFollower } from "./follow-owner.js";
import { discoveryDialer, type OwnerDialer } from "./owner-dialer.js";
import { followHub } from "./ui-hub.js";
import { relayDisplayScreen, webSocketScreen } from "./display-relay.js";
import { cookiesNamed, createUiAuth, UNREACHABLE, type PageSession } from "./ui-auth.js";

import { isForwarded, peerOf } from "./peer.js";
import { createPluginUiRoute, isPlainNetwork, pluginFrameSource } from "./plugin-ui-route.js";
import { openPageAnnouncer } from "../features/hub/announce.js";
import { servedHosts, type HubNetwork } from "../features/hub/hosts.js";
import type { Announce } from "../shared/announcer.js";
import { takeUiLink, UI_PROOF_PATH, uiProof } from "../shared/ui-links.js";
import { oauthCallbackPage } from "../features/oauth/flow.js";

/** Where a provider sends the browser back after an OAuth sign-in. */
const OAUTH_CALLBACK_PATH = "/oauth/callback";

export { UI_CLOSE } from "@tavi/contracts";

/**
 * `tavi ui`'s bridge: a loopback HTTP and WebSocket server,
 * its own process, carrying IPC frames between browser tabs and the owner of a
 * data directory over **one** IPC connection.
 *
 * Hardened as a listener, because a browser is a confused deputy for every
 * site it visits:
 * - bound to `127.0.0.1` and asserted so before a URL is printed; one origin,
 *   `http://127.0.0.1:<port>`, a navigation to `localhost` redirected to it
 *   (`tavi device ui --listen <address>`: that one address of this machine instead,
 *   its origin the only one, for a phone on the same network);
 * - on the network as well when it is told to (`serveOn`), at the addresses it is
 *   given and for the hosts it is given, any other `Host` refused: a page's origin
 *   is the host it was asked at. A terminal link opens the bridge's own origin
 *   only; anywhere else a person signs in;
 * - three request classes, each with its own check — *bootstrap* (the page,
 *   its assets and its routes: `Host`, and `Sec-Fetch-Site` when present;
 *   a route is what a deep link or a refresh on one asks for),
 *   *exchange* (the one-time token for a session, and the sign-in requests of
 *   `ui-auth.ts`: `Host`, exact `Origin`) and
 *   *API and upgrade* (`Host`, exact `Origin`, the session cookie **and** its
 *   secret);
 * - one upgrade router, which destroys every upgrade it does not route;
 * - the command allowlist enforced here, whatever the page sends.
 *
 * Tabs share the IPC connection: each request is forwarded under an id the
 * bridge mints (its tab's prefix, a counter, the tab's own id), and each
 * subscription is routed to the tab that opened it. A tab that stops reading
 * is closed once its buffer passes its bound, and its subscriptions are
 * dropped — the others are untouched. A tab holds at most its share of the
 * owner's subscriptions. When the owner goes, every tab is closed; the next
 * page to ask is answered by whatever owner discovery names then.
 */

/** A one-time token's life: long enough to open a browser, short enough that a stale link is dead. */
const UI_TOKEN_TTL_MS = 60_000;
/** A session's life, from its exchange: a working day, then a new link. */
const UI_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** Sessions held at once; the oldest is forgotten beyond this. */
const UI_MAX_SESSIONS = 32;
/** Authenticated tabs at once. */
const UI_MAX_TABS = 64;
/**
 * Tabs past the upgrade and not yet past their `hello`, at once. Apart from
 * `UI_MAX_TABS`: an upgrade needs only the cookie, which another loopback
 * server can replay, so tabs that never authenticate must not take the
 * page's places.
 */
const UI_MAX_PENDING_TABS = 8;
/**
 * Subscriptions one tab may hold, opening ones included: a quarter of what the
 * owner allows one person, so no tab can take them all.
 */
export const UI_MAX_TAB_SUBSCRIPTIONS = IPC_MAX_SUBSCRIPTIONS_PER_CONNECTION / 4;
/** Bytes a tab may leave unread before it is closed: one subscription's backlog. */
const UI_TAB_BUFFER_BYTES = IPC_MAX_SUBSCRIPTION_BACKLOG_BYTES;
/**
 * The largest WebSocket message a tab may send: one frame at the owner's own
 * bound, which admits a `run` of the longest prompt the owner accepts
 * (`IPC_MAX_PROMPT_CHARS`, escaped), so a prompt the TUI can send is not
 * refused from a browser.
 */
export const UI_MAX_MESSAGE_BYTES = IPC_MAX_FRAME_BYTES;
/**
 * A tab's unread bytes past which a live browser-view frame is dropped rather
 * than sent — and acknowledged to the owner by the bridge itself, so the
 * watch's credit is never lost. Well under
 * `UI_TAB_BUFFER_BYTES`: live traffic never closes a tab for falling behind.
 */
const UI_LIVE_FRAME_DROP_BYTES = 1024 * 1024;
/** Connections one of the network's addresses holds at once: a household's browsers many times over. */
const UI_NETWORK_CONNECTIONS = 512;
/** How long a tab has to send its `hello`. */
const UI_HELLO_DEADLINE_MS = 2_000;
/** Screens on the LAN connected at once, paired or pairing: twice the screens an owner holds. */
const DISPLAY_LAN_SOCKETS = DISPLAY_MAX_SINKS * 2;
/** Ping period; a tab that has not answered the previous ping by the next is gone. */
const UI_HEARTBEAT_MS = 15_000;
/**
 * How long the bridge waits on the owner for a tab's request. Longer than
 * any client deadline: the page times out first and decides what to do; the
 * bridge only needs to forget a request eventually.
 */
const UI_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
/** The largest HTTP body the bridge reads. */
export const UI_MAX_BODY_BYTES = 4 * 1024;
/** The largest one at `UI_ASK_PATH`, from somebody who is signed in: a device's description, with its JSON escapes. */
export const UI_MAX_ASK_BYTES = 32 * 1024;
/** Longest request id a tab may use: the bridge's prefix fits within the contract's 128. */
const MAX_TAB_REQUEST_ID = 96;

/** Listen on `address`, or reject why not. */
const listening = async (server: Server, port: number, address: string): Promise<void> =>
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => {
      server.off("error", reject);
      resolve();
    });
  });

/** What listens on every address of the computer, as `URL` writes them: an IPv4 one inside IPv6 included. */
const EVERY_ADDRESS: ReadonlySet<string> = new Set(["0.0.0.0", "[::]", "[::ffff:0:0]"]);
/** Why a page or a screen is closed when its host is no longer served. */
const GIVEN_UP = "this address is no longer served";

export interface UiBridgeOptions {
  readonly dataDirectory: string;
  /** The built canvas; a placeholder page is served when it is absent. */
  readonly staticDirectory?: string;
  /** `0`, any free port, by default. */
  readonly port?: number;
  /** Connection-lifecycle lines, one per call. */
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly dial?: OwnerDialer;
  readonly tokenTtlMs?: number;
  readonly sessionTtlMs?: number;
  readonly tabBufferBytes?: number;
  /** A tab's unread bytes past which a live frame is dropped and acknowledged; `UI_LIVE_FRAME_DROP_BYTES` otherwise. */
  readonly liveFrameDropBytes?: number;
  readonly heartbeatMs?: number;
  readonly helloDeadlineMs?: number;
  readonly maxTabs?: number;
  readonly maxPendingTabs?: number;
  readonly maxSessions?: number;
  /**
   * The address to listen on: a test's way to see a bind that is not the
   * loopback literal refused. The bridge serves only `127.0.0.1` whatever
   * this says.
   */
  readonly listenAddress?: string;
  /**
   * An address of this machine on its network (`tavi device ui --listen`): bound and asserted in place of
   * `127.0.0.1`, and its origin the one origin. Every check stays: the one-time link, the session cookie and its secret.
   */
  readonly lanAddress?: string;
  /** The port to listen on when `port` is not given and this one is free. */
  readonly preferredPort?: number;
  /** Where on the network it is served from the start; `serveOn` changes it. */
  readonly network?: HubNetwork;
  /** Serve the network where the owner says, from now on (`tavi hub`), in place of `network`. */
  readonly followsHub?: boolean;
  /** How a bridge that follows the hub says on the network where it is; a test's own. */
  readonly announce?: Announce;
  /** The owner came back speaking another IPC protocol: this bridge can serve it no more. */
  readonly onOtherProtocol?: () => void;
  /** A test's shorter timings for the screens on `/display/socket`. */
  readonly display?: { readonly helloMs?: number; readonly checkMs?: number };
}

export interface UiBridge {
  /** `http://127.0.0.1:<port>`, or the `lanAddress`'s: its own origin, whatever else it is served at. */
  readonly origin: string;
  readonly port: number;
  /** A fresh one-time token, as the link a browser opens: `<origin>/#<token>`. */
  mintLink(): string;
  /**
   * Serve the network at these addresses and hosts, and nowhere else on it: what is no longer among them is closed,
   * its tabs with it. Answers the addresses that could not be listened on, to be tried again (one not up yet).
   */
  serveOn(network: HubNetwork): Promise<readonly string[]>;
  /** Tabs connected now, authenticated or not. */
  tabs(): number;
  close(): Promise<void>;
}

/** A terminal link's session. */
interface Session extends PageSession<Tab> {
  readonly id: string;
  readonly expiresAt: number;
}

interface Tab {
  readonly id: number;
  /** The origin its page was loaded from. */
  readonly origin: string;
  /** The address it came in from: its own, or that of what passed it on. */
  readonly peer: string;
  readonly prefix: string;
  readonly socket: WebSocket;
  /** The sessions its cookies are, and from its `hello` on the one whose secret it said alone. */
  sessions: readonly PageSession<Tab>[];
  /** The session its `hello` named: whose its requests are. */
  session?: PageSession<Tab>;
  readonly subscriptions: Set<string>;
  /** The tab's request ids in flight. */
  readonly pending: Set<string>;
  /** Forwarded ids of the `run`/`subscribe` requests in flight, and then of the subscriptions they opened. */
  readonly opening: Set<string>;
  /** Each subscription by the forwarded id of the request that opened it: how an owner's BACKLOG drop is matched. */
  readonly openedBy: Map<string, string>;
  authenticated: boolean;
  alive: boolean;
  closed: boolean;
}

interface StaticFile {
  readonly body: Buffer;
  readonly type: string;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const PLACEHOLDER = Buffer.from(
  '<!doctype html><html><head><meta charset="utf-8"><title>tavi</title></head>' +
    "<body><p>The tavi web canvas is not built in this install.</p></body></html>",
);

/** Start the bridge; resolves once it listens on the loopback address, and says so. */
export async function startUiBridge(options: UiBridgeOptions): Promise<UiBridge> {
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  const dial =
    options.dial ?? discoveryDialer(options.dataDirectory, { log, ...definedOnly({ onOtherProtocol: options.onOtherProtocol }) });
  const tokenTtlMs = options.tokenTtlMs ?? UI_TOKEN_TTL_MS;
  const sessionTtlMs = options.sessionTtlMs ?? UI_SESSION_TTL_MS;
  const tabBufferBytes = options.tabBufferBytes ?? UI_TAB_BUFFER_BYTES;
  const liveFrameDropBytes = options.liveFrameDropBytes ?? UI_LIVE_FRAME_DROP_BYTES;
  const maxTabs = options.maxTabs ?? UI_MAX_TABS;
  const maxPendingTabs = options.maxPendingTabs ?? UI_MAX_PENDING_TABS;
  const maxSessions = options.maxSessions ?? UI_MAX_SESSIONS;
  const files = loadStatic(options.staticDirectory);

  /** Token digests to their expiry: a token is consumed by deleting it, in one synchronous step. */
  const tokens = new Map<string, number>();
  const sessions = new Map<string, Session>();
  const tabs = new Set<Tab>();
  /** Subscriptions to the tab that opened them. */
  const routes = new Map<string, Tab>();
  /** Upgrades waiting for the owner to say whose their cookie is: they hold a pending tab's place. */
  const waitingUpgrades = new Set<Duplex>();
  let tabCounter = 0;
  let requestCounter = 0;
  let owner: Connection | undefined;
  let dialing: Promise<Connection | undefined> | undefined;
  let closing = false;
  let hub: OwnerFollower | undefined;
  /** Screens on the LAN connected now (`/display/socket`), attached or not: the origin each came by, and whether it answered the last ping. */
  const screens = new Set<{ readonly socket: WebSocket; readonly origin: string; readonly peer: string; alive: boolean }>();

  const answer = (request: IncomingMessage, response: ServerResponse): void => {
    handle(request, response).catch(() => {
      if (!response.headersSent) respond(response, 500, { error: "internal" });
      else response.destroy();
    });
  };
  const server: Server = createServer(answer);
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: UI_MAX_MESSAGE_BYTES });

  const at = options.lanAddress ?? options.listenAddress ?? "127.0.0.1";
  const wantedPort = options.port ?? options.preferredPort ?? 0;
  await listening(server, wantedPort, at).catch(async (error: unknown) => {
    // Another program has the preferred one, or this user may not take it: the page is of use at any.
    if (options.port !== undefined || options.preferredPort === undefined) throw error;
    await listening(server, 0, at);
  });
  const address = server.address();
  // `listen` on a name can bind dual-stack; nothing is printed or opened until
  // the bound address is the loopback literal (or the one network address asked for).
  const expected = options.lanAddress ?? "127.0.0.1";
  if (address === null || typeof address === "string" || address.address !== expected) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error(`tavi ui bound ${JSON.stringify(address)}, not ${expected}`);
  }
  const port = address.port;
  const host = `${isIPv6(expected) ? `[${expected}]` : expected}:${port}`;
  // As a browser says it: with no port on 80.
  const origin = new URL(`http://${host}`).origin;
  const cookieName = `${UI_SESSION_COOKIE}_${port}`;
  let hosts = servedHosts(origin, port);
  const proxies = createTrustedProxies();
  /** The network's listeners by their address, each with the connections that came in on it. */
  const listeners = new Map<string, { readonly server: Server; readonly port: number; readonly sockets: Set<Duplex> }>();
  const auth = createUiAuth<Tab>({
    connection: ownerConnection,
    nextRequestId: () => {
      requestCounter += 1;
      return `ui.auth.${requestCounter}`;
    },
    now,
    log,
    cookieNameOf: (request) => {
      const { protocol, port: at } = new URL(originOf(request) ?? origin);
      return `${UI_SIGN_IN_COOKIE}_${at === "" ? (protocol === "https:" ? "443" : "80") : at}`;
    },
    isSecure: (request) => originOf(request)?.startsWith("https://") === true,
    peerOf: (request) => peerOf(request, proxies, originOf(request)),
    readPagePost,
    fromPage,
    respond,
    endLinkSession: (request) => {
      const session = linkSession(request);
      if (session === undefined) return undefined;
      endSession(session);
      return `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
    },
    onEnded: closeTabsOf,
  });
  const onNetwork = (request: IncomingMessage): boolean => [...listeners.values()].some((listener) => listener.sockets.has(request.socket));
  const settled = new WeakMap<IncomingMessage, { readonly origin: string | undefined }>();
  /**
   * The origin of the page a request is for, by the host it was asked at; nothing for a host that is not served. Settled
   * as the request arrives: an https one whose address is given up while the owner is asked is no less an https one.
   */
  const originOf = (request: IncomingMessage): string | undefined => {
    const known = settled.get(request) ?? { origin: askedAt(request) };
    settled.set(request, known);
    return known.origin;
  };
  /** Whether what is open at an origin may stay so: the origin is still served, and what passed it on still trusted. */
  const isServed = ({ origin: at, peer }: { readonly origin: string; readonly peer: string }): boolean =>
    hosts.origins.has(at) && (!at.startsWith("https://") || proxies.trusts(peer));
  const askedAt = (request: IncomingMessage): string | undefined => {
    const { host } = request.headers;
    const proxied = proxies.trusts(request.socket.remoteAddress ?? "") ? hosts.originOf(host, "proxy") : undefined;
    // One passed on is asked at an https origin or at none: whoever is behind it is not on this computer, whatever host they name.
    if (proxied !== undefined || isForwarded(request, proxies)) return proxied;
    return hosts.originOf(host, onNetwork(request) ? "network" : "here");
  };
  // UI plugins' documents and files.
  const pluginUi = createPluginUiRoute({
    origin,
    dataDirectory: options.dataDirectory,
    ...(options.staticDirectory === undefined ? {} : { staticDirectory: options.staticDirectory }),
    log,
    lookup: async (pluginId, contentHash) => {
      const connection = await ownerConnection();
      if (connection === undefined) return {};
      requestCounter += 1;
      const answer = await connection.request("plugins", { action: "ui", pluginId, contentHash }, `ui.plugin.${requestCounter}`);
      const parsed = answer.ok ? PluginUiAnswerSchema.safeParse(answer.result) : undefined;
      if (parsed?.success !== true) return {};
      const matches = (entry: { readonly pluginId: string; readonly contentHash: string }) =>
        entry.pluginId === pluginId && entry.contentHash === contentHash;
      return { entry: parsed.data.entries.find(matches), icons: parsed.data.icons?.find(matches) };
    },
  });
  /**
   * The canvas's policy. A page carries a nonce of its own (`withStyleNonce`):
   * the `<style>`s a Radix select's scroll lock injects name it, and no
   * other inline style is allowed — never `unsafe-inline`.
   */
  const cspWith = (pageOrigin: string, styleNonce?: string): string =>
    [
      "default-src 'none'",
      "script-src 'self'",
      styleNonce === undefined ? "style-src 'self'" : `style-src 'self' 'nonce-${styleNonce}'`,
      "img-src 'self' data:",
      // A clip the page read from a chat's folder and plays from memory: no address of the network's.
      "media-src blob:",
      "font-src 'self'",
      "manifest-src 'self'",
      `connect-src 'self' ${pageOrigin.replace(/^http/u, "ws")}`,
      // Only UI plugins' sandboxed documents may be framed, and only by the canvas.
      `frame-src ${pluginFrameSource(pageOrigin)}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; ");
  const csp = cspWith(origin);

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    // Registering an upgrade listener makes Node accept every upgrade: anything
    // not routed here is destroyed, never left open.
    if (closing) {
      socket.destroy();
      return;
    }
    if (pathOf(request) === DISPLAY_LAN_PATH) {
      upgradeScreen(request, socket, head);
      return;
    }
    if (pathOf(request) !== UI_IPC_PATH) {
      socket.destroy();
      return;
    }
    if (!isFromPage(request) || !auth.mayBeSignedIn(request)) {
      upgradeTab(request, socket, head, []);
      return;
    }
    if (pendingTabs() >= maxPendingTabs) {
      refuseUpgrade(socket, "503 Service Unavailable");
      return;
    }
    // The owner is asked whose the cookie is; a browser that leaves meanwhile must not throw.
    socket.on("error", () => undefined);
    waitingUpgrades.add(socket);
    auth.sessionsOf(request).then(
      (signedIn) => {
        waitingUpgrades.delete(socket);
        if (socket.destroyed) return;
        if (closing) socket.destroy();
        else if (signedIn === UNREACHABLE && linkSession(request) === undefined) refuseUpgrade(socket, "503 Service Unavailable");
        else upgradeTab(request, socket, head, signedIn === UNREACHABLE ? [] : signedIn);
      },
      () => {
        waitingUpgrades.delete(socket);
        socket.destroy();
      },
    );
  };
  server.on("upgrade", upgrade);

  function upgradeTab(request: IncomingMessage, socket: Duplex, head: Buffer, signedIn: readonly PageSession<Tab>[]): void {
    // Looked for now, after any wait for the owner: a link's session may have ended meanwhile.
    const link = linkSession(request);
    const held = link === undefined ? signedIn : [link, ...signedIn];
    const pageOrigin = originOf(request);
    const peer = request.socket.remoteAddress ?? "";
    if (held.length === 0 || pageOrigin === undefined || !isServed({ origin: pageOrigin, peer })) {
      refuseUpgrade(socket, "401 Unauthorized");
      return;
    }
    // Full is not unauthorised: a page told 401 would ask for a new link.
    if (pendingTabs() >= maxPendingTabs || authenticatedTabs() >= maxTabs) {
      refuseUpgrade(socket, "503 Service Unavailable");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => openTab(ws, held, pageOrigin, peer));
  }

  const heartbeat = setInterval(() => {
    for (const tab of tabs) {
      if (!tab.alive) {
        log(`ui: tab ${tab.id} did not answer a ping; dropped`);
        forgetTab(tab);
        tab.socket.terminate();
        continue;
      }
      tab.alive = false;
      tab.socket.ping();
    }
    // A screen that went away without closing (a board off its Wi-Fi) gives its place back.
    for (const screen of screens) {
      if (!screen.alive) {
        screens.delete(screen);
        screen.socket.terminate();
        continue;
      }
      screen.alive = false;
      screen.socket.ping();
    }
    const at = now();
    for (const [digest, expiresAt] of tokens) if (expiresAt <= at) tokens.delete(digest);
    for (const session of sessions.values()) if (session.expiresAt <= at) endSession(session);
  }, options.heartbeatMs ?? UI_HEARTBEAT_MS);
  heartbeat.unref();

  log(`ui: listening on ${origin}`);

  /**
   * A screen on the LAN: no session of the bridge's, since the owner knows it by its code and token; but a host served
   * only, and from its origin or from none (a board sends no `Origin`), so another site's page cannot pair one.
   */
  function upgradeScreen(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const requestOrigin = request.headers.origin;
    const pageOrigin = originOf(request);
    if (pageOrigin === undefined || (requestOrigin !== undefined && requestOrigin !== pageOrigin)) {
      refuseUpgrade(socket, "403 Forbidden");
      return;
    }
    if (screens.size >= DISPLAY_LAN_SOCKETS) {
      refuseUpgrade(socket, "503 Service Unavailable");
      return;
    }
    // Counted once it opened: a handshake that fails never calls back.
    sockets.handleUpgrade(request, socket, head, (ws) => {
      const screen = { socket: ws, origin: pageOrigin, peer: request.socket.remoteAddress ?? "", alive: true };
      screens.add(screen);
      ws.on("pong", () => {
        screen.alive = true;
      });
      ws.once("close", () => screens.delete(screen));
      relayDisplayScreen(webSocketScreen(ws), { dial, log: (line) => log(`ui: ${line}`), ...options.display });
    });
  }

  function pendingTabs(): number {
    return waitingUpgrades.size + tabs.size - authenticatedTabs();
  }

  function authenticatedTabs(): number {
    let count = 0;
    for (const tab of tabs) if (tab.authenticated) count += 1;
    return count;
  }

  function refuseUpgrade(socket: Duplex, status: string): void {
    // A client that left before it was answered is no error of the bridge's.
    socket.on("error", () => socket.destroy());
    // Ended after the answer is flushed, so the client reads the status rather than a reset.
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
  }

  // ---- HTTP -------------------------------------------------------------

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = pathOf(request);
    const pageOrigin = originOf(request);
    if (pageOrigin === undefined) {
      // One canonical origin here: a navigation to `localhost` is sent to it, fragment kept by the browser.
      const here =
        options.lanAddress === undefined &&
        request.headers.host === `localhost:${port}` &&
        !onNetwork(request) &&
        !isForwarded(request, proxies);
      if (here && request.method === "GET" && isShell(request, path)) {
        response.writeHead(308, { location: `${origin}${request.url ?? "/"}`, "cache-control": "no-store" });
        response.end();
        return;
      }
      respond(response, 403, { error: "this host is not served" });
      return;
    }
    // A provider's OAuth redirect: ahead of the page's routes, and with no session — the
    // state it carries is the owner's to check, once.
    if (request.method === "GET" && path === OAUTH_CALLBACK_PATH) {
      await oauthCallback(request, response);
      return;
    }
    // `tavi start` asks whose page this is before it leaves a link for it. The answer names no one and opens nothing.
    if (request.method === "GET" && path === UI_PROOF_PATH) {
      const proof = uiProof(options.dataDirectory, new URL(request.url ?? "/", origin).searchParams.get("nonce") ?? "", origin);
      if (proof === undefined) {
        respond(response, 404, { error: "not found" });
        return;
      }
      response.writeHead(200, { "content-type": "text/plain", "content-length": String(proof.length), "cache-control": "no-store" });
      response.end(proof);
      return;
    }
    const page =
      pageOrigin === origin && !isPlainNetwork(origin)
        ? undefined
        : {
            origin: pageOrigin,
            signedIn: async (): Promise<boolean> => {
              if (pageOrigin === origin && sessionFromCookie(request.headers.cookie) !== undefined) return true;
              const signedIn = await auth.sessionsOf(request);
              return signedIn !== UNREACHABLE && signedIn.length > 0;
            },
          };
    if (await pluginUi.handle(request, response, path, page)) return;
    if (await auth.handle(request, response, path)) return;
    if (request.method === "GET" && isShell(request, path)) {
      bootstrap(request, response, path);
      return;
    }
    if (request.method === "POST" && path === UI_SESSION_PATH) {
      await exchange(request, response);
      return;
    }
    if (request.method === "POST" && path === UI_OWNER_PATH) {
      const authorized = await isAuthorized(request);
      if (authorized === false) {
        respond(response, 401, { error: "no session: open a new link from `tavi ui`" });
        return;
      }
      const connection = authorized === UNREACHABLE ? undefined : await ownerConnection();
      if (connection === undefined) {
        respond(response, 503, { error: "no tavi owner this bridge can reach is serving this data directory" });
        return;
      }
      respond(response, 200, { sessionId: connection.sessionId, protocolVersion: IPC_PROTOCOL_VERSION });
      return;
    }
    if (request.method === "POST" && path === UI_ASK_PATH) {
      await askOnce(request, response);
      return;
    }
    const known = path === UI_SESSION_PATH || path === UI_OWNER_PATH || path === UI_ASK_PATH;
    respond(response, isShell(request, path) || known ? 405 : 404, { error: "not found" });
  }

  /**
   * The page, one of its assets, or one of its routes — anything the canvas
   * itself answers. A GET of one is the bootstrap class; a route is served the
   * built page, so a deep link or a refresh on one works.
   */
  function isShell(request: IncomingMessage, path: string): boolean {
    return path === "/" || files.has(path) || isDisplayPage(path) || isRoute(request, path);
  }

  /**
   * The face page a screen opens, `/display/` (or `/display`): served for any GET, as `/` is, so an older tablet's
   * browser or a board that fetches it with no `Sec-Fetch-*` is not answered 404 (SER8 DEV-8).
   */
  function isDisplayPage(path: string): boolean {
    return (path === "/display" || path === "/display/") && files.has("/display/index.html");
  }

  /**
   * A path the build ships no file at, reached as a top-level document load:
   * `/settings/instructions` in the address bar, or that URL refreshed. Only
   * such a load is a route — a subresource request for the same path is still
   * a 404, and no path is ever opened on the filesystem.
   */
  function isRoute(request: IncomingMessage, path: string): boolean {
    return path !== "/" && !files.has(path) && isDocument(request);
  }

  /**
   * A browser's top-level document load (`Sec-Fetch-*`), not a subresource. A browser sends no `Sec-Fetch-*` to a
   * page served over plain HTTP on the network: there a load that asks for HTML is one.
   */
  function isDocument(request: IncomingMessage): boolean {
    const pageOrigin = originOf(request) ?? origin;
    const plain = (options.lanAddress !== undefined && pageOrigin === origin) || isPlainNetwork(pageOrigin);
    if (plain && request.headers["sec-fetch-mode"] === undefined)
      return request.method === "GET" && (request.headers.accept ?? "").includes("text/html");
    return request.headers["sec-fetch-mode"] === "navigate" && request.headers["sec-fetch-dest"] === "document";
  }

  /**
   * Class 1: the page, its assets and its routes — no session yet, and a
   * navigation carries no `Origin`. Another site may not load them as a
   * subresource; it may link to the page or to any route, whose top-level load
   * leaks nothing to it (the page cannot be framed, and its opener is cut off).
   */
  function bootstrap(request: IncomingMessage, response: ServerResponse, path: string): void {
    const site = request.headers["sec-fetch-site"];
    const navigation = (path === "/" || isDisplayPage(path) || isRoute(request, path)) && isDocument(request);
    if (site !== undefined && site !== "none" && site !== "same-origin" && !navigation) {
      respond(response, 403, { error: "not loaded from another site" });
      return;
    }
    // A route is answered with the built entry point; its assets are absolute
    // (`/assets/…`), so the page loads the same from any path.
    // The face page a screen on the network opens (`/display/`) is a page of its own, not a route of the canvas.
    const file = files.get(path) ??
      (isDisplayPage(path) ? files.get("/display/index.html") : undefined) ??
      files.get("/index.html") ?? { body: PLACEHOLDER, type: CONTENT_TYPES[".html"] ?? "text/html" };
    // A page gets a fresh style nonce each time it is served; an asset is served as it is.
    const nonce = file.type.startsWith("text/html") ? randomBytes(16).toString("base64") : undefined;
    const body = nonce === undefined ? file.body : withStyleNonce(file.body, nonce);
    response.writeHead(200, {
      ...securityHeaders(cspWith(originOf(request) ?? origin, nonce), { sameOrigin: true }),
      "content-type": file.type,
      "content-length": String(body.byteLength),
    });
    response.end(body);
  }

  /** Class 2's check: the page's own exact `Origin`. */
  function fromPage(request: IncomingMessage, response: ServerResponse): boolean {
    if (isFromPage(request)) return true;
    respond(response, 403, { error: "the exchange is made from the page only" });
    return false;
  }

  /** The body of a page's own POST, or why not, answered: then `undefined`. */
  async function readPagePost<T>(
    request: IncomingMessage,
    response: ServerResponse,
    schema: z.ZodType<T>,
    expected: string,
    maxBytes = UI_MAX_BODY_BYTES,
  ): Promise<T | undefined> {
    const body = await readBody(request, maxBytes);
    if (body === undefined) {
      respond(response, 413, { error: "too large" });
      return undefined;
    }
    const parsed = schema.safeParse(parseJson(body));
    if (parsed.success) return parsed.data;
    respond(response, 400, { error: `expected ${expected}` });
    return undefined;
  }

  /** Class 2: a one-time token for a session — a new cookie and a new secret. */
  async function exchange(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!fromPage(request, response)) return;
    // A terminal link is for this computer: on the network its session would be the main admin's in the clear.
    if (originOf(request) !== origin) {
      respond(response, 403, { error: `open the link at ${origin}` });
      return;
    }
    const given = await readPagePost(request, response, UiSessionRequestSchema, "{ token }");
    if (given === undefined) return;
    // Compare-and-swap in one synchronous step: of two exchanges racing for a
    // token, the first to reach this line deletes it and the other finds nothing.
    const digest = sha256Hex(given.token);
    const expiresAt = tokens.get(digest) ?? takeUiLink(options.dataDirectory, digest, originOf(request) ?? origin);
    tokens.delete(digest);
    if (expiresAt === undefined || expiresAt <= now()) {
      respond(response, 401, { error: "this link was used or has expired: open a new one with `tavi start`, or from `tavi ui`" });
      return;
    }
    const session: Session = {
      id: randomBytes(32).toString("base64url"),
      secret: randomBytes(32),
      expiresAt: now() + sessionTtlMs,
      tabs: new Set(),
    };
    sessions.set(session.id, session);
    while (sessions.size > maxSessions) {
      const oldest = sessions.values().next().value;
      if (oldest === undefined) break;
      endSession(oldest);
    }
    log("ui: a link was exchanged for a session");
    response.setHeader(
      "set-cookie",
      // Neither `Secure` nor the `__Host-` prefix: their handling over
      // `http://127.0.0.1` differs between engines, and nothing here depends on
      // them — the secret is what authenticates.
      `${cookieName}=${session.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionTtlMs / 1000)}`,
    );
    respond(response, 200, { secret: session.secret.toString("base64url") });
  }

  /**
   * Class 3 again, for one request and its answer: a signed-in person's, as a tab would send it. A terminal link's
   * session, which is the main admin's own computer, has a page and needs none of it.
   */
  async function askOnce(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const presented = request.headers[UI_SECRET_HEADER];
    const signedIn = isFromPage(request) && typeof presented === "string" ? await auth.sessionsOf(request) : [];
    const isAway = (): void => respond(response, 503, { error: "no tavi owner this bridge can reach is serving this data directory" });
    if (signedIn === UNREACHABLE) return isAway();
    const caller = signedIn.find((one) => secretMatches(one, String(presented)))?.caller;
    if (caller === undefined) {
      respond(response, 401, { error: "not signed in" });
      return;
    }
    const given = await readPagePost(request, response, UiAskRequestSchema, "{ command, payload }", UI_MAX_ASK_BYTES);
    if (given === undefined) return;
    const connection = await ownerConnection();
    requestCounter += 1;
    const answer = await connection?.request(
      given.command,
      withPageOrigin(given.command, given.payload, originOf(request) ?? origin),
      `ui.ask.${requestCounter}`,
      {
        timeoutMs: UI_REQUEST_TIMEOUT_MS,
        caller,
      },
    );
    // One that stopped before it answered is as far away as one that is not there.
    if (answer === undefined || answer.error?.code === CLIENT_DISCONNECTED) return isAway();
    if (answer.error?.code === IPC_SESSION_ENDED) auth.ended(caller.signInId);
    const said = answer.ok
      ? { ok: true as const, result: answer.result ?? null }
      : { ok: false as const, error: answer.error ?? { code: "UNKNOWN", message: "the owner gave no reason" } };
    respond(response, 200, said satisfies UiAskAnswer);
  }

  /**
   * Class 3: exact `Host` and `Origin` (absent is refused: it closes
   * cross-site WebSocket hijacking), and a live session by its cookie — a
   * terminal link's or a person's sign-in, or one of each — with its secret in
   * the header. An upgrade presents the secret in its `hello` instead.
   */
  async function isAuthorized(request: IncomingMessage): Promise<boolean | typeof UNREACHABLE> {
    const presented = request.headers[UI_SECRET_HEADER];
    if (!isFromPage(request) || typeof presented !== "string") return false;
    const link = linkSession(request);
    if (link !== undefined && secretMatches(link, presented)) return true;
    const signedIn = await auth.sessionsOf(request);
    return signedIn === UNREACHABLE ? UNREACHABLE : signedIn.some((session) => secretMatches(session, presented));
  }

  function isFromPage(request: IncomingMessage): boolean {
    const pageOrigin = originOf(request);
    return pageOrigin !== undefined && request.headers.origin === pageOrigin;
  }

  /** The terminal link's session a page's request holds the cookie of. */
  function linkSession(request: IncomingMessage): Session | undefined {
    return isFromPage(request) && originOf(request) === origin ? sessionFromCookie(request.headers.cookie) : undefined;
  }

  function sessionFromCookie(header: string | undefined): Session | undefined {
    // Another loopback server may set one of this name too, so every value is tried.
    for (const id of cookiesNamed(header, cookieName)) {
      const session = sessions.get(id);
      if (session === undefined) continue;
      if (session.expiresAt <= now()) {
        endSession(session);
        continue;
      }
      return session;
    }
    return undefined;
  }

  /** Hands the redirect's state and code to the owner, and shows only whether it worked. */
  async function oauthCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const query = new URL(request.url ?? "/", origin).searchParams;
    // Held to what the owner takes, so an over-long value is refused here rather than by the owner's schema.
    const state = query.get("state")?.slice(0, 128) ?? null;
    const code = query.get("code")?.slice(0, 4096) ?? null;
    const error = query.get("error")?.slice(0, 256) ?? null;
    const iss = query.get("iss")?.slice(0, 512) ?? null;
    let outcome: { readonly ok: boolean; readonly message: string; readonly locale?: string; readonly said?: string } = {
      ok: false,
      message: "This sign-in link is no longer valid.",
    };
    if (state !== null) {
      const connection = await ownerConnection();
      if (connection === undefined)
        outcome = { ok: false, message: "No tavi owner is serving this data directory: start `tavi serve` and connect again." };
      else {
        requestCounter += 1;
        try {
          const answer = await connection.request(
            "channels",
            {
              action: "oauth-callback",
              state,
              ...(code === null ? {} : { code }),
              ...(error === null ? {} : { error }),
              ...(iss === null ? {} : { iss }),
            },
            `ui.oauth.${requestCounter}`,
          );
          const result = answer.ok ? (answer.result as { ok?: unknown; message?: unknown; locale?: unknown; said?: unknown }) : undefined;
          if (result !== undefined && typeof result.ok === "boolean" && typeof result.message === "string")
            // The workspace's language and words, when the owner sent them: the page checks the language before it speaks it.
            outcome = {
              ok: result.ok,
              message: result.message,
              ...(typeof result.locale === "string" && typeof result.said === "string" ? { locale: result.locale, said: result.said } : {}),
            };
        } catch {
          outcome = {
            ok: false,
            message: `The owner did not answer; connect again from ${englishOf(navPath("nav.route.settings", "nav.settings.apps"))}.`,
          };
        }
      }
    }
    const page = oauthCallbackPage({
      ok: outcome.ok,
      message: outcome.message,
      ...(isLocale(outcome.locale) ? { locale: outcome.locale, said: outcome.said } : {}),
    });
    response.writeHead(page.status, page.headers);
    response.end(page.body);
  }

  function respond(response: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    response.writeHead(status, {
      ...securityHeaders(csp, { sameOrigin: true }),
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(text)),
    });
    response.end(text);
  }

  // ---- The owner --------------------------------------------------------

  /** The owner's connection, dialled afresh — discovery re-read — when there is none. */
  function ownerConnection(): Promise<Connection | undefined> {
    if (owner !== undefined && !owner.closed) return Promise.resolve(owner);
    dialing ??= dial()
      // An owner that cannot be dialled reads as none: each request then answers that it is not running.
      .catch(() => undefined)
      .then((connection) => {
        dialing = undefined;
        if (connection === undefined) return undefined;
        if (closing) {
          connection.close();
          return undefined;
        }
        adopt(connection);
        return connection;
      });
    return dialing;
  }

  function adopt(connection: Connection): void {
    owner = connection;
    log(`ui: connected to the owner (session ${connection.sessionId})`);
    connection.onEvent((event: SubscriptionEvent) => {
      const tab = routes.get(event.subscriptionId);
      // Validated as the connection read it: passed on as it is.
      if (tab !== undefined) sendTrusted(tab, { type: "event", subscriptionId: event.subscriptionId, event: event.event });
    });
    connection.onLive((frame: LiveFrame) => {
      const tab = routes.get(frame.subscriptionId);
      if (tab === undefined || tab.closed) return;
      // A slow tab skips a frame instead of filling its socket: the bridge
      // acknowledges it to the owner itself, so the next one still comes.
      if (frame.message.kind === "frame" && tab.socket.bufferedAmount > liveFrameDropBytes) {
        requestCounter += 1;
        requestInBackground(
          connection,
          "browser-live",
          { action: "ack", subscriptionId: frame.subscriptionId, seq: frame.seq },
          `ui.live-ack.${requestCounter}`,
        );
        return;
      }
      sendTrusted(tab, { type: "live", subscriptionId: frame.subscriptionId, seq: frame.seq, message: frame.message });
    });
    if (options.followsHub === true) connection.onHubChanged(() => hub?.look());
    connection.onOrphanResponse((orphan: OrphanResponse) => {
      // A subscription's BACKLOG drop, under the id of the request that opened it.
      const tab = tabOfRequest(orphan.requestId);
      if (tab === undefined) return;
      const dropped = tab.openedBy.get(orphan.requestId);
      if (dropped !== undefined) forgetSubscription(tab, dropped);
      sendTrusted(tab, {
        type: "response",
        requestId: tabRequestId(tab, orphan.requestId),
        ok: false,
        error: { code: orphan.code, message: orphan.message },
      });
    });
    connection.onClose(() => {
      if (owner === connection) owner = undefined;
      auth.ownerGone();
      hub?.look();
      routes.clear();
      log("ui: the owner's connection closed; tabs reconnect to whichever owner is serving");
      for (const tab of [...tabs]) closeTab(tab, UI_CLOSE.ownerGone, "the owner went away");
    });
  }

  function tabOfRequest(forwardedId: string): Tab | undefined {
    for (const tab of tabs) if (forwardedId.startsWith(tab.prefix)) return tab;
    return undefined;
  }

  /** A forwarded id back to the tab's own: `<prefix><n>.<id>` → `<id>`. */
  function tabRequestId(tab: Tab, forwardedId: string): string {
    const rest = forwardedId.slice(tab.prefix.length);
    return rest.slice(rest.indexOf(".") + 1);
  }

  // ---- Tabs -------------------------------------------------------------

  function openTab(socket: WebSocket, held: readonly PageSession<Tab>[], pageOrigin: string, peer: string): void {
    tabCounter += 1;
    const tab: Tab = {
      id: tabCounter,
      origin: pageOrigin,
      peer,
      prefix: `ui${tabCounter}.`,
      socket,
      sessions: held,
      subscriptions: new Set(),
      pending: new Set(),
      opening: new Set(),
      openedBy: new Map(),
      authenticated: false,
      alive: true,
      closed: false,
    };
    tabs.add(tab);
    for (const session of held) session.tabs.add(tab);
    log(`ui: tab ${tab.id} connected`);
    const reader = new FrameReader();
    const deadline = setTimeout(() => {
      if (!tab.authenticated) closeTab(tab, UI_CLOSE.unauthenticated, "no hello");
    }, options.helloDeadlineMs ?? UI_HELLO_DEADLINE_MS);
    deadline.unref();
    socket.on("pong", () => {
      tab.alive = true;
    });
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (tab.closed) return;
      if (isBinary) {
        closeTab(tab, 1003, "text frames only");
        return;
      }
      const { frames, error } = reader.push(data);
      for (const frame of frames) {
        if (tab.closed) return;
        // One tab's failure is its own: it is closed, the bridge and the other tabs go on.
        receive(tab, frame).catch((failure: unknown) => {
          log(`ui: tab ${tab.id}: ${errorMessage(failure)}`);
          closeTab(tab, UI_CLOSE.internal, "internal error");
        });
      }
      if (error !== undefined) closeTab(tab, 1007, "not a frame");
    });
    socket.on("close", (code: number) => {
      clearTimeout(deadline);
      forgetTab(tab);
      log(`ui: tab ${tab.id} closed (${code})`);
    });
    socket.on("error", () => undefined);
  }

  async function receive(tab: Tab, frame: IpcFrame): Promise<void> {
    if (!tab.authenticated) {
      const session = frame.type === "hello" ? tab.sessions.find((one) => secretMatches(one, frame.token)) : undefined;
      if (frame.type !== "hello" || session === undefined) {
        closeTab(tab, UI_CLOSE.unauthenticated, "not authenticated");
        return;
      }
      for (const other of tab.sessions) if (other !== session) other.tabs.delete(tab);
      tab.sessions = [session];
      tab.session = session;
      // One that ended between the upgrade's check and now: nothing would close its tab later.
      if (isLinkSession(session) ? sessions.get(session.id) !== session : !auth.holds(session)) {
        closeTab(tab, UI_CLOSE.sessionExpired, "the session ended");
        return;
      }
      // A page of another build: refused as the owner refuses one.
      if (frame.protocolVersion !== IPC_PROTOCOL_VERSION) {
        closeTab(tab, 1002, `this bridge speaks IPC protocol ${IPC_PROTOCOL_VERSION}`);
        return;
      }
      // A sign-in's end is the owner's to say, and it does; a link's session is this bridge's own.
      if (isLinkSession(session) && session.expiresAt <= now()) {
        closeTab(tab, UI_CLOSE.sessionExpired, "the session expired");
        return;
      }
      const connection = await ownerConnection();
      if (tab.closed) return;
      // Another session than the page found: the owner restarted since; the
      // page asks the bridge again.
      if (connection === undefined || frame.sessionId !== connection.sessionId) {
        closeTab(tab, UI_CLOSE.ownerGone, "no such owner");
        return;
      }
      if (authenticatedTabs() >= maxTabs) {
        closeTab(tab, UI_CLOSE.busy, "too many tabs");
        return;
      }
      tab.authenticated = true;
      send(tab, {
        type: "ready",
        protocolVersion: IPC_PROTOCOL_VERSION,
        sessionId: connection.sessionId,
        features: connection.features.filter(isUiBridgeCommand),
      });
      return;
    }
    if (frame.type !== "request") {
      closeTab(tab, 1008, `a tab sends requests, not ${frame.type}`);
      return;
    }
    if (frame.caller !== undefined) {
      closeTab(tab, 1008, "a tab does not say who it is");
      return;
    }
    const { session } = tab;
    // No caller is the main admin's terminal link, so a tab with no session at all must never get this far.
    if (session === undefined) {
      closeTab(tab, UI_CLOSE.unauthenticated, "not authenticated");
      return;
    }
    const { caller } = session;
    const answer = (response: ClientResponse): void =>
      send(tab, {
        type: "response",
        requestId: frame.requestId,
        ok: response.ok,
        ...(response.result === undefined ? {} : { result: response.result }),
        ...(response.error === undefined ? {} : { error: response.error }),
      });
    if (!isUiBridgeCommand(frame.command)) {
      answer({ ok: false, error: { code: "NOT_AUTHORIZED", message: `${frame.command} is not available through tavi ui` } });
      return;
    }
    if (frame.requestId.length > MAX_TAB_REQUEST_ID || tab.pending.has(frame.requestId)) {
      answer({ ok: false, error: { code: "INVALID_INPUT", message: "a request id must be unique on the tab and at most 96 characters" } });
      return;
    }
    const connection = owner;
    if (connection === undefined || connection.closed) {
      answer({ ok: false, error: { code: "DISCONNECTED", message: "the owner went away" } });
      return;
    }
    const liveAction = frame.command === "browser-live" ? (frame.payload as { action?: unknown } | undefined)?.action : undefined;
    if (frame.command === "unsubscribe" || (frame.command === "browser-live" && liveAction !== "watch")) {
      const subscriptionId = (frame.payload as { subscriptionId?: unknown } | undefined)?.subscriptionId;
      // A tab ends — or acknowledges frames on — only its own subscriptions.
      if (typeof subscriptionId !== "string" || !tab.subscriptions.has(subscriptionId)) {
        answer({ ok: false, error: { code: "NOT_FOUND", message: "no such subscription on this tab" } });
        return;
      }
    }
    requestCounter += 1;
    // Minted by the bridge, never reused: a late answer to a timed-out request
    // cannot settle a later one that reused the tab's id.
    const forwardedId = `${tab.prefix}${requestCounter}.${frame.requestId}`;
    // A live browser-view watch opens a subscription as `run` and `subscribe` do.
    const opens = frame.command === "run" || frame.command === "subscribe" || liveAction === "watch";
    if (opens) {
      if (tab.opening.size >= UI_MAX_TAB_SUBSCRIPTIONS) {
        answer({
          ok: false,
          error: { code: "UNAVAILABLE", message: `a tab holds at most ${UI_MAX_TAB_SUBSCRIPTIONS} subscriptions: end one first` },
        });
        return;
      }
      tab.opening.add(forwardedId);
    }
    tab.pending.add(frame.requestId);
    // Synchronously, as the answer is read: a new subscription's held events
    // follow it in the same chunk, and must find their route.
    const onResponse = (response: ClientResponse): void => {
      tab.pending.delete(frame.requestId);
      const opened = opens ? openedSubscription(response) : undefined;
      if (opens && opened === undefined) tab.opening.delete(forwardedId);
      if (opened !== undefined) {
        if (tab.closed) {
          release(connection, opened);
        } else {
          tab.subscriptions.add(opened);
          tab.openedBy.set(forwardedId, opened);
          routes.set(opened, tab);
        }
      }
      if ((frame.command === "unsubscribe" || liveAction === "unwatch") && response.ok) {
        forgetSubscription(tab, (frame.payload as { subscriptionId: string }).subscriptionId);
      }
      if (!tab.closed) answer(response);
      // The push that it ended was missed, or is on its way.
      if (caller !== undefined && response.error?.code === IPC_SESSION_ENDED) auth.ended(caller.signInId);
    };
    const settled = await connection
      .request(frame.command, withPageOrigin(frame.command, frame.payload, tab.origin), forwardedId, {
        timeoutMs: UI_REQUEST_TIMEOUT_MS,
        onResponse,
        ...(caller === undefined ? {} : { caller }),
      })
      .catch(
        (error: unknown): ClientResponse => ({
          ok: false,
          error: { code: "INVALID_INPUT", message: clip(errorMessage(error), IPC_MAX_MESSAGE_CHARS) },
        }),
      );
    // Past the bridge's deadline the tab's id is free again; a late answer still reaches the tab.
    if (!settled.ok && settled.error?.code === CLIENT_TIMEOUT) tab.pending.delete(frame.requestId);
    else if (tab.pending.delete(frame.requestId)) {
      if (opens) tab.opening.delete(forwardedId);
      if (!tab.closed) answer(settled);
    }
  }

  function forgetSubscription(tab: Tab, subscriptionId: string): void {
    tab.subscriptions.delete(subscriptionId);
    routes.delete(subscriptionId);
    for (const [forwardedId, opened] of tab.openedBy) {
      if (opened !== subscriptionId) continue;
      tab.openedBy.delete(forwardedId);
      tab.opening.delete(forwardedId);
    }
  }

  /** Write a frame this bridge built to a tab, through the contract's encoder. */
  function send(tab: Tab, frame: IpcFrame): void {
    let bytes: Uint8Array;
    try {
      bytes = encodeFrame(frame);
    } catch (error) {
      log(`ui: tab ${tab.id}: a frame broke the contract: ${errorMessage(error)}`);
      closeTab(tab, UI_CLOSE.internal, "internal error");
      return;
    }
    write(tab, bytes);
  }

  /** Write a frame the owner sent, already validated as the connection read it. */
  function sendTrusted(tab: Tab, frame: IpcFrame): void {
    write(tab, Buffer.from(`${JSON.stringify(frame)}\n`, "utf8"));
  }

  /** Send bytes to a tab; one that has left more than its bound unread is closed instead. */
  function write(tab: Tab, bytes: Uint8Array): void {
    if (tab.closed) return;
    if (tab.socket.bufferedAmount + bytes.byteLength > tabBufferBytes) {
      log(`ui: tab ${tab.id} fell behind by ${tab.socket.bufferedAmount} bytes; its subscriptions are dropped`);
      closeTab(tab, UI_CLOSE.fallingBehind, "falling behind");
      return;
    }
    tab.socket.send(bytes, { binary: false });
  }

  function closeTab(tab: Tab, code: number, reason: string): void {
    if (tab.closed) return;
    forgetTab(tab);
    tab.socket.close(code, reason);
    // A tab that does not answer the closing handshake is not waited on.
    setTimeout(() => tab.socket.terminate(), 1_000).unref();
  }

  /** Drop a tab's routes, and its subscriptions at the owner: nobody reads them now. */
  function forgetTab(tab: Tab): void {
    if (tab.closed) return;
    tab.closed = true;
    tabs.delete(tab);
    for (const session of tab.sessions) session.tabs.delete(tab);
    const connection = owner;
    for (const subscriptionId of tab.subscriptions) {
      routes.delete(subscriptionId);
      if (connection !== undefined) release(connection, subscriptionId);
    }
    tab.subscriptions.clear();
    tab.openedBy.clear();
  }

  function release(connection: Connection, subscriptionId: string): void {
    requestCounter += 1;
    requestInBackground(connection, "unsubscribe", { subscriptionId }, `ui.release.${requestCounter}`);
  }

  /**
   * A request nobody awaits (an acknowledgement, a release): a timeout or a
   * refused id is logged, never left as an unhandled rejection that would end
   * the `tavi ui` process.
   */
  function requestInBackground(connection: Connection, command: string, payload: unknown, requestId: string): void {
    connection.request(command, payload, requestId).catch((error: unknown) => {
      log(`ui: ${command} failed: ${errorMessage(error)}`);
    });
  }

  function endSession(session: Session): void {
    sessions.delete(session.id);
    closeTabsOf(session);
  }

  function closeTabsOf(session: PageSession<Tab>): void {
    for (const tab of [...session.tabs]) closeTab(tab, UI_CLOSE.sessionExpired, "the session ended");
  }

  // ---- The network ------------------------------------------------------

  const reaching = serialLock();
  /** Addresses the last `serveOn` could not listen on: each is said once, however often it is tried. */
  let missed: ReadonlySet<string> = new Set();

  async function listenOn(address: string, networkPort: number): Promise<void> {
    if (isIP(address) === 0) throw new Error("that is not an address");
    const canonical = new URL(`http://${isIPv6(address) ? `[${address}]` : address}`).hostname;
    if (EVERY_ADDRESS.has(canonical)) throw new Error("that is every address, not one of them");
    const opened = createServer(answer);
    opened.maxConnections = UI_NETWORK_CONNECTIONS;
    const held = new Set<Duplex>();
    opened.on("upgrade", upgrade);
    opened.on("connection", (socket) => {
      held.add(socket);
      socket.once("close", () => held.delete(socket));
    });
    await listening(opened, networkPort, address);
    opened.on("error", (error) => log(`ui: ${address}: ${errorMessage(error)}`));
    listeners.set(address, { server: opened, port: networkPort, sockets: held });
    log(`ui: listening on ${address}, port ${String(networkPort)}, too`);
  }

  async function leave(address: string): Promise<void> {
    const listener = listeners.get(address);
    if (listener === undefined) return;
    const closed = new Promise<void>((resolve) => listener.server.close(() => resolve()));
    for (const socket of listener.sockets) socket.destroy();
    await closed;
    listeners.delete(address);
    log(`ui: no longer listening on ${address}`);
  }

  const serveOn = async (network: HubNetwork): Promise<readonly string[]> =>
    await reaching(async () => {
      if (closing) return [];
      const networkPort = network.port ?? port;
      const wanted = new Set(network.addresses.filter((address) => address !== expected || networkPort !== port));
      // The hosts first: a request on its way in finds only what is served from now on.
      hosts = servedHosts(origin, port, network);
      proxies.set(network.proxies ?? []);
      for (const tab of [...tabs]) if (!isServed(tab)) closeTab(tab, 1001, GIVEN_UP);
      for (const screen of screens) if (!isServed(screen)) screen.socket.close(1001, GIVEN_UP);
      for (const [address, listener] of [...listeners]) if (!wanted.has(address) || listener.port !== networkPort) await leave(address);
      const failed = new Set<string>();
      for (const address of wanted) {
        if (listeners.has(address)) continue;
        await listenOn(address, networkPort).catch((error: unknown) => {
          failed.add(address);
          if (missed.has(address)) return;
          // Most often the page that runs all the time has the address, and this is one opened beside it: no fault of either.
          const isTaken = error instanceof Error && "code" in error && error.code === "EADDRINUSE";
          log(
            isTaken
              ? `ui: ${address}, port ${String(networkPort)} is in use already, most often by the page that runs all the time: this page is not open there`
              : `ui: cannot listen on ${address}: ${errorMessage(error)}`,
          );
        });
      }
      missed = failed;
      return [...failed];
    });
  if (options.network !== undefined) await serveOn(options.network);
  const announcer = options.followsHub === true ? openPageAnnouncer(log, options.announce) : undefined;
  if (announcer !== undefined) hub = followHub({ origin, state: auth.hubState, report: auth.serving, serveOn, announcer });

  return {
    origin,
    port,
    serveOn,
    mintLink() {
      const token = randomBytes(32).toString("base64url");
      tokens.set(sha256Hex(token), now() + tokenTtlMs);
      return `${origin}/#${token}`;
    },
    tabs: () => tabs.size,
    async close() {
      closing = true;
      hub?.close();
      const goodbye = announcer?.close();
      clearInterval(heartbeat);
      for (const tab of [...tabs]) closeTab(tab, 1001, "tavi ui is stopping");
      for (const client of sockets.clients) client.terminate();
      for (const socket of waitingUpgrades) socket.destroy();
      owner?.close();
      sockets.close();
      await reaching(async () => {
        for (const address of [...listeners.keys()]) await leave(address);
      });
      await goodbye;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The requests that start a sign-in with a provider, and the field that says which address it comes back to. */
const PROVIDER_SIGN_INS: Readonly<Record<string, readonly [action: string, field: string]>> = {
  apps: ["connect", "origin"],
  channels: ["oauth-start", "origin"],
  mcp: ["login", "origin"],
  onboarding: ["sign-in", "callbackOrigin"],
  things: ["connect", "origin"],
};

/** A request as it is passed on: a provider sends the browser back to the address the page was loaded from, whatever the page says it is. */
function withPageOrigin(command: string, payload: unknown, pageOrigin: string): unknown {
  const start = Object.hasOwn(PROVIDER_SIGN_INS, command) ? PROVIDER_SIGN_INS[command] : undefined;
  if (start === undefined || typeof payload !== "object" || payload === null) return payload;
  const [action, field] = start;
  const said = payload as Readonly<Record<string, unknown>>;
  return said["action"] === action && said[field] !== undefined ? { ...said, [field]: pageOrigin } : payload;
}

/** The subscription a `run` or `subscribe` answer opened, if any. */
function openedSubscription(response: ClientResponse): string | undefined {
  if (!response.ok) return undefined;
  const id = (response.result as { subscriptionId?: unknown } | undefined)?.subscriptionId;
  return typeof id === "string" ? id : undefined;
}

const isLinkSession = (session: PageSession<Tab>): session is Session => session.caller === undefined;

function secretMatches(session: PageSession<Tab>, presented: string): boolean {
  const given = Buffer.from(presented, "base64url");
  return given.byteLength === session.secret.byteLength && timingSafeEqual(given, session.secret);
}

function pathOf(request: IncomingMessage): string {
  const url = request.url ?? "/";
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The request's body, or `undefined` once it passes `maxBytes`. */
function readBody(request: IncomingMessage, maxBytes: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    request.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.byteLength;
      if (size > maxBytes) {
        // Read to its end, unkept, so the answer reaches the client.
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(over ? undefined : Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/**
 * The built canvas, read once at startup into a map of URL paths: only these
 * files are ever served, and a route — a path the map does not hold, reached
 * as a document — is answered with the entry point already in it. No
 * request path reaches the filesystem.
 */
function loadStatic(directory: string | undefined): Map<string, StaticFile> {
  const files = new Map<string, StaticFile>();
  if (directory === undefined || !existsSync(directory)) return files;
  for (const entry of readdirSync(directory, { recursive: true, encoding: "utf8" })) {
    // Built-in UI plugins ship in the build, but are served only under
    // `/plugin-ui/`, never as same-origin canvas documents.
    if (entry === "plugins" || entry.startsWith(`plugins${sep}`)) continue;
    const path = join(directory, entry);
    if (!statSync(path).isFile()) continue;
    const type = CONTENT_TYPES[extname(path).toLowerCase()];
    if (type === undefined) continue;
    files.set(`/${relative(directory, path).split(sep).join("/")}`, { body: readFileSync(path), type });
  }
  return files;
}

/** `page` with `<meta name="csp-nonce">` naming `nonce`, before `</head>`: the canvas hands it to what injects a style at start. */
function withStyleNonce(page: Buffer, nonce: string): Buffer {
  return Buffer.from(page.toString("utf8").replace(/<\/head>/i, `<meta name="csp-nonce" content="${nonce}"></head>`), "utf8");
}

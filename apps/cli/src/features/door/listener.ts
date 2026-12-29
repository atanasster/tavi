import type { IncomingMessage } from "node:http";
import { createServer, type Server } from "node:https";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";

import { LINK_HEADER_BYTES, LINK_JPEG_MAX_BYTES } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { WebSocketServer, type WebSocket } from "ws";

import { openLinkConnection, type LinkConnection } from "./connection.js";
import { LINK_TIMES, type LinkTimes } from "./pulse.js";

/** Where a client dials. */
const LINK_PATH = "/link";
/** The largest message: a picture at the owner's own limit, with its header. A tunnel's 64 KiB line is under it. */
const MESSAGE_MAX_BYTES = LINK_HEADER_BYTES + LINK_JPEG_MAX_BYTES;
/** The connections one address of this computer holds at once: a household's boards many times over. */
const CONNECTIONS_MAX = 128;
/** How long a client has for the TLS handshake, and then again for its request. */
const UPGRADE_MS = 10_000;
/** Its request is one line and a few headers. */
const REQUEST_MAX_BYTES = 4_096;

/** The door's certificate with the key it is for, each PEM. */
export interface DoorTls {
  readonly key: string;
  readonly certificate: string;
}

export interface DoorListener {
  /** Listen at these addresses and no others, at `port`. Answers those that could not be opened, to be tried again. */
  readonly listen: (port: number, addresses: readonly string[]) => Promise<readonly string[]>;
  /** What connections made from now on are shown. */
  readonly present: (tls: DoorTls) => void;
  /** Take nobody new, and let everybody go, until it is told to listen again. */
  readonly stop: () => void;
}

export interface DoorListenerOptions {
  readonly onConnection: (connection: LinkConnection) => void;
  readonly log: (line: string) => void;
  /** Whoever dialled from this address was gone again with no connection of the link: only a check of a client asks. */
  readonly onLeft?: ((address: string) => void) | undefined;
  readonly times?: LinkTimes | undefined;
  readonly upgradeMs?: number | undefined;
}

/** One address it listens at. */
interface Opened {
  readonly server: Server;
  /** Takes nobody new, and lets go of whoever was not on the link yet. */
  readonly close: () => void;
}

/** The door's end of the link on the network: a WebSocket over TLS at `/link`, and nothing else at all. */
export function openDoorListener({
  onConnection,
  log,
  onLeft,
  times = LINK_TIMES,
  upgradeMs = UPGRADE_MS,
}: DoorListenerOptions): DoorListener {
  const upgrades = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MESSAGE_MAX_BYTES });
  const servers = new Map<string, Opened>();
  const connected = new Set<WebSocket>();
  /** Whose connection became one of the link. */
  const reached = new Set<string>();
  const peer = ({ remoteAddress, remotePort }: Socket): string => `${String(remoteAddress)} ${String(remotePort)}`;
  let tls: DoorTls | undefined;
  let at = 0;
  /** The addresses that could not be opened at the last look: each is said once, however often it is tried. */
  let unopened: readonly string[] = [];
  /** How often it was stopped: one being opened meanwhile is not kept. */
  let stops = 0;

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    // Only a browser's page sends an origin, and no page has business here.
    if (request.url !== LINK_PATH || request.headers.origin !== undefined) {
      socket.destroy();
      return;
    }
    upgrades.handleUpgrade(request, socket, head, (client) => {
      connected.add(client);
      reached.add(peer(request.socket));
      client.on("close", () => connected.delete(client));
      // This connection's, and not the one shown now: that changes under those that are open.
      const shown = request.socket instanceof TLSSocket ? request.socket.getX509Certificate()?.raw : undefined;
      onConnection(openLinkConnection(client, request.socket.remoteAddress ?? "", times, shown));
    });
  };

  const open = async (address: string, port: number, { key, certificate }: DoorTls): Promise<Opened> => {
    const server = createServer(
      {
        key,
        cert: certificate,
        minVersion: "TLSv1.2",
        handshakeTimeout: upgradeMs,
        headersTimeout: upgradeMs,
        requestTimeout: upgradeMs,
        // Node looks for late requests only this often, and every 30 seconds unless told.
        connectionsCheckingInterval: Math.ceil(upgradeMs / 10),
        maxHeaderSize: REQUEST_MAX_BYTES,
      },
      // Whatever asks for a page is told nothing, and not kept.
      (_request, response) => {
        response.writeHead(404, { connection: "close" }).end();
      },
    );
    server.maxConnections = CONNECTIONS_MAX;
    server.on("upgrade", upgrade);
    // The server knows a connection once its handshake is done; one still in it is let go of here.
    const shaking = new Map<string, Socket>();
    server.on("connection", (socket) => {
      const from = peer(socket);
      const address = socket.remoteAddress ?? "";
      shaking.set(from, socket);
      socket.once("close", () => {
        if (shaking.get(from) === socket) shaking.delete(from);
        if (!reached.delete(from)) onLeft?.(address);
      });
    });
    server.on("secureConnection", (socket) => shaking.delete(peer(socket)));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port, host: address, ipv6Only: true }, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    server.on("error", (error) => log(`door: ${address}: ${errorMessage(error)}`));
    return {
      server,
      close: () => {
        // A connection that was upgraded is no longer the server's, and stays.
        server.close();
        server.closeAllConnections();
        for (const socket of shaking.values()) socket.destroy();
      },
    };
  };
  const shut = (address: string): void => {
    servers.get(address)?.close();
    servers.delete(address);
  };
  const stopListening = (): void => {
    for (const address of [...servers.keys()]) shut(address);
    unopened = [];
  };

  return {
    present: (next) => {
      tls = next;
      for (const { server } of servers.values()) server.setSecureContext({ key: next.key, cert: next.certificate, minVersion: "TLSv1.2" });
    },
    listen: async (port, addresses) => {
      if (tls === undefined) return addresses;
      if (port !== at) stopListening();
      at = port;
      for (const address of [...servers.keys()]) if (!addresses.includes(address)) shut(address);
      const [run, missed]: [number, string[]] = [stops, []];
      for (const address of addresses) {
        if (servers.has(address)) continue;
        try {
          const opened = await open(address, port, tls);
          if (run !== stops) {
            opened.close();
            break;
          }
          servers.set(address, opened);
          log(`door: listening on ${address} port ${String(port)}`);
        } catch (error) {
          if (run !== stops) break;
          missed.push(address);
          if (!unopened.includes(address)) log(`door: could not listen on ${address} port ${String(port)}: ${errorMessage(error)}`);
        }
      }
      if (run === stops) unopened = missed;
      return addresses.filter((address) => !servers.has(address));
    },
    stop: () => {
      stops += 1;
      stopListening();
      for (const client of connected) client.terminate();
    },
  };
}

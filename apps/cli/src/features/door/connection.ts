import {
  decodeLinkHeader,
  encodeLinkFrame,
  LinkClientMessageSchema,
  linkPayloadProblem,
  readLinkMessage,
  type LinkClientMessage,
  type LinkErrorCode,
  type LinkHeader,
  type LinkServerMessage,
} from "@tavi/contracts";
import type { WebSocket } from "ws";

/** How often a client is pinged, and how long a silent one is taken to be there. */
export interface LinkTimes {
  readonly pingMs: number;
  readonly silentMs: number;
}
export const LINK_TIMES: LinkTimes = { pingMs: 5_000, silentMs: 30_000 };

/**
 * The most that waits to be sent to one client: more than half a minute of sound, and a screen's largest line many times
 * over. A client this far behind does not read, and what waits for it is memory of this computer's.
 */
const WAITING_MAX_BYTES = 1024 * 1024;

export interface LinkReader {
  /** Every message but a `pong`, which is the connection's own, and may come before a client said who it is. */
  readonly message: (message: Exclude<LinkClientMessage, { readonly type: "pong" }>) => void;
  readonly frame: (header: LinkHeader, payload: Uint8Array) => void;
  /** What could not be read. The client is told by whoever holds the connection: before its `hello` it is the end of it. */
  readonly refused: (error: Extract<LinkErrorCode, "malformed" | "version">) => void;
  readonly closed: () => void;
}

/** One client's connection, its messages checked both ways. */
export interface LinkConnection {
  /** The address it dialled from. */
  readonly from: string;
  /** False once it is closed, or was closed for being too far behind. */
  readonly send: (message: LinkServerMessage) => boolean;
  readonly sendFrame: (header: LinkHeader, payload: Uint8Array) => boolean;
  /** Who reads what comes from now on. */
  readonly read: (reader: LinkReader) => void;
  /** Half of the last ping's round trip: how old what arrives is, beside its own `ageMs`. */
  readonly halfTripMs: () => number;
  /** Closes it, having said why if there is a reason. */
  readonly close: (error?: LinkErrorCode) => void;
}

const NOBODY: LinkReader = { message: () => {}, frame: () => {}, refused: () => {}, closed: () => {} };

/** Speaks the link on `socket`: pings it, and lets go of it once it is silent. */
export function openLinkConnection(socket: WebSocket, from: string, times: LinkTimes = LINK_TIMES): LinkConnection {
  let reader = NOBODY;
  let open = true;
  let heard = performance.now();
  let n = 0;
  let halfTripMs = 0;
  /** When each ping not answered yet was sent: no more than a silent client can owe. */
  const pinged = new Map<number, number>();

  const ended = (): void => {
    if (!open) return;
    open = false;
    clearInterval(pinging);
    reader.closed();
  };
  const drop = (): void => {
    socket.terminate();
    ended();
  };
  const put = (data: string | Uint8Array): boolean => {
    if (!open) return false;
    if (socket.bufferedAmount > WAITING_MAX_BYTES) {
      drop();
      return false;
    }
    socket.send(data);
    return true;
  };
  const send = (message: LinkServerMessage): boolean => put(JSON.stringify(message));
  const pinging = setInterval(() => {
    const now = performance.now();
    if (now - heard > times.silentMs) return drop();
    for (const [sent, at] of pinged) if (now - at > times.silentMs) pinged.delete(sent);
    n = n >= 0xffff_ffff ? 1 : n + 1;
    pinged.set(n, now);
    send({ type: "ping", n });
  }, times.pingMs);
  pinging.unref();

  const text = (data: Buffer): void => {
    const read = readLinkMessage(data.toString("utf8"), LinkClientMessageSchema);
    if (!read.ok) return reader.refused(read.error);
    const { message } = read;
    if (message.type === "pong") {
      const at = pinged.get(message.n);
      if (at !== undefined) halfTripMs = (performance.now() - at) / 2;
      pinged.delete(message.n);
      return;
    }
    reader.message(message);
  };
  const binary = (data: Buffer): void => {
    const read = decodeLinkHeader(data);
    if (!read.ok || linkPayloadProblem(read.header.channel, read.payload) !== undefined) return reader.refused("malformed");
    reader.frame(read.header, read.payload);
  };
  socket.on("message", (data: Buffer, isBinary) => {
    if (!open) return;
    heard = performance.now();
    if (isBinary) binary(data);
    else text(data);
  });
  socket.on("close", ended);
  // A frame over the limit, or one that is no WebSocket frame: `ws` closes it, and `close` follows.
  socket.on("error", () => {});

  return {
    from,
    send,
    sendFrame: (header, payload) => put(encodeLinkFrame(header, payload)),
    read: (next) => {
      reader = next;
    },
    halfTripMs: () => halfTripMs,
    close: (error) => {
      if (error !== undefined) send({ type: "error", error, fatal: true });
      if (!open) return;
      ended();
      socket.close();
    },
  };
}

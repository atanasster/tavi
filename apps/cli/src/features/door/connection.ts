import {
  decodeLinkHeader,
  encodeLinkFrame,
  LinkClientWireSchema,
  linkPayloadProblem,
  plainOfClient,
  plainToClient,
  readLinkMessage,
  type LinkClientMessage,
  type LinkClientWire,
  type LinkDevice,
  type LinkErrorCode,
  type LinkHeader,
  type LinkServerMessage,
  type LinkServerWire,
} from "@tavi/contracts";
import type { WebSocket } from "ws";

import { LINK_TIMES, openPulse, type LinkTimes } from "./pulse.js";

/**
 * The most that waits to be sent to one client: more than half a minute of sound, and a screen's largest line many times
 * over. A client this far behind does not read, and what waits for it is memory of this computer's.
 */
const WAITING_MAX_BYTES = 1024 * 1024;

export interface LinkReader {
  /** Every message but a `pong`, which is the connection's own, and may come before a client said who it is. */
  readonly message: (message: Exclude<LinkClientMessage, { readonly type: "pong" }>) => void;
  readonly frame: (header: LinkHeader, payload: Uint8Array) => void;
  /** Something that can only be read by the client's manifest came before that was known: passed over where nobody says otherwise. */
  readonly early?: () => void;
  /** What could not be read. The client is told by whoever holds the connection: before its `hello` it is the end of it. */
  readonly refused: (error: Extract<LinkErrorCode, "malformed" | "version">) => void;
  readonly closed: () => void;
}

/** One client's connection, its messages checked both ways. */
export interface LinkConnection {
  /** The address it dialled from, or the port it is plugged into. */
  readonly from: string;
  /** The certificate it was shown, DER, its own alone; none on a cable. */
  readonly certificate?: Uint8Array | undefined;
  /**
   * From now on it goes by what the client is: until then only what every client says alike is heard and said. One
   * connection has one of these for itself.
   */
  readonly goBy: (device: LinkDevice) => void;
  /** False once it is closed, or was closed for being too far behind; and for what the client has nothing to do with. */
  readonly send: (message: LinkServerMessage) => boolean;
  readonly sendFrame: (header: LinkHeader, payload: Uint8Array) => boolean;
  /** Who reads what comes from now on. */
  readonly read: (reader: LinkReader) => void;
  /** Half of the last ping's round trip: how old what arrives is, beside its own `ageMs`. */
  readonly halfTripMs: () => number;
  /** Closes it, having said why if there is a reason. */
  readonly close: (error?: LinkErrorCode) => void;
}

export const NOBODY: LinkReader = { message: () => {}, frame: () => {}, refused: () => {}, closed: () => {} };

/** The two sides of a connection as its messages go: by their names here, and as the wire has them. */
export function linkWords() {
  let device: LinkDevice | undefined;
  return {
    goBy: (one: LinkDevice): void => {
      device = one;
    },
    /** Undefined for what the client has nothing to do with. */
    toWire: (message: LinkServerMessage): LinkServerWire | undefined => {
      const wire = device === undefined ? plainToClient(message) : device.server.send(message);
      return wire === "nowhere" ? undefined : wire;
    },
    /** Hands `reader` what a message says. */
    read: (wire: LinkClientWire, reader: LinkReader): void => {
      if (device === undefined) {
        const message = plainOfClient(wire);
        if (message === undefined) reader.early?.();
        else if (message.type !== "pong") reader.message(message);
        return;
      }
      const said = device.client.read(wire);
      if (said === "malformed") return reader.refused("malformed");
      for (const message of said) if (message.type !== "pong") reader.message(message);
    },
  };
}

/** Speaks the link on `socket`: pings it, and lets go of it once it is silent. */
export function openLinkConnection(
  socket: WebSocket,
  from: string,
  times: LinkTimes = LINK_TIMES,
  certificate?: Uint8Array,
): LinkConnection {
  let reader = NOBODY;
  let open = true;
  const words = linkWords();

  const ended = (): void => {
    if (!open) return;
    open = false;
    pulse.stop();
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
  const send = (message: LinkServerMessage): boolean => {
    const wire = words.toWire(message);
    return wire !== undefined && put(JSON.stringify(wire));
  };
  const pulse = openPulse(times, send, drop);

  const text = (data: Buffer): void => {
    const read = readLinkMessage(data.toString("utf8"), LinkClientWireSchema);
    if (!read.ok) return reader.refused(read.error);
    const { message } = read;
    if (message.type === "pong") return pulse.pong(message.n);
    words.read(message, reader);
  };
  const binary = (data: Buffer): void => {
    const read = decodeLinkHeader(data);
    if (!read.ok || linkPayloadProblem(read.header.channel, read.payload) !== undefined) return reader.refused("malformed");
    reader.frame(read.header, read.payload);
  };
  socket.on("message", (data: Buffer, isBinary) => {
    if (!open) return;
    pulse.heard();
    if (isBinary) binary(data);
    else text(data);
  });
  socket.on("close", ended);
  // A frame over the limit, or one that is no WebSocket frame: `ws` closes it, and `close` follows.
  socket.on("error", () => {});

  return {
    from,
    certificate,
    goBy: words.goBy,
    send,
    sendFrame: (header, payload) => put(encodeLinkFrame(header, payload)),
    read: (next) => {
      reader = next;
    },
    halfTripMs: pulse.halfTripMs,
    close: (error) => {
      if (error !== undefined) send({ type: "error", error, fatal: true });
      if (!open) return;
      ended();
      socket.close();
    },
  };
}

import { generateKeyPairSync } from "node:crypto";
import type { ConnectionOptions } from "node:tls";

import { decodeLinkHeader, type LinkHeader } from "@tavi/contracts";

import type { DoorTls } from "../../src/features/door/listener.js";
import { makeRoot, signDoor, type HouseholdRoot } from "../../src/features/door/certificates.js";
import { WebSocket, type ClientOptions } from "ws";

/** Whether anything takes a connection there. */
export async function listens(port: number): Promise<boolean> {
  const { connect } = await import("node:net");
  return await new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** A household's root, and what a door under it is shown with. */
export function household(now = new Date()): { readonly root: HouseholdRoot; readonly tls: DoorTls; readonly publicKey: Buffer } {
  const root = makeRoot(now);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const signed = signDoor(root, spki, now);
  if (signed === undefined) throw new Error("the key was refused");
  return {
    root,
    publicKey: spki,
    tls: { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), certificate: signed.certificate },
  };
}

/** A board on the link, as far as a test drives one. It answers each ping while `answers` is true. */
export interface LinkClient {
  readonly socket: WebSocket;
  readonly messages: { readonly type: string; readonly [field: string]: unknown }[];
  /** The sound it was sent. */
  readonly frames: { readonly header: LinkHeader; readonly payload: Uint8Array }[];
  answers: boolean;
  readonly send: (message: object) => void;
  /** Resolves with the code it was closed with. */
  readonly closed: Promise<number>;
}

export interface DialOptions {
  /** Where from, too: this computer has two addresses of its own. */
  readonly host?: "127.0.0.1" | "[::1]";
  readonly path?: string;
  readonly headers?: Record<string, string>;
  /** The name its certificate is to have. */
  readonly servername?: string;
  readonly answers?: boolean;
  /** It takes any server at all, as no board should. */
  readonly trustsAnyone?: boolean;
}

/** Dials the door as a board does: it trusts `root` alone, and checks the one name, never the address. */
export async function dialDoor(port: number, root: string, options: DialOptions = {}): Promise<LinkClient> {
  const trusting: ClientOptions & Pick<ConnectionOptions, "servername"> = {
    ca: root,
    servername: options.servername ?? "tavi-door",
    headers: options.headers ?? {},
    rejectUnauthorized: options.trustsAnyone !== true,
  };
  const socket = new WebSocket(`wss://${options.host ?? "127.0.0.1"}:${String(port)}${options.path ?? "/link"}`, trusting);
  const messages: LinkClient["messages"] = [];
  const client: LinkClient = {
    socket,
    messages,
    frames: [],
    answers: options.answers ?? true,
    send: (message) => socket.send(JSON.stringify(message)),
    closed: new Promise((resolve) => socket.on("close", resolve)),
  };
  socket.on("message", (data: Buffer, binary: boolean) => {
    if (binary) {
      const read = decodeLinkHeader(data);
      if (read.ok) client.frames.push(read);
      return;
    }
    const message = JSON.parse(data.toString("utf8")) as (typeof messages)[number];
    messages.push(message);
    if (message.type === "ping" && client.answers) client.send({ type: "pong", n: message["n"] });
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.on("error", () => undefined);
  return client;
}

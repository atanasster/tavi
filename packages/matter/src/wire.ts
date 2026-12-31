import { connect as netConnect } from "node:net";

import { errorMessage } from "@tavi/contracts/util";
import { WebSocket } from "ws";

/**
 * The Matter server's own protocol, over the socket that only Tavi's account opens or the address of a server that
 * somebody runs already: a request is answered by its id, and what changes comes by itself.
 */

/** Where a Matter server is: Tavi's own by its socket, another by its address. */
export type MatterAt = { readonly socket: string } | { readonly url: string };

/** A whole home's things come in one answer. */
const MESSAGE_MAX_BYTES = 16 * 1024 * 1024;
const OPENS_WITHIN_MS = 10_000;
const ANSWERS_WITHIN_MS = 15_000;

/** What the server said no with. */
export class MatterRefused extends Error {
  readonly code: number;
  /** Why adding failed: `not-discovered`, `passcode-mismatch`, `invalid-payload`, `attestation-rejected`, `timeout` or `other`. */
  readonly reason: string | undefined;
  constructor(code: number, message: string, reason: string | undefined) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

export interface MatterWire {
  /** `takes` has the answer before anything that the server said after it is heard. */
  ask(command: string, args?: Readonly<Record<string, unknown>>, withinMs?: number, takes?: (answer: unknown) => void): Promise<unknown>;
  close(): void;
  /** Settles once it is closed, with why. */
  readonly ended: Promise<string>;
}

export const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Opens a connection once the server said what it is; `hears` is told of each event. */
export async function openMatterWire(at: MatterAt, hears: (event: string, data: unknown) => void): Promise<MatterWire> {
  const socket =
    "url" in at
      ? new WebSocket(at.url, { maxPayload: MESSAGE_MAX_BYTES, handshakeTimeout: OPENS_WITHIN_MS })
      : new WebSocket("ws://localhost/ws", {
          maxPayload: MESSAGE_MAX_BYTES,
          handshakeTimeout: OPENS_WITHIN_MS,
          // A named pipe on Windows is opened the same way.
          createConnection: () => netConnect(at.socket),
        });
  const waiting = new Map<string, { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }>();
  const ended = Promise.withResolvers<string>();
  const ready = Promise.withResolvers<void>();
  let asked = 0;
  let isOver = false;
  const end = (why: string): void => {
    if (isOver) return;
    isOver = true;
    socket.terminate();
    ready.reject(new Error(why));
    for (const { reject } of waiting.values()) reject(new Error(why));
    waiting.clear();
    ended.resolve(why);
  };
  socket.on("error", (error) => end(errorMessage(error)));
  socket.on("close", () => end("the connection closed"));
  socket.on("message", (data) => {
    let message: Readonly<Record<string, unknown>>;
    try {
      message = recordOf(JSON.parse(String(data)));
    } catch {
      return end("the server said something that is not JSON");
    }
    // What the server is comes first, before anything is asked.
    if (message["schema_version"] !== undefined && message["message_id"] === undefined) return ready.resolve();
    if (typeof message["event"] === "string") return hears(message["event"], message["data"]);
    const id = String(message["message_id"] ?? "");
    const waits = waiting.get(id);
    if (waits === undefined) return undefined;
    waiting.delete(id);
    const { error_code: code, details, reason } = message;
    if (code === undefined) return waits.resolve(message["result"]);
    return waits.reject(
      new MatterRefused(
        Number(code),
        typeof details === "string" ? details : `error ${String(code)}`,
        typeof reason === "string" ? reason : undefined,
      ),
    );
  });
  const late = setTimeout(() => end("the server did not say what it is"), OPENS_WITHIN_MS);
  try {
    await ready.promise;
  } finally {
    clearTimeout(late);
  }
  return {
    ended: ended.promise,
    close: () => end("closed"),
    ask: async (command, args = {}, withinMs = ANSWERS_WITHIN_MS, takes) => {
      if (isOver) throw new Error("the connection closed");
      const id = String((asked += 1));
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      waiting.set(id, {
        reject,
        resolve: (answer) => {
          takes?.(answer);
          resolve(answer);
        },
      });
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`no answer to ${command} within ${String(withinMs)} ms`));
      }, withinMs);
      socket.send(JSON.stringify({ message_id: id, command, args }));
      try {
        return await promise;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
